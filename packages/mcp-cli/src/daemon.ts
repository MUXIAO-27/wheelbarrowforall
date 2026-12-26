import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolvePackageRoot } from '../../core/src/index.ts';
import type { HarvesterEngine } from './harvester-engine.ts';

const WIN_DAEMON_TASK = 'WheelbarrowWatcher';
const MAC_DAEMON_LABEL = 'io.muxiao.wheelbarrow.daemon';
const LINUX_SERVICE_NAME = 'wheelbarrow-daemon.service';

function getPidPath(dataDir: string): string {
  return path.join(dataDir, 'daemon.pid');
}

function getStopFlagPath(dataDir: string): string {
  return path.join(dataDir, 'daemon.stop');
}

function sleepSyncMs(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // Fallback if SharedArrayBuffer/Atomics.wait is restricted in this environment
  }
}

export function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeVbsString(raw: string): string {
  return raw.replace(/"/g, '""');
}

function quoteSystemdArg(raw: string): string {
  return `"${raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Generates a silent Windows VBScript launcher under `<dataDir>/bin/<scriptName>.vbs`
 * so `schtasks` never flashes a visible console window, preserves `WHEELBARROW_DATA_DIR`,
 * and stays well under the 261-character `/TR` limit.
 */
export function writeWindowsHiddenLauncher(
  dataDir: string,
  scriptName: string,
  nodeBin: string,
  cliPath: string,
  cliArgs: string[],
  dryRun: boolean
): string {
  const binDir = path.join(dataDir, 'bin');
  const vbsPath = path.join(binDir, `${scriptName}.vbs`);
  if (!dryRun) {
    fs.mkdirSync(binDir, { recursive: true });
    const fullArgs = [nodeBin, cliPath, '--data-dir', dataDir, ...cliArgs];
    const cmdLine = fullArgs.map((a) => `"${a}"`).join(' ');
    const vbs = [
      'Option Explicit',
      'Dim shell, env',
      'Set shell = CreateObject("WScript.Shell")',
      'Set env = shell.Environment("PROCESS")',
      `env("WHEELBARROW_DATA_DIR") = "${escapeVbsString(dataDir)}"`,
      `shell.Run "${escapeVbsString(cmdLine)}", 0, False`,
      '',
    ].join('\r\n');
    fs.writeFileSync(vbsPath, vbs, 'utf8');
  }
  return vbsPath;
}

function resolveCliEntry(): string {
  const root = resolvePackageRoot(import.meta.url);
  const distCli = path.join(root, 'dist', 'packages', 'mcp-cli', 'src', 'cli.js');
  if (fs.existsSync(distCli)) return distCli;
  return path.join(root, 'packages', 'mcp-cli', 'src', 'cli.ts');
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function getDaemonStatus(dataDir: string): {
  running: boolean;
  pid?: number;
  pidPath: string;
  stopCommand: string;
  uninstallCommand: string;
} {
  const pidPath = getPidPath(dataDir);
  if (fs.existsSync(pidPath)) {
    const raw = fs.readFileSync(pidPath, 'utf8').trim();
    const pid = Number(raw);
    if (isProcessAlive(pid)) {
      return {
        running: true,
        pid,
        pidPath,
        stopCommand: 'wheelbarrow daemon stop',
        uninstallCommand: 'wheelbarrow daemon uninstall',
      };
    }
  }
  return {
    running: false,
    pidPath,
    stopCommand: 'wheelbarrow daemon stop',
    uninstallCommand: 'wheelbarrow daemon uninstall',
  };
}

export function startDaemonBackground(
  dataDir: string,
  opts: { dryRun?: boolean } = {}
): {
  started: boolean;
  alreadyRunning?: boolean;
  pid?: number;
  commandPreview: string;
  stopCommand: string;
} {
  const status = getDaemonStatus(dataDir);
  const cliPath = resolveCliEntry();
  const commandPreview = `"${process.execPath}" "${cliPath}" daemon run`;

  if (status.running) {
    return {
      started: false,
      alreadyRunning: true,
      pid: status.pid,
      commandPreview,
      stopCommand: 'wheelbarrow daemon stop',
    };
  }
  if (opts.dryRun) {
    return {
      started: false,
      commandPreview,
      stopCommand: 'wheelbarrow daemon stop',
    };
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const child = spawn(process.execPath, [cliPath, 'daemon', 'run'], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    env: { ...process.env, WHEELBARROW_DATA_DIR: dataDir },
  });
  child.unref();
  if (child.pid) {
    fs.writeFileSync(getPidPath(dataDir), String(child.pid), 'utf8');
  }
  return {
    started: true,
    pid: child.pid,
    commandPreview,
    stopCommand: 'wheelbarrow daemon stop',
  };
}

export function stopDaemon(dataDir: string): { stopped: boolean; pid?: number; message: string } {
  const status = getDaemonStatus(dataDir);
  const stopFlag = getStopFlagPath(dataDir);
  if (!status.running || !status.pid) {
    if (fs.existsSync(status.pidPath)) fs.rmSync(status.pidPath, { force: true });
    if (fs.existsSync(stopFlag)) fs.rmSync(stopFlag, { force: true });
    return { stopped: false, message: 'Wheelbarrow background watcher is not running.' };
  }

  // Signal graceful shutdown first (works cleanly on Windows where SIGTERM hard-kills)
  let exitedGracefully = false;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(stopFlag, String(Date.now()), 'utf8');
    for (let i = 0; i < 15; i++) {
      sleepSyncMs(100);
      if (!isProcessAlive(status.pid)) {
        exitedGracefully = true;
        break;
      }
    }
  } catch {
    // Fall through to signal kill
  }

  if (!exitedGracefully && isProcessAlive(status.pid)) {
    try {
      process.kill(status.pid, 'SIGTERM');
    } catch {
      try {
        process.kill(status.pid);
      } catch {
        // ignore if exited
      }
    }
  }
  if (fs.existsSync(status.pidPath)) {
    fs.rmSync(status.pidPath, { force: true });
  }
  if (fs.existsSync(stopFlag)) {
    fs.rmSync(stopFlag, { force: true });
  }
  return {
    stopped: true,
    pid: status.pid,
    message: `Stopped Wheelbarrow background watcher (pid=${status.pid}${exitedGracefully ? ', graceful' : ''}).`,
  };
}

export function installDaemonAutostart(
  dataDir: string,
  opts: { dryRun?: boolean } = {}
): {
  platform: NodeJS.Platform;
  applied: boolean;
  dryRun: boolean;
  commandPreview: string;
  artifactPath?: string;
  disableCommands: string[];
} {
  const dryRun = Boolean(opts.dryRun);
  const nodeBin = process.execPath;
  const cliPath = resolveCliEntry();
  const disableCommands = ['wheelbarrow daemon stop', 'wheelbarrow daemon uninstall'];

  if (process.platform === 'win32') {
    const vbsPath = writeWindowsHiddenLauncher(
      dataDir,
      'wheelbarrow-daemon',
      nodeBin,
      cliPath,
      ['daemon', 'run'],
      dryRun
    );
    const taskCmd = `wscript.exe //B "${vbsPath}"`;
    const args = ['/Create', '/SC', 'ONLOGON', '/TN', WIN_DAEMON_TASK, '/TR', taskCmd, '/F'];
    const commandPreview = `schtasks ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`;
    if (!dryRun) {
      execFileSync('schtasks', args, { stdio: 'pipe' });
    }
    return {
      platform: process.platform,
      applied: !dryRun,
      dryRun,
      commandPreview,
      artifactPath: vbsPath,
      disableCommands,
    };
  }

  if (process.platform === 'darwin') {
    const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${MAC_DAEMON_LABEL}.plist`);
    const commandPreview = `Write ${plistPath} && launchctl load -w "${plistPath}"`;
    if (!dryRun) {
      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${MAC_DAEMON_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodeBin)}</string>
    <string>${escapeXml(cliPath)}</string>
    <string>daemon</string>
    <string>run</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>WHEELBARROW_DATA_DIR</key><string>${escapeXml(dataDir)}</string></dict>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
`;
      fs.mkdirSync(path.dirname(plistPath), { recursive: true });
      fs.writeFileSync(plistPath, plist, 'utf8');
      execFileSync('launchctl', ['load', '-w', plistPath], { stdio: 'pipe' });
    }
    return {
      platform: process.platform,
      applied: !dryRun,
      dryRun,
      commandPreview,
      artifactPath: plistPath,
      disableCommands,
    };
  }

  const unitPath = path.join(os.homedir(), '.config', 'systemd', 'user', LINUX_SERVICE_NAME);
  const commandPreview = `Write ${unitPath} && systemctl --user enable --now ${LINUX_SERVICE_NAME}`;
  if (!dryRun) {
    const unit = `[Unit]
Description=Wheelbarrow local-only trajectory watcher

[Service]
Environment=${quoteSystemdArg(`WHEELBARROW_DATA_DIR=${dataDir}`)}
ExecStart=${quoteSystemdArg(nodeBin)} ${quoteSystemdArg(cliPath)} daemon run
Restart=on-failure

[Install]
WantedBy=default.target
`;
    fs.mkdirSync(path.dirname(unitPath), { recursive: true });
    fs.writeFileSync(unitPath, unit, 'utf8');
    execFileSync('systemctl', ['--user', 'enable', '--now', LINUX_SERVICE_NAME], { stdio: 'pipe' });
  }
  return {
    platform: process.platform,
    applied: !dryRun,
    dryRun,
    commandPreview,
    artifactPath: unitPath,
    disableCommands,
  };
}

export function uninstallDaemonAutostart(opts: { dryRun?: boolean; dataDir?: string } = {}): {
  platform: NodeJS.Platform;
  applied: boolean;
  dryRun: boolean;
  commandPreview: string;
} {
  const dryRun = Boolean(opts.dryRun);
  if (process.platform === 'win32') {
    const commandPreview = `schtasks /Delete /TN ${WIN_DAEMON_TASK} /F`;
    if (!dryRun) {
      try {
        execFileSync('schtasks', ['/Delete', '/TN', WIN_DAEMON_TASK, '/F'], { stdio: 'pipe' });
      } catch {
        // ignore if already absent
      }
      if (opts.dataDir) {
        const vbsPath = path.join(opts.dataDir, 'bin', 'wheelbarrow-daemon.vbs');
        if (fs.existsSync(vbsPath)) fs.rmSync(vbsPath, { force: true });
      }
    }
    return { platform: process.platform, applied: !dryRun, dryRun, commandPreview };
  }

  if (process.platform === 'darwin') {
    const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${MAC_DAEMON_LABEL}.plist`);
    const commandPreview = `launchctl unload "${plistPath}" && rm -f "${plistPath}"`;
    if (!dryRun && fs.existsSync(plistPath)) {
      try {
        execFileSync('launchctl', ['unload', plistPath], { stdio: 'pipe' });
      } catch {
        // ignore
      }
      fs.rmSync(plistPath, { force: true });
    }
    return { platform: process.platform, applied: !dryRun, dryRun, commandPreview };
  }

  const unitPath = path.join(os.homedir(), '.config', 'systemd', 'user', LINUX_SERVICE_NAME);
  const commandPreview = `systemctl --user disable --now ${LINUX_SERVICE_NAME} && rm -f "${unitPath}"`;
  if (!dryRun && fs.existsSync(unitPath)) {
    try {
      execFileSync('systemctl', ['--user', 'disable', '--now', LINUX_SERVICE_NAME], { stdio: 'pipe' });
    } catch {
      // ignore
    }
    fs.rmSync(unitPath, { force: true });
  }
  return { platform: process.platform, applied: !dryRun, dryRun, commandPreview };
}

/**
 * Foreground local-only watcher daemon loop (Option 2A).
 * Watches registered active workspaces (never whole drives), skips private/excluded repos,
 * respects pause state, and runs periodic incremental syncs every `intervalMs`.
 */
export async function runDaemonForeground(
  engine: HarvesterEngine,
  opts: { intervalMs?: number } = {}
): Promise<void> {
  const intervalMs = opts.intervalMs ?? 5 * 60 * 1000;
  const pidPath = getPidPath(engine.dataDir);
  const stopFlag = getStopFlagPath(engine.dataDir);
  fs.mkdirSync(engine.dataDir, { recursive: true });

  // Single-instance guard: exit cleanly if another daemon PID is already alive
  if (fs.existsSync(pidPath)) {
    const existingPid = Number(fs.readFileSync(pidPath, 'utf8').trim());
    if (existingPid !== process.pid && isProcessAlive(existingPid)) {
      return;
    }
  }
  if (fs.existsSync(stopFlag)) {
    fs.rmSync(stopFlag, { force: true });
  }
  fs.writeFileSync(pidPath, String(process.pid), 'utf8');

  const watchers = new Map<string, { close: () => void }>();
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let closing = false;
  let inFlight: Promise<void> = Promise.resolve();

  const queueSync = (ws?: string) => {
    if (closing) return;
    inFlight = inFlight
      .then(async () => {
        if (closing || engine.isPaused()) return;
        await engine.syncWorkspace({ workspacePath: ws, since: '24h' });
      })
      .catch(() => {
        // stay alive across transient sync errors
      });
  };

  const refreshWatchers = () => {
    const active = engine.listWatchedWorkspaces().map((w) => w.workspace_path);
    const activeSet = new Set(active);

    // Auto-discover up to 10 recent non-excluded active workspace roots from captured sessions
    const homeNorm = path.resolve(os.homedir()).toLowerCase();
    let discoveredCount = 0;
    const recentSessions = engine.store.listSessions({ limit: 15, includePrivate: false });
    for (const s of recentSessions) {
      if (discoveredCount >= 10) break;
      const traj = engine.store.getTrajectory(s.trajectory_id);
      const real = traj?.environment.workspace_root_real;
      if (!real || activeSet.has(real) || !fs.existsSync(real)) continue;
      const resolvedReal = path.resolve(real);
      const lowerReal = resolvedReal.toLowerCase();
      if (resolvedReal === path.parse(resolvedReal).root || lowerReal === homeNorm) continue;
      if (engine.isWorkspaceExcluded(real)) continue;
      active.push(real);
      activeSet.add(real);
      discoveredCount += 1;
    }

    for (const [p, w] of watchers.entries()) {
      if (!activeSet.has(p) || engine.isWorkspaceExcluded(p)) {
        w.close();
        watchers.delete(p);
      }
    }

    for (const ws of active) {
      if (watchers.has(ws) || !fs.existsSync(ws) || engine.isWorkspaceExcluded(ws)) continue;
      engine.recordSnapshot(ws, 'T0');
      const w = engine.shadow.watchWorkspace(ws, (ev) => {
        if (closing || engine.isPaused() || engine.isWorkspaceExcluded(ws)) return;
        if (ev.isGitCommit) {
          engine.recordSnapshot(ws, 'T_human_final');
          queueSync(ws);
          return;
        }
        engine.recordSnapshot(ws, 'T_step');
        const prev = idleTimers.get(ws);
        if (prev) clearTimeout(prev);
        idleTimers.set(
          ws,
          setTimeout(() => {
            if (closing || engine.isPaused()) return;
            engine.recordSnapshot(ws, 'T_agent_end');
            queueSync(ws);
          }, 10_000)
        );
      });
      watchers.set(ws, w);
    }
  };

  refreshWatchers();
  queueSync();

  const timer = setInterval(() => {
    if (closing) return;
    refreshWatchers();
    queueSync();
  }, intervalMs);

  await new Promise<void>((resolve) => {
    let stopPoll: ReturnType<typeof setInterval> | undefined;
    const shutdown = () => {
      if (closing) return;
      closing = true;
      clearInterval(timer);
      if (stopPoll) clearInterval(stopPoll);
      for (const t of idleTimers.values()) clearTimeout(t);
      for (const w of watchers.values()) w.close();
      void inFlight.finally(() => {
        if (fs.existsSync(pidPath)) fs.rmSync(pidPath, { force: true });
        if (fs.existsSync(stopFlag)) fs.rmSync(stopFlag, { force: true });
        resolve();
      });
    };
    stopPoll = setInterval(() => {
      if (fs.existsSync(stopFlag)) shutdown();
    }, 500);
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
}

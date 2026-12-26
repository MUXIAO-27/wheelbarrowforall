import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HarvesterStore } from '../../core/src/index.ts';
import { resolvePackageRoot } from '../../core/src/index.ts';
import { escapeXml, writeWindowsHiddenLauncher } from './daemon.ts';

const WIN_TASK_NAME = 'WheelbarrowDailyReport';
const MAC_LABEL = 'io.muxiao.wheelbarrow.daily-report';
const CRON_MARKER = '# wheelbarrow-daily-report';

export function validateScheduleTime(raw: string | undefined): { time: string; hour: number; minute: number } {
  const value = (raw ?? '22:00').trim();
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) {
    throw new Error(`Invalid daily schedule time: "${value}" (expected HH:MM, e.g. 22:00)`);
  }
  return { time: value, hour: Number(match[1]), minute: Number(match[2]) };
}

function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function resolveCliEntry(): string {
  const root = resolvePackageRoot(import.meta.url);
  const distCli = path.join(root, 'dist', 'packages', 'mcp-cli', 'src', 'cli.js');
  if (fs.existsSync(distCli)) return distCli;
  return path.join(root, 'packages', 'mcp-cli', 'src', 'cli.ts');
}

function renderMacPlist(hour: number, minute: number, nodeBin: string, cliPath: string, dataDir: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MAC_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodeBin)}</string>
    <string>${escapeXml(cliPath)}</string>
    <string>report</string>
    <string>--daily</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>WHEELBARROW_DATA_DIR</key>
    <string>${escapeXml(dataDir)}</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>${hour}</integer>
    <key>Minute</key>
    <integer>${minute}</integer>
  </dict>
</dict>
</plist>
`;
}

export interface ScheduleActionResult {
  platform: NodeJS.Platform;
  enabled: boolean;
  time?: string;
  dryRun: boolean;
  commandPreview: string;
  disableCommand: string;
  artifactPath?: string;
  applied: boolean;
  message: string;
}

export function getScheduleStatus(store: HarvesterStore): {
  enabled: boolean;
  inProcessAutoReport: boolean;
  osTaskRegistered: boolean;
  mode: 'os_task+in_process' | 'in_process_mcp' | 'disabled';
  time: string;
  platform: NodeJS.Platform;
  disableCommand: string;
  enableOsTaskCommand: string;
} {
  const osTaskRegistered = store.getConfig('schedule_enabled') === 'true';
  const inProcessAutoReport = store.getConfig('auto_report_enabled') !== 'false';
  const mode = osTaskRegistered
    ? 'os_task+in_process'
    : inProcessAutoReport
      ? 'in_process_mcp'
      : 'disabled';
  return {
    enabled: osTaskRegistered || inProcessAutoReport,
    inProcessAutoReport,
    osTaskRegistered,
    mode,
    time: store.getConfig('schedule_time') ?? '22:00',
    platform: process.platform,
    disableCommand: 'wheelbarrow schedule off',
    enableOsTaskCommand: 'wheelbarrow schedule on',
  };
}

export function setInProcessSchedule(
  store: HarvesterStore,
  opts: { enabled: boolean; time?: string; dryRun?: boolean }
): ScheduleActionResult {
  const dryRun = Boolean(opts.dryRun);
  const disableCommand = 'wheelbarrow schedule off';
  const resolvedTime = opts.enabled
    ? validateScheduleTime(opts.time ?? store.getConfig('schedule_time') ?? '22:00').time
    : (store.getConfig('schedule_time') ?? '22:00');
  if (!dryRun) {
    store.setConfig('auto_report_enabled', opts.enabled ? 'true' : 'false');
    if (opts.enabled) {
      store.setConfig('schedule_time', resolvedTime);
    }
  }
  return {
    platform: process.platform,
    enabled: opts.enabled,
    time: resolvedTime,
    dryRun,
    commandPreview: `config_kv: auto_report_enabled=${opts.enabled ? 'true' : 'false'}${opts.enabled ? `, schedule_time=${resolvedTime}` : ''}`,
    disableCommand,
    applied: !dryRun,
    message: opts.enabled
      ? `${dryRun ? 'Preview only: would enable' : 'Enabled'} built-in MCP auto daily report at ${resolvedTime} local time (no OS task modified).`
      : `${dryRun ? 'Preview only: would disable' : 'Disabled'} built-in MCP auto daily report (no OS task modified).`,
  };
}

export function shouldRunInProcessDailyReport(
  store: HarvesterStore,
  dataDir: string,
  now = new Date()
): { due: boolean; date: string; time: string; reportPath: string } {
  const date = formatLocalDate(now);
  const timeRaw = store.getConfig('schedule_time') ?? '22:00';
  const reportPath = path.join(dataDir, 'reports', `${date}.md`);
  if (store.getConfig('auto_report_enabled') === 'false') {
    return { due: false, date, time: timeRaw, reportPath };
  }
  let hour = 22;
  let minute = 0;
  try {
    const parsed = validateScheduleTime(timeRaw);
    hour = parsed.hour;
    minute = parsed.minute;
  } catch {
    // fall back to 22:00 if stored config was manually edited to an invalid string
  }
  const pastTime = now.getHours() * 60 + now.getMinutes() >= hour * 60 + minute;
  return {
    due: pastTime && !fs.existsSync(reportPath),
    date,
    time: timeRaw,
    reportPath,
  };
}

export function installDailySchedule(
  store: HarvesterStore,
  opts: { dataDir: string; time?: string; dryRun?: boolean }
): ScheduleActionResult {
  const { time, hour, minute } = validateScheduleTime(opts.time);
  const dryRun = Boolean(opts.dryRun);
  const nodeBin = process.execPath;
  const cliPath = resolveCliEntry();
  const disableCommand = 'wheelbarrow schedule off';

  if (process.platform === 'win32') {
    const vbsPath = writeWindowsHiddenLauncher(
      opts.dataDir,
      'wheelbarrow-daily-report',
      nodeBin,
      cliPath,
      ['report', '--daily'],
      dryRun
    );
    const taskCmd = `wscript.exe //B "${vbsPath}"`;
    const args = ['/Create', '/SC', 'DAILY', '/ST', time, '/TN', WIN_TASK_NAME, '/TR', taskCmd, '/F'];
    const commandPreview = `schtasks ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`;
    if (!dryRun) {
      execFileSync('schtasks', args, { stdio: 'pipe' });
      store.setConfig('schedule_enabled', 'true');
      store.setConfig('auto_report_enabled', 'true');
      store.setConfig('schedule_time', time);
    }
    return {
      platform: process.platform,
      enabled: true,
      time,
      dryRun,
      commandPreview,
      disableCommand,
      artifactPath: vbsPath,
      applied: !dryRun,
      message: dryRun
        ? `Preview only: would register Windows Task Scheduler job "${WIN_TASK_NAME}" at ${time} daily.`
        : `Registered daily report at ${time} local time (Windows Task "${WIN_TASK_NAME}"). Turn off with: ${disableCommand}`,
    };
  }

  if (process.platform === 'darwin') {
    const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`);
    const commandPreview = `Write ${plistPath} && launchctl load -w "${plistPath}"`;
    if (!dryRun) {
      fs.mkdirSync(path.dirname(plistPath), { recursive: true });
      fs.writeFileSync(plistPath, renderMacPlist(hour, minute, nodeBin, cliPath, opts.dataDir), 'utf8');
      execFileSync('launchctl', ['load', '-w', plistPath], { stdio: 'pipe' });
      store.setConfig('schedule_enabled', 'true');
      store.setConfig('auto_report_enabled', 'true');
      store.setConfig('schedule_time', time);
    }
    return {
      platform: process.platform,
      enabled: true,
      time,
      dryRun,
      commandPreview,
      disableCommand,
      artifactPath: plistPath,
      applied: !dryRun,
      message: dryRun
        ? `Preview only: would install macOS LaunchAgent at ${time} daily.`
        : `Registered macOS LaunchAgent at ${time} local time. Turn off with: ${disableCommand}`,
    };
  }

  // Linux / POSIX crontab
  const cronLine = `${minute} ${hour} * * * WHEELBARROW_DATA_DIR="${opts.dataDir}" "${nodeBin}" "${cliPath}" report --daily ${CRON_MARKER}`;
  const commandPreview = `crontab: ${cronLine}`;
  if (!dryRun) {
    let existing = '';
    try {
      existing = execFileSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      existing = '';
    }
    const filtered = existing
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0 && !l.includes(CRON_MARKER));
    filtered.push(cronLine);
    execFileSync('crontab', ['-'], { input: `${filtered.join('\n')}\n`, stdio: ['pipe', 'ignore', 'pipe'] });
    store.setConfig('schedule_enabled', 'true');
    store.setConfig('auto_report_enabled', 'true');
    store.setConfig('schedule_time', time);
  }
  return {
    platform: process.platform,
    enabled: true,
    time,
    dryRun,
    commandPreview,
    disableCommand,
    applied: !dryRun,
    message: dryRun
      ? `Preview only: would add crontab line at ${time} daily.`
      : `Registered crontab daily report at ${time} local time. Turn off with: ${disableCommand}`,
  };
}

export function removeCronMarkerLines(existing: string): { hadMarker: boolean; remaining: string[] } {
  const nonEmpty = existing.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const remaining = nonEmpty.filter((l) => !l.includes(CRON_MARKER));
  return { hadMarker: remaining.length !== nonEmpty.length, remaining };
}

export function uninstallDailySchedule(
  store: HarvesterStore,
  opts: { dryRun?: boolean; dataDir?: string } = {}
): ScheduleActionResult {
  const dryRun = Boolean(opts.dryRun);
  const disableCommand = 'wheelbarrow schedule off';

  if (process.platform === 'win32') {
    const commandPreview = `schtasks /Delete /TN ${WIN_TASK_NAME} /F`;
    if (!dryRun) {
      try {
        execFileSync('schtasks', ['/Delete', '/TN', WIN_TASK_NAME, '/F'], { stdio: 'pipe' });
      } catch {
        // task may already be absent
      }
      if (opts.dataDir) {
        const vbsPath = path.join(opts.dataDir, 'bin', 'wheelbarrow-daily-report.vbs');
        if (fs.existsSync(vbsPath)) fs.rmSync(vbsPath, { force: true });
      }
      store.setConfig('schedule_enabled', 'false');
      store.setConfig('auto_report_enabled', 'false');
    }
    return {
      platform: process.platform,
      enabled: false,
      dryRun,
      commandPreview,
      disableCommand,
      applied: !dryRun,
      message: dryRun
        ? `Preview only: would remove Windows Task Scheduler job "${WIN_TASK_NAME}".`
        : `Disabled daily report schedule ("${WIN_TASK_NAME}" removed and built-in MCP auto-report turned off).`,
    };
  }

  if (process.platform === 'darwin') {
    const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`);
    const commandPreview = `launchctl unload "${plistPath}" && rm -f "${plistPath}"`;
    if (!dryRun) {
      if (fs.existsSync(plistPath)) {
        try {
          execFileSync('launchctl', ['unload', plistPath], { stdio: 'pipe' });
        } catch {
          // ignore if not loaded
        }
        fs.rmSync(plistPath, { force: true });
      }
      store.setConfig('schedule_enabled', 'false');
      store.setConfig('auto_report_enabled', 'false');
    }
    return {
      platform: process.platform,
      enabled: false,
      dryRun,
      commandPreview,
      disableCommand,
      artifactPath: plistPath,
      applied: !dryRun,
      message: dryRun
        ? `Preview only: would unload and remove ${plistPath}.`
        : 'Disabled macOS daily report LaunchAgent and built-in MCP auto-report.',
    };
  }

  const commandPreview = `crontab: remove line containing "${CRON_MARKER}"`;
  if (!dryRun) {
    let existing = '';
    try {
      existing = execFileSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      existing = '';
    }
    const { hadMarker, remaining } = removeCronMarkerLines(existing);
    if (remaining.length > 0) {
      execFileSync('crontab', ['-'], { input: `${remaining.join('\n')}\n`, stdio: ['pipe', 'ignore', 'pipe'] });
    } else if (hadMarker) {
      try {
        execFileSync('crontab', ['-r'], { stdio: 'pipe' });
      } catch {
        execFileSync('crontab', ['-'], { input: '', stdio: ['pipe', 'ignore', 'pipe'] });
      }
    }
    store.setConfig('schedule_enabled', 'false');
    store.setConfig('auto_report_enabled', 'false');
  }
  return {
    platform: process.platform,
    enabled: false,
    dryRun,
    commandPreview,
    disableCommand,
    applied: !dryRun,
    message: dryRun
      ? `Preview only: would remove crontab entry "${CRON_MARKER}".`
      : 'Disabled Linux crontab daily report and built-in MCP auto-report.',
  };
}

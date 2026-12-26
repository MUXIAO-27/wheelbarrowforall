import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  SecretScrubber,
  detectOptionalComplianceScanners,
  scanComplianceFlags,
} from '../../core/src/index.ts';
import type {
  BlobStore,
  DpoPreferencePair,
  ExportOptions,
  ExportReport,
  HarvesterTrajectoryV2,
  LicensePolicy,
  TargetProfile,
} from '../../core/src/index.ts';
import { compileTrajectoryForProfile } from './compiler.ts';
import type { CompiledTrajectory, OpenAiMessage } from './compiler.ts';

export function computeAssistantLossMask(messages: OpenAiMessage[]): boolean[] {
  return messages.map((m) => m.role === 'assistant');
}

function toShareGptRecord(compiled: CompiledTrajectory): Record<string, unknown> {
  const conversations: Array<{ from: string; value: string }> = [];
  for (const m of compiled.messages) {
    if (m.role === 'system') {
      conversations.push({ from: 'system', value: m.content });
    } else if (m.role === 'user') {
      conversations.push({ from: 'human', value: m.content });
    } else if (m.role === 'assistant') {
      let value = m.content;
      if (m.tool_calls && m.tool_calls.length > 0) {
        const blocks = m.tool_calls.map(
          (tc) => `<tool_call>${JSON.stringify({ name: tc.function.name, arguments: JSON.parse(tc.function.arguments) })}</tool_call>`
        );
        value = [value, ...blocks].filter(Boolean).join('\n');
      }
      conversations.push({ from: 'gpt', value });
    } else if (m.role === 'tool') {
      conversations.push({ from: 'tool', value: `<tool_response>${m.content}</tool_response>` });
    }
  }
  return {
    id: compiled.id,
    meta: compiled.meta,
    tools: compiled.tools,
    conversations,
  };
}

function isVerifiedTrajectory(t: HarvesterTrajectoryV2): boolean {
  return (
    t.observed_signals.final_verifier_status === 'VERIFIED_PASS' ||
    t.git_snapshots.acceptance_status === 'COMMITTED_AS_IS' ||
    t.git_snapshots.acceptance_status === 'COMMITTED_WITH_EDITS'
  );
}

/**
 * Strips local real filesystem path before writing exportable Track 0 ATIF records.
 */
function sanitizeTrajectoryForExport(t: HarvesterTrajectoryV2): HarvesterTrajectoryV2 {
  const envCopy = { ...t.environment };
  delete envCopy.workspace_root_real;
  return {
    ...t,
    environment: envCopy,
  };
}

function scrubTrajectoryContent(
  t: HarvesterTrajectoryV2,
  scrubber: SecretScrubber
): HarvesterTrajectoryV2 {
  return {
    ...t,
    workspace_rules: t.workspace_rules.map((r) => ({
      ...r,
      content_preview: scrubber.scrubText(r.content_preview),
    })),
    artifacts: t.artifacts?.map((a) => ({
      ...a,
      preview: scrubber.scrubText(a.preview),
    })),
    observed_signals: {
      ...t.observed_signals,
      verification_events: t.observed_signals.verification_events.map((ev) => ({
        ...ev,
        command: scrubber.scrubText(ev.command),
      })),
    },
    steps: t.steps.map((s) => ({
      ...s,
      content: scrubber.scrubText(s.content),
      actions: s.actions?.map((a) => ({
        ...a,
        arguments: scrubber.scrubValue(a.arguments),
        observation_preview: scrubber.scrubText(a.observation_preview),
      })),
    })),
  };
}

function scrubCompiledContent(
  compiled: CompiledTrajectory,
  scrubber: SecretScrubber
): CompiledTrajectory {
  return {
    ...compiled,
    messages: compiled.messages.map((m) => {
      const nextMsg: OpenAiMessage = {
        ...m,
        content: scrubber.scrubText(m.content),
      };
      if (m.tool_calls && m.tool_calls.length > 0) {
        nextMsg.tool_calls = m.tool_calls.map((tc) => {
          let nextArgs: string;
          try {
            const parsed = JSON.parse(tc.function.arguments);
            nextArgs = JSON.stringify(scrubber.scrubValue(parsed));
          } catch {
            nextArgs = scrubber.scrubText(tc.function.arguments);
          }
          return {
            ...tc,
            function: {
              ...tc.function,
              arguments: nextArgs,
            },
          };
        });
      }
      return nextMsg;
    }),
  };
}

function collectContentTexts(
  value: unknown,
  into: string[],
  skipKeys = new Set([
    'role',
    'from',
    'trajectory_id',
    'session_id',
    'pair_id',
    'workspace_id',
    'pair_source',
    'privacy',
    'repo_license',
    'repo_license_category',
    'schema_version',
    'adapter_used',
    'tool_name',
    'primitive_op',
    'source_harness',
    'path_b_mode',
    'capture_paths',
    'origin',
    'category',
    'acceptance_status',
    'final_verifier_status',
    'relation',
    'loss_mask_roles',
    'roundtrip_status',
    'tools',
    'candidate_tools',
  ])
): void {
  if (typeof value === 'string') {
    if (value) into.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectContentTexts(item, into, skipKeys);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (skipKeys.has(k)) continue;
      collectContentTexts(v, into, skipKeys);
    }
  }
}

function scrubDpoPairContent(
  pair: DpoPreferencePair,
  scrubber: SecretScrubber
): DpoPreferencePair {
  const scrubMessages = (msgs: Array<Record<string, unknown>>) =>
    msgs.map((m) => {
      if (typeof m.content === 'string') {
        return { ...m, content: scrubber.scrubText(m.content) };
      }
      return { ...m, content: scrubber.scrubValue(m.content) };
    });
  return {
    ...pair,
    prompt: scrubMessages(pair.prompt),
    chosen: scrubMessages(pair.chosen),
    rejected: scrubMessages(pair.rejected),
  };
}

function buildSkillMarkdown(slug: string, trajectories: HarvesterTrajectoryV2[]): string {
  const testCmds = new Set<string>();
  const lintCmds = new Set<string>();
  const buildCmds = new Set<string>();
  const shells = new Set<string>();
  const rulePaths = new Set<string>();

  for (const t of trajectories) {
    shells.add(t.environment.shell);
    for (const r of t.workspace_rules) rulePaths.add(r.path);
    for (const ev of t.observed_signals.verification_events) {
      if (ev.exit_code !== 0) continue;
      if (ev.category === 'test') testCmds.add(ev.command);
      if (ev.category === 'lint' || ev.category === 'typecheck') lintCmds.add(ev.command);
      if (ev.category === 'build') buildCmds.add(ev.command);
    }
  }

  const bulletList = (items: Set<string>, emptyMsg: string) =>
    items.size > 0 ? [...items].map((i) => `- \`${i}\``).join('\n') : `- ${emptyMsg}`;

  return `---
name: ${slug}
description: Auto-extracted workspace conventions and verified commands from ${trajectories.length} completed trajectories.
---

# ${slug}

## Environment
- Observed shells: ${[...shells].join(', ') || 'unknown'}
- Workspace rule files: ${[...rulePaths].map((p) => `\`${p}\``).join(', ') || 'none'}

## Verified Test Commands
${bulletList(testCmds, 'None recorded yet.')}

## Verified Lint / Typecheck Commands
${bulletList(lintCmds, 'None recorded yet.')}

## Verified Build Commands
${bulletList(buildCmds, 'None recorded yet.')}
`;
}

function sliceUtf8Head(buf: Buffer, maxBytes: number): string {
  let cut = Math.min(buf.byteLength, maxBytes);
  while (cut > 0 && (buf[cut] & 0xc0) === 0x80) cut -= 1;
  return buf.subarray(0, cut).toString('utf8');
}

function sliceUtf8Tail(buf: Buffer, maxBytes: number): string {
  let start = Math.max(0, buf.byteLength - maxBytes);
  while (start < buf.byteLength && (buf[start] & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString('utf8');
}

/**
 * Safely trims oversized shell command outputs (e.g. verbose `npm install` logs)
 * while keeping `read_file`/`edit_file`/`write_file` source code 100% untouched.
 */
function trimOversizedShellLogs(t: HarvesterTrajectoryV2, maxBytes = 4096): HarvesterTrajectoryV2 {
  const half = Math.floor(maxBytes / 2);
  const isShellTool = (primitiveOp?: string, toolName?: string) =>
    primitiveOp === 'shell.exec' ||
    /^(run_command|bash|shell|exec|shell_command|local_shell)$/i.test(toolName ?? '');

  return {
    ...t,
    steps: t.steps.map((s) => {
      if (!s.actions || s.actions.length === 0) return s;
      return {
        ...s,
        actions: s.actions.map((a) => {
          if (!isShellTool(a.primitive_op, a.tool_name)) return a;
          const preview = a.observation_preview ?? '';
          const buf = Buffer.from(preview, 'utf8');
          if (buf.byteLength <= maxBytes) return a;
          const head = sliceUtf8Head(buf, half);
          const tail = sliceUtf8Tail(buf, half);
          return {
            ...a,
            observation_preview: `${head}\n...[trimmed shell log]...\n${tail}`,
          };
        }),
      };
    }),
  };
}

export function exportFourTracks(params: {
  trajectories: HarvesterTrajectoryV2[];
  profile: TargetProfile;
  options: ExportOptions;
  blobStore?: BlobStore;
  loadSnapshots?: (
    t: HarvesterTrajectoryV2
  ) => { t0Files?: Map<string, string>; expectedEndFiles?: Map<string, string> };
  existingDpoPairs?: DpoPreferencePair[];
}): ExportReport {
  const { trajectories, profile, options, blobStore, loadSnapshots, existingDpoPairs } = params;
  const formats = new Set(options.formats ?? ['atif', 'sft', 'dpo', 'skill']);
  const sftFormat = options.sftFormat ?? 'openai';
  const onlyVerified = options.onlyVerified ?? true;
  const pruneDeadLoops = options.pruneDeadLoops ?? true;
  const dpoMinOverlap = options.dpoMinOverlap ?? 0.2;
  const dpoIncludeLoops = options.dpoIncludeLoops ?? false;
  const dpoIncludeInterrupts = options.dpoIncludeInterrupts ?? false;
  const licensePolicy: LicensePolicy = options.licensePolicy ?? 'any';
  const customWords = options.customRedactWords ?? [];
  const allowFlagged = Boolean(options.allowFlagged);
  const useGzip = Boolean(options.gzip);
  const trimShellLogs = Boolean(options.trimShellLogs);

  fs.mkdirSync(options.outputDir, { recursive: true });
  const batchId = path.basename(options.outputDir);

  const track0Records: HarvesterTrajectoryV2[] = [];
  const track1Records: CompiledTrajectory[] = [];
  const dpoById = new Map<string, DpoPreferencePair>();
  const skipped: Array<{ trajectory_id: string; reason: string }> = [];
  const verifiedByWorkspace = new Map<string, HarvesterTrajectoryV2[]>();
  const eligibleDpoIds = new Set<string>();
  const licenseBreakdown: Record<string, number> = {};

  let skippedPrivate = 0;
  let skippedLicensePolicy = 0;
  let skippedUnverified = 0;
  let skippedRoundtripMismatch = 0;
  let totalPrunedSteps = 0;

  for (const t of trajectories) {
    // Hard privacy gate: never export trajectories marked private across ANY track
    if (t.privacy === 'private') {
      skippedPrivate += 1;
      skipped.push({ trajectory_id: t.trajectory_id, reason: 'marked_private' });
      continue;
    }

    // Compliance Gate ②: track license breakdown and enforce licensePolicy
    const repoLicense = t.environment.repo_license ?? 'PROPRIETARY_OR_UNKNOWN';
    const repoLicenseCategory = t.environment.repo_license_category ?? 'proprietary_or_unknown';
    licenseBreakdown[repoLicense] = (licenseBreakdown[repoLicense] ?? 0) + 1;
    if (licensePolicy === 'permissive-only' && repoLicenseCategory !== 'permissive') {
      skippedLicensePolicy += 1;
      skipped.push({
        trajectory_id: t.trajectory_id,
        reason: `license_policy_blocked:${repoLicense}`,
      });
      continue;
    }

    // Optional safe shell-log trimming (NEVER touches read_file / edit_file / write_file code!)
    const traj = trimShellLogs ? trimOversizedShellLogs(t) : t;

    // Track 0: cleaned, scrubbed, CoT-stripped ATIF v2.0 (real local path stripped, zero prior weights!)
    if (formats.has('atif')) {
      track0Records.push(sanitizeTrajectoryForExport(traj));
    }

    const verified = isVerifiedTrajectory(traj);
    if (onlyVerified && !verified) {
      skippedUnverified += 1;
      skipped.push({ trajectory_id: traj.trajectory_id, reason: 'unverified_or_uncommitted' });
      continue;
    }

    eligibleDpoIds.add(traj.trajectory_id);

    if (verified) {
      const wsKey = traj.environment.workspace_id || 'default';
      const bucket = verifiedByWorkspace.get(wsKey) ?? [];
      bucket.push(traj);
      verifiedByWorkspace.set(wsKey, bucket);
    }

    // Track 1: SFT compiled to TargetProfile
    if (formats.has('sft')) {
      const snaps = loadSnapshots ? loadSnapshots(traj) : {};
      const compiled = compileTrajectoryForProfile(traj, profile, {
        pruneDeadLoops,
        t0Files: snaps.t0Files,
        expectedEndFiles: snaps.expectedEndFiles,
      });
      totalPrunedSteps += compiled.meta.pruned_dead_loop_steps;

      if (compiled.meta.roundtrip_status === 'FAILED') {
        skippedRoundtripMismatch += 1;
        skipped.push({
          trajectory_id: t.trajectory_id,
          reason: compiled.meta.roundtrip_failure_reason ?? 'RETARGET_PATCH_MISMATCH',
        });
      } else {
        track1Records.push(compiled);
      }
    }

    // Track 2: DPO (conservative minimal-prior default: ONLY HUMAN_POST_EDIT)
    // Semantics fix: rejected = diff(T0, T_agent_end), chosen = full final diff(T0, T_human_final)!
    if (formats.has('dpo')) {
      const firstUser = t.steps.find((s) => s.role === 'user');
      const promptMsgs: Array<Record<string, unknown>> = firstUser
        ? [{ role: 'user', content: firstUser.content }]
        : [];

      const chosenBlobRef = t.git_snapshots.final_diff_blob;
      const rejectedBlobRef = t.git_snapshots.agent_diff_blob;
      if (
        t.git_snapshots.acceptance_status === 'COMMITTED_WITH_EDITS' &&
        (t.git_snapshots.overlap_ratio ?? 0) >= dpoMinOverlap &&
        chosenBlobRef &&
        rejectedBlobRef
      ) {
        const pairId = `dpo_hpe_${t.trajectory_id}`;
        if (!dpoById.has(pairId)) {
          const agentDiff = blobStore?.get(rejectedBlobRef) ?? rejectedBlobRef;
          const finalDiff = blobStore?.get(chosenBlobRef) ?? chosenBlobRef;

          dpoById.set(pairId, {
            pair_id: pairId,
            trajectory_id: t.trajectory_id,
            workspace_id: t.environment.workspace_id,
            pair_source: 'HUMAN_POST_EDIT',
            prompt: promptMsgs,
            rejected: [{ role: 'assistant', content: `\`\`\`diff\n${agentDiff}\n\`\`\`` }],
            chosen: [{ role: 'assistant', content: `\`\`\`diff\n${finalDiff}\n\`\`\`` }],
            overlap_ratio: t.git_snapshots.overlap_ratio,
            evidence_diff_blob: t.git_snapshots.human_post_edit_diff_blob ?? chosenBlobRef,
            created_at: new Date().toISOString(),
          });
        }
      }

      if (dpoIncludeLoops && t.observed_signals.dead_loop_spans.length > 0 && verified) {
        const span = t.observed_signals.dead_loop_spans[0];
        const loopSteps = t.steps
          .filter((s) => s.step_index >= span.start_step && s.step_index <= span.end_step)
          .map((s) => ({ role: s.role, content: s.content || JSON.stringify(s.actions ?? []) }));
        const recoveryStep = t.steps.find(
          (s) => s.step_index > span.end_step && s.role === 'assistant' && !s.pruned_as_dead_loop
        );
        if (loopSteps.length > 0 && recoveryStep) {
          const pairId = `dpo_loop_${t.trajectory_id}_${span.start_step}`;
          dpoById.set(pairId, {
            pair_id: pairId,
            trajectory_id: t.trajectory_id,
            workspace_id: t.environment.workspace_id,
            pair_source: 'LOOP_VS_CLEAN',
            prompt: promptMsgs,
            rejected: loopSteps,
            chosen: [{ role: 'assistant', content: recoveryStep.content || JSON.stringify(recoveryStep.actions ?? []) }],
            created_at: new Date().toISOString(),
          });
        }
      }

      if (dpoIncludeInterrupts && t.observed_signals.user_interrupted) {
        const cancelIdx = t.steps.findIndex((s) => s.control_event?.kind === 'USER_CANCELED');
        const before = cancelIdx > 0 ? t.steps[cancelIdx - 1] : undefined;
        const after = cancelIdx >= 0 ? t.steps[cancelIdx + 1] : undefined;
        if (before && after && before.role === 'assistant' && after.role === 'assistant') {
          const pairId = `dpo_int_${t.trajectory_id}`;
          dpoById.set(pairId, {
            pair_id: pairId,
            trajectory_id: t.trajectory_id,
            workspace_id: t.environment.workspace_id,
            pair_source: 'USER_INTERRUPTED',
            prompt: promptMsgs,
            rejected: [{ role: 'assistant', content: before.content }],
            chosen: [{ role: 'assistant', content: after.content }],
            created_at: new Date().toISOString(),
          });
        }
      }
    }
  }

  // Allowlist-only merge of pre-existing DPO pairs: never leak unselected, unverified, or private pairs
  for (const existing of existingDpoPairs ?? []) {
    if (eligibleDpoIds.has(existing.trajectory_id) && !dpoById.has(existing.pair_id)) {
      dpoById.set(existing.pair_id, existing);
    }
  }
  const dpoPairs = [...dpoById.values()];

  // Compliance Gate ④: structured pre-serialization scrub pass on content fields ONLY.
  // Always runs even when customWords is empty (covers legacy pre-v0.4 soft PII + newly added words)
  // while leaving JSON keys/roles intact and keeping unresolved high-risk secrets/CN_ID/card for
  // red-light blocking in scanComplianceFlags().
  const exportScrubber = new SecretScrubber({
    customWords,
    redactSecrets: false,
    redactPii: true,
    redactHighRiskPii: false,
  });
  const scrubbedTrack0Objs = track0Records.map((rec) =>
    scrubTrajectoryContent(rec, exportScrubber)
  );
  const scrubbedTrack0 = scrubbedTrack0Objs.map((rec) => JSON.stringify(rec));

  const scrubbedTrack1Objs = track1Records.map((compiled) => {
    const cleanCompiled = scrubCompiledContent(compiled, exportScrubber);
    return sftFormat === 'sharegpt' ? toShareGptRecord(cleanCompiled) : cleanCompiled;
  });
  const scrubbedTrack1 = scrubbedTrack1Objs.map((rec) => JSON.stringify(rec));

  const scrubbedDpoObjs = dpoPairs.map((d) => scrubDpoPairContent(d, exportScrubber));
  const scrubbedDpoLines = scrubbedDpoObjs.map((d) => JSON.stringify(d));
  const skillEntries: Array<{ slug: string; content: string }> = [];
  if (formats.has('skill') && verifiedByWorkspace.size > 0) {
    for (const [wsId, wsTrajs] of verifiedByWorkspace.entries()) {
      const slug = `workspace-playbook-${wsId.slice(0, 8)}`;
      const rawSkill = buildSkillMarkdown(slug, wsTrajs);
      skillEntries.push({
        slug,
        content: exportScrubber.scrubText(rawSkill),
      });
    }
  }

  // Final pre-export red-light scan across content values ONLY (never JSON structural keys/roles).
  // Static `tools`/`candidate_tools` schemas are scanned for secrets/CN_ID/cards (customWords = [])
  // so generic words in redact-words.txt never false-block TargetProfile schema descriptions.
  const scanChunks: string[] = [];
  const toolSchemaChunks: string[] = [];
  for (const obj of scrubbedTrack0Objs) {
    collectContentTexts(obj, scanChunks);
    if (obj.candidate_tools?.length) {
      toolSchemaChunks.push(JSON.stringify(obj.candidate_tools));
    }
  }
  for (const obj of scrubbedTrack1Objs) {
    collectContentTexts(obj, scanChunks);
    const maybeTools = (obj as { tools?: unknown }).tools;
    if (maybeTools) {
      toolSchemaChunks.push(JSON.stringify(maybeTools));
    }
  }
  for (const obj of scrubbedDpoObjs) collectContentTexts(obj, scanChunks);
  for (const s of skillEntries) scanChunks.push(s.content);

  const mergedFlags = new Map<string, { kind: string; count: number; sample: string }>();
  for (const f of scanComplianceFlags(scanChunks.join('\n'), customWords)) {
    mergedFlags.set(f.kind, { ...f });
  }
  if (toolSchemaChunks.length > 0) {
    for (const f of scanComplianceFlags(toolSchemaChunks.join('\n'), [])) {
      const existing = mergedFlags.get(f.kind);
      if (existing) {
        existing.count += f.count;
      } else {
        mergedFlags.set(f.kind, { ...f });
      }
    }
  }
  const flaggedFindings = [...mergedFlags.values()];
  const blocked = flaggedFindings.length > 0 && !allowFlagged;
  const optionalScanners = detectOptionalComplianceScanners();

  const files: ExportReport['files'] = {
    skills: [],
    manifest: path.join(options.outputDir, 'export-manifest.json'),
  };

  const complianceSummary = {
    license_policy: licensePolicy,
    license_breakdown: licenseBreakdown,
    pii_redactions: exportScrubber.piiRedactionCount,
    custom_word_redactions: exportScrubber.customWordRedactionCount,
    flagged_findings: flaggedFindings,
    blocked,
    optional_external_scanners: optionalScanners,
  };

  const buildReport = (): ExportReport => ({
    batch_id: batchId,
    output_dir: options.outputDir,
    profile_id: profile.profile_id,
    sft_format: sftFormat,
    files,
    counts: {
      input_trajectories: trajectories.length,
      track0_cleaned_atif: scrubbedTrack0.length,
      track1_sft: scrubbedTrack1.length,
      track2_dpo: scrubbedDpoLines.length,
      track3_skills: files.skills.length,
      skipped_private: skippedPrivate,
      skipped_license_policy: skippedLicensePolicy,
      skipped_unverified: skippedUnverified,
      skipped_roundtrip_mismatch: skippedRoundtripMismatch,
      pruned_dead_loop_steps: totalPrunedSteps,
    },
    compliance: complianceSummary,
    skipped,
  });

  if (blocked) {
    fs.writeFileSync(files.manifest, JSON.stringify(buildReport(), null, 2), 'utf8');
    const summary = flaggedFindings.map((f) => `${f.kind}(${f.count})`).join(', ');
    throw new Error(
      `COMPLIANCE_BLOCKED: Detected unresolved sensitive items before export: ${summary}. Review manifest at ${files.manifest} or pass --allow-flagged to override.`
    );
  }

  const writeTrackFile = (baseName: string, lines: string[]): string => {
    const text = lines.length > 0 ? `${lines.join('\n')}\n` : '';
    if (useGzip) {
      const p = path.join(options.outputDir, `${baseName}.gz`);
      fs.writeFileSync(p, zlib.gzipSync(Buffer.from(text, 'utf8'), { level: 6 }));
      return p;
    }
    const p = path.join(options.outputDir, baseName);
    fs.writeFileSync(p, text, 'utf8');
    return p;
  };

  if (formats.has('atif')) {
    files.cleaned_atif = writeTrackFile('cleaned.atif.jsonl', scrubbedTrack0);
  }

  if (formats.has('sft')) {
    files.sft = writeTrackFile('sft.jsonl', scrubbedTrack1);
  }

  if (formats.has('dpo')) {
    files.dpo = writeTrackFile('dpo.jsonl', scrubbedDpoLines);
  }

  // Track 3: generate ONE SKILL.md per workspace (never mix multiple projects!)
  for (const sk of skillEntries) {
    const skillDir = path.join(options.outputDir, 'skills', sk.slug);
    fs.mkdirSync(skillDir, { recursive: true });
    const skillPath = path.join(skillDir, 'SKILL.md');
    fs.writeFileSync(skillPath, sk.content, 'utf8');
    files.skills.push(skillPath);
  }

  const report = buildReport();
  fs.writeFileSync(files.manifest, JSON.stringify(report, null, 2), 'utf8');
  return report;
}

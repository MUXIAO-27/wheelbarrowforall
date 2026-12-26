import { sha256Text } from './blobs.ts';
import type {
  DeadLoopSpan,
  HarvesterActionV2,
  HarvesterStepV2,
  ObservedSignals,
  VerificationEvent,
  VerifierStatus,
} from './types.ts';

const VERIFICATION_RULES: Array<{
  category: VerificationEvent['category'];
  regex: RegExp;
}> = [
  {
    category: 'test',
    regex: /\b(pytest|vitest|jest|mocha|cargo\s+test|go\s+test|npm\s+test|npm\s+run\s+test|pnpm\s+test|node\s+(?:--[^\s]+\s+)*--test|dotnet\s+test|mvn\s+test|gradle\s+test)\b/i,
  },
  {
    category: 'typecheck',
    regex: /\b(tsc|mypy|pyright|cargo\s+check|go\s+vet|npm\s+run\s+typecheck)\b/i,
  },
  {
    category: 'lint',
    regex: /\b(eslint|ruff|flake8|pylint|clippy|npm\s+run\s+lint|pnpm\s+lint|biome\s+check)\b/i,
  },
  {
    category: 'build',
    regex: /\b(npm\s+run\s+build|pnpm\s+build|cargo\s+build|go\s+build|vite\s+build|next\s+build|webpack|mvn\s+package|dotnet\s+build)\b/i,
  },
];

export function extractCommandFromAction(action: HarvesterActionV2): string {
  const args = action.arguments ?? {};
  const cmd = args.CommandLine ?? args.command ?? args.cmd;
  if (typeof cmd === 'string') return cmd;
  if (Array.isArray(cmd)) return cmd.map(String).join(' ');
  return '';
}

export function extractExitCode(action: HarvesterActionV2): number | undefined {
  if (typeof action.exit_code === 'number') return action.exit_code;
  const text = action.observation_preview ?? '';
  const match = /(?:Command exited with code|exit status|exited with status|Process exited with code)\s+(-?\d+)/i.exec(text);
  if (match) return Number(match[1]);
  if (action.is_error) return 1;
  return undefined;
}

export function computeErrorFingerprint(text: string): string | undefined {
  if (!text) return undefined;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('Created At:') && !l.startsWith('Completed At:'));
  const errorLine =
    lines.find((l) => /\b(error|err|exception|fail|failed|traceback|syntaxerror|typeerror|referenceerror|assertionerror)\b/i.test(l)) ??
    lines[0];
  if (!errorLine) return undefined;
  // Normalize volatile line numbers, timestamps, and memory addresses
  const normalized = errorLine
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.+-]+Z?\b/g, '<TS>')
    .replace(/:\d+:\d+/g, ':<L>:<C>')
    .replace(/0x[0-9a-f]+/gi, '<ADDR>')
    .replace(/\b\d{4,}\b/g, '<NUM>')
    .toLowerCase();
  return `err_${sha256Text(normalized).slice(0, 12)}`;
}

function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const setA = new Set(a.toLowerCase().split(/\W+/).filter(Boolean));
  const setB = new Set(b.toLowerCase().split(/\W+/).filter(Boolean));
  if (setA.size === 0 && setB.size === 0) return 1;
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 1 : intersection / union;
}

function actionSignature(action: HarvesterActionV2): string {
  return `${action.tool_name}::${JSON.stringify(action.arguments ?? {})}`;
}

export function extractVerificationEvents(steps: HarvesterStepV2[]): VerificationEvent[] {
  const events: VerificationEvent[] = [];
  for (const step of steps) {
    if (!step.actions) continue;
    for (const action of step.actions) {
      if (action.primitive_op && action.primitive_op !== 'shell.exec') continue;
      const command = extractCommandFromAction(action);
      if (!command) continue;
      for (const rule of VERIFICATION_RULES) {
        if (rule.regex.test(command)) {
          const exitCode = extractExitCode(action) ?? (action.is_error ? 1 : 0);
          const fp =
            exitCode !== 0
              ? action.error_fingerprint ?? computeErrorFingerprint(action.observation_preview)
              : undefined;
          events.push({
            step_index: step.step_index,
            category: rule.category,
            command: command.slice(0, 300),
            exit_code: exitCode,
            error_fingerprint: fp,
          });
          break;
        }
      }
    }
  }
  return events;
}

export interface DeadLoopOptions {
  minRepeats?: number;
  similarityThreshold?: number;
}

/**
 * Deterministic dead-loop detector (minimal prior):
 * 1) >= minRepeats consecutive failed single-action steps with near-identical arguments & identical error fingerprint
 * 2) A -> B -> A -> B oscillating shadow_tree_after hashes across >= 4 edit steps
 */
export function detectDeadLoops(
  steps: HarvesterStepV2[],
  options: DeadLoopOptions = {}
): DeadLoopSpan[] {
  const minRepeats = options.minRepeats ?? 3;
  const similarityThreshold = options.similarityThreshold ?? 0.95;
  const spans: DeadLoopSpan[] = [];

  // Pattern 1: repeated near-identical failing action calls
  const assistantActions = steps
    .filter((s) => s.role === 'assistant' && s.actions && s.actions.length === 1)
    .map((s) => ({ step: s, action: s.actions![0] }));

  let runStart = 0;
  for (let i = 1; i <= assistantActions.length; i++) {
    const prev = assistantActions[i - 1];
    const curr = i < assistantActions.length ? assistantActions[i] : null;
    const prevFp = prev.action.is_error
      ? prev.action.error_fingerprint ?? computeErrorFingerprint(prev.action.observation_preview)
      : undefined;
    const currFp = curr && curr.action.is_error
      ? curr.action.error_fingerprint ?? computeErrorFingerprint(curr.action.observation_preview)
      : undefined;

    const sameLoop =
      curr !== null &&
      prev.action.is_error &&
      curr.action.is_error &&
      prevFp !== undefined &&
      prevFp === currFp &&
      prev.action.tool_name === curr.action.tool_name &&
      tokenSimilarity(actionSignature(prev.action), actionSignature(curr.action)) >= similarityThreshold;

    if (!sameLoop) {
      const runLen = i - runStart;
      if (runLen >= minRepeats && prevFp) {
        spans.push({
          start_step: assistantActions[runStart].step.step_index,
          end_step: assistantActions[i - 1].step.step_index,
          reason: `repeated_identical_error:${prevFp} (x${runLen})`,
          pruned: false,
        });
      }
      runStart = i;
    }
  }

  // Pattern 2: A -> B -> A -> B tree hash oscillation
  const treeSteps: Array<{ stepIndex: number; tree: string }> = [];
  for (const s of steps) {
    const lastWithTree = s.actions?.findLast((a) => Boolean(a.shadow_tree_after));
    if (lastWithTree?.shadow_tree_after) {
      treeSteps.push({ stepIndex: s.step_index, tree: lastWithTree.shadow_tree_after });
    }
  }

  for (let i = 0; i + 3 < treeSteps.length; i++) {
    const a1 = treeSteps[i];
    const b1 = treeSteps[i + 1];
    const a2 = treeSteps[i + 2];
    const b2 = treeSteps[i + 3];
    if (a1.tree !== b1.tree && a1.tree === a2.tree && b1.tree === b2.tree) {
      spans.push({
        start_step: a1.stepIndex,
        end_step: b2.stepIndex,
        reason: `tree_oscillation:${a1.tree.slice(0, 8)}<->${b1.tree.slice(0, 8)}`,
        pruned: false,
      });
      i += 3;
    }
  }

  return spans;
}

/**
 * Ensures step indices are unique, non-negative, strictly increasing integers (0..N-1 if renumbered).
 * Protects SQLite PRIMARY KEY (trajectory_id, step_index) and downstream verification references.
 */
export function normalizeStepIndices(
  steps: HarvesterStepV2[]
): { steps: HarvesterStepV2[]; renumbered: boolean } {
  let prev = -1;
  let valid = true;
  for (const s of steps) {
    if (
      typeof s.step_index !== 'number' ||
      !Number.isInteger(s.step_index) ||
      s.step_index < 0 ||
      s.step_index <= prev
    ) {
      valid = false;
      break;
    }
    prev = s.step_index;
  }
  if (valid) {
    return { steps, renumbered: false };
  }
  return {
    steps: steps.map((s, idx) => ({ ...s, step_index: idx })),
    renumbered: true,
  };
}

/**
 * Minimal-prior objective signal analysis.
 * Never attaches hardcoded training weights or negative labels to USER_CANCELED.
 */
export function analyzeObservedSignals(
  steps: HarvesterStepV2[],
  pruneDeadLoops = true
): ObservedSignals {
  const verificationEvents = extractVerificationEvents(steps);
  const deadLoopSpans = detectDeadLoops(steps);

  let hadToolError = false;
  let lastErrorStep = -1;
  let userInterrupted = false;

  for (const step of steps) {
    // Reset any stale prune mark before applying current policy
    step.pruned_as_dead_loop = false;

    if (step.control_event && step.control_event.kind === 'USER_CANCELED') {
      userInterrupted = true;
    }

    if (step.actions) {
      for (const action of step.actions) {
        if (action.is_error) {
          hadToolError = true;
          lastErrorStep = Math.max(lastErrorStep, step.step_index);
          if (!action.error_fingerprint) {
            action.error_fingerprint = computeErrorFingerprint(action.observation_preview);
          }
        }
      }
    }
  }

  let finalVerifierStatus: VerifierStatus = 'UNVERIFIED';
  if (verificationEvents.length > 0) {
    const last = verificationEvents[verificationEvents.length - 1];
    finalVerifierStatus = last.exit_code === 0 ? 'VERIFIED_PASS' : 'VERIFIED_FAIL';
  }

  const errorResolvedLater =
    hadToolError &&
    verificationEvents.some((ev) => ev.step_index > lastErrorStep && ev.exit_code === 0);

  if (pruneDeadLoops && deadLoopSpans.length > 0) {
    for (const span of deadLoopSpans) {
      span.pruned = true;
      for (const step of steps) {
        if (step.step_index >= span.start_step && step.step_index <= span.end_step) {
          step.pruned_as_dead_loop = true;
        }
      }
    }
  }

  return {
    final_verifier_status: finalVerifierStatus,
    had_tool_error: hadToolError,
    error_resolved_later: errorResolvedLater,
    user_interrupted: userInterrupted,
    dead_loop_spans: deadLoopSpans,
    verification_events: verificationEvents,
  };
}

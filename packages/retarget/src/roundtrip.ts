export interface RoundtripEditOp {
  op: 'write' | 'edit';
  path: string;
  content?: string;
  old_str?: string;
  new_str?: string;
  step_index: number;
}

export interface RoundtripMismatch {
  path: string;
  reason: string;
}

export interface RoundtripResult {
  passed: boolean;
  appliedOps: number;
  touchedFiles: string[];
  mismatches: RoundtripMismatch[];
  failureReason?: string;
}

function normalizeRelPath(inputPath: string, virtualRoot = '/workspace/repo'): string {
  let p = inputPath.replace(/\\/g, '/').replace(/\/+/g, '/');
  if (p.startsWith(`${virtualRoot}/`)) {
    p = p.slice(virtualRoot.length + 1);
  }
  p = p.replace(/^\.\//, '');
  return p;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count += 1;
    idx += needle.length;
  }
  return count;
}

/**
 * 0-LLM Deterministic Translator Roundtrip Verifier.
 *
 * Replays translated `fs.write` and `fs.edit` operations in memory against `t0Files`
 * and checks that every touched file matches `expectedEndFiles` byte-for-byte.
 * Makes ZERO LLM calls — it tests translator fidelity, NOT task solvability.
 */
export function verifyRoundtrip(params: {
  t0Files: Map<string, string>;
  ops: RoundtripEditOp[];
  expectedEndFiles: Map<string, string>;
  virtualRoot?: string;
}): RoundtripResult {
  const virtualRoot = params.virtualRoot ?? '/workspace/repo';
  const state = new Map<string, string>(params.t0Files);
  const touched = new Set<string>();
  const mismatches: RoundtripMismatch[] = [];
  let appliedOps = 0;

  for (const op of params.ops) {
    const rel = normalizeRelPath(op.path, virtualRoot);
    touched.add(rel);

    if (op.op === 'write') {
      state.set(rel, (op.content ?? '').replace(/\r\n/g, '\n'));
      appliedOps += 1;
      continue;
    }

    if (op.op === 'edit') {
      const currentRaw = state.get(rel);
      if (currentRaw === undefined) {
        mismatches.push({
          path: rel,
          reason: `step ${op.step_index}: target file does not exist in virtual tree`,
        });
        continue;
      }
      const current = currentRaw.replace(/\r\n/g, '\n');
      const oldStr = (op.old_str ?? '').replace(/\r\n/g, '\n');
      const newStr = (op.new_str ?? '').replace(/\r\n/g, '\n');

      const occurrences = countOccurrences(current, oldStr);
      if (occurrences === 0) {
        mismatches.push({
          path: rel,
          reason: `step ${op.step_index}: old_str not found in ${rel}`,
        });
        continue;
      }
      if (occurrences > 1) {
        mismatches.push({
          path: rel,
          reason: `step ${op.step_index}: old_str matched ${occurrences} times (must be unique)`,
        });
        continue;
      }

      const idx = current.indexOf(oldStr);
      state.set(rel, current.slice(0, idx) + newStr + current.slice(idx + oldStr.length));
      appliedOps += 1;
    }
  }

  for (const rel of touched) {
    const got = (state.get(rel) ?? '').replace(/\r\n/g, '\n');
    const expected = (params.expectedEndFiles.get(rel) ?? '').replace(/\r\n/g, '\n');
    if (got !== expected) {
      mismatches.push({
        path: rel,
        reason: `final content mismatch after deterministic replay (got ${got.length} chars, expected ${expected.length} chars)`,
      });
    }
  }

  return {
    passed: mismatches.length === 0,
    appliedOps,
    touchedFiles: [...touched].sort(),
    mismatches,
    failureReason:
      mismatches.length > 0 ? `RETARGET_PATCH_MISMATCH: ${mismatches[0].reason}` : undefined,
  };
}

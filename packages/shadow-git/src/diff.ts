export interface FileDiffSummary {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  addedLines: string[];
  removedLines: string[];
  unified: string;
}

export interface TreeDiffResult {
  changedFiles: FileDiffSummary[];
  unifiedDiff: string;
  stats: {
    filesChanged: number;
    insertions: number;
    deletions: number;
  };
}

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

/**
 * Pure-Node line diff producing standard unified diff hunks.
 * Uses prefix/suffix trimming + bounded LCS fallback so large files remain fast.
 */
export function unifiedDiffForFile(filePath: string, oldText: string, newText: string): FileDiffSummary {
  const status: FileDiffSummary['status'] =
    oldText === '' && newText !== ''
      ? 'added'
      : oldText !== '' && newText === ''
        ? 'deleted'
        : 'modified';

  const a = splitLines(oldText);
  const b = splitLines(newText);

  // Trim identical prefix & suffix
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const ops: Array<{ kind: ' ' | '-' | '+'; line: string }> = [];
  const contextStart = Math.max(0, prefix - 3);
  for (let i = contextStart; i < prefix; i++) {
    ops.push({ kind: ' ', line: a[i] });
  }

  const addedLines: string[] = [];
  const removedLines: string[] = [];

  if (aMid.length * bMid.length <= 200_000) {
    // Exact LCS for reasonable hunk sizes
    const m = aMid.length;
    const n = bMid.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (aMid[i] === bMid[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        ops.push({ kind: ' ', line: aMid[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ kind: '-', line: aMid[i] });
        removedLines.push(aMid[i]);
        i += 1;
      } else {
        ops.push({ kind: '+', line: bMid[j] });
        addedLines.push(bMid[j]);
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ kind: '-', line: aMid[i] });
      removedLines.push(aMid[i]);
      i += 1;
    }
    while (j < n) {
      ops.push({ kind: '+', line: bMid[j] });
      addedLines.push(bMid[j]);
      j += 1;
    }
  } else {
    // Bounded fallback for massive rewritten files
    for (const line of aMid) {
      ops.push({ kind: '-', line });
      removedLines.push(line);
    }
    for (const line of bMid) {
      ops.push({ kind: '+', line });
      addedLines.push(line);
    }
  }

  const contextEnd = Math.min(suffix, 3);
  for (let i = 0; i < contextEnd; i++) {
    ops.push({ kind: ' ', line: a[a.length - suffix + i] });
  }

  const oldStart = status === 'added' ? 0 : contextStart + 1;
  const oldLen = status === 'added' ? 0 : (prefix - contextStart) + aMid.length + contextEnd;
  const newStart = status === 'deleted' ? 0 : contextStart + 1;
  const newLen = status === 'deleted' ? 0 : (prefix - contextStart) + bMid.length + contextEnd;

  const header = [
    `--- ${status === 'added' ? '/dev/null' : `a/${filePath}`}`,
    `+++ ${status === 'deleted' ? '/dev/null' : `b/${filePath}`}`,
    `@@ -${oldStart},${oldLen} +${newStart},${newLen} @@`,
  ];

  const body = ops.map((op) => `${op.kind}${op.line}`);
  return {
    path: filePath,
    status,
    addedLines,
    removedLines,
    unified: [...header, ...body].join('\n'),
  };
}

export function diffFileMaps(before: Map<string, string>, after: Map<string, string>): TreeDiffResult {
  const allPaths = new Set<string>([...before.keys(), ...after.keys()]);
  const sorted = [...allPaths].sort();

  const changedFiles: FileDiffSummary[] = [];
  let insertions = 0;
  let deletions = 0;

  for (const relPath of sorted) {
    const oldVal = before.get(relPath);
    const newVal = after.get(relPath);
    if (oldVal === newVal) continue;
    const summary = unifiedDiffForFile(relPath, oldVal ?? '', newVal ?? '');
    changedFiles.push(summary);
    insertions += summary.addedLines.length;
    deletions += summary.removedLines.length;
  }

  return {
    changedFiles,
    unifiedDiff: changedFiles.map((f) => f.unified).join('\n'),
    stats: {
      filesChanged: changedFiles.length,
      insertions,
      deletions,
    },
  };
}

/**
 * Computes how much of the agent's changes survived into the human's final tree.
 * Returns a ratio in [0, 1].
 */
export function computeOverlapRatio(
  t0: Map<string, string>,
  tAgentEnd: Map<string, string>,
  tHumanFinal: Map<string, string>
): number {
  const agentDiff = diffFileMaps(t0, tAgentEnd);
  if (agentDiff.changedFiles.length === 0) return 0;

  let agentTotal = 0;
  let survived = 0;

  for (const file of agentDiff.changedFiles) {
    const finalContent = tHumanFinal.get(file.path) ?? '';
    const finalLines = new Set(splitLines(finalContent));
    const added = file.addedLines.filter((l) => l.trim().length > 0);
    if (added.length === 0) {
      // Deletion-only change counts as survived if file still matches agent end
      agentTotal += 1;
      if (finalContent === (tAgentEnd.get(file.path) ?? '')) {
        survived += 1;
      }
      continue;
    }
    agentTotal += added.length;
    for (const line of added) {
      if (finalLines.has(line)) survived += 1;
    }
  }

  return agentTotal === 0 ? 0 : Math.min(1, survived / agentTotal);
}

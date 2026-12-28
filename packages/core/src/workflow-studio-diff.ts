import type {
  StructuredDiffHunk,
  StructuredDiffLine,
  StructuredTextDiff,
} from '../../contracts/src/workflow-studio.ts';

export const MAX_LCS_CELLS = 250_000;
export const DIFF_CONTEXT_LINES = 2;

export function normalizeLines(value: string): string[] {
  if (value === '') return [];
  return value.replace(/\r\n|\r/g, '\n').split('\n');
}

export function buildHunks(ops: StructuredDiffLine[]): StructuredDiffHunk[] {
  const changedIndices: number[] = [];
  ops.forEach((op, idx) => {
    if (op.kind !== 'context') changedIndices.push(idx);
  });
  if (changedIndices.length === 0) return [];

  const ranges: Array<[number, number]> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - DIFF_CONTEXT_LINES);
    const end = Math.min(ops.length - 1, idx + DIFF_CONTEXT_LINES);
    const last = ranges.at(-1);
    if (last && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  return ranges.map(([start, end]) => {
    const slice = ops.slice(start, end + 1);
    const firstOld = slice.find(line => line.oldLine !== null)?.oldLine ?? 1;
    const firstNew = slice.find(line => line.newLine !== null)?.newLine ?? 1;
    const oldLines = slice.filter(line => line.kind !== 'added').length;
    const newLines = slice.filter(line => line.kind !== 'removed').length;
    return {
      oldStart: oldLines === 0 ? Math.max(0, firstOld - 1) : firstOld,
      oldLines,
      newStart: newLines === 0 ? Math.max(0, firstNew - 1) : firstNew,
      newLines,
      lines: slice,
    };
  });
}

/** Deterministic line-based LCS structured diff shared by E7 and M4. */
export function computeStructuredTextDiff(
  before: string,
  after: string,
  path: string | null = null,
): StructuredTextDiff {
  const normBefore = before.replace(/\r\n|\r/g, '\n');
  const normAfter = after.replace(/\r\n|\r/g, '\n');
  const identical = normBefore === normAfter;
  const onlyWhitespaceDiff =
    !identical && normBefore.replace(/\s+/g, '') === normAfter.replace(/\s+/g, '');

  const a = normalizeLines(normBefore);
  const b = normalizeLines(normAfter);

  if (identical) {
    return {
      path,
      identical: true,
      onlyWhitespaceDiff: false,
      addedLines: 0,
      removedLines: 0,
      unchangedLines: a.length,
      similarityRatio: 1,
      truncated: false,
      hunks: [],
    };
  }

  const cells = (a.length + 1) * (b.length + 1);
  if (cells > MAX_LCS_CELLS) {
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < a.length - prefix &&
      suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
      suffix++;
    }
    const unchangedLines = prefix + suffix;
    const removedCount = a.length - unchangedLines;
    const addedCount = b.length - unchangedLines;
    const lines: StructuredDiffLine[] = [];
    for (let i = Math.max(0, prefix - DIFF_CONTEXT_LINES); i < prefix; i++) {
      lines.push({ kind: 'context', text: a[i]!, oldLine: i + 1, newLine: i + 1 });
    }
    for (let i = prefix; i < Math.min(a.length - suffix, prefix + 100); i++) {
      lines.push({ kind: 'removed', text: a[i]!, oldLine: i + 1, newLine: null });
    }
    for (let j = prefix; j < Math.min(b.length - suffix, prefix + 100); j++) {
      lines.push({ kind: 'added', text: b[j]!, oldLine: null, newLine: j + 1 });
    }
    const denom = a.length + b.length;
    return {
      path,
      identical: false,
      onlyWhitespaceDiff,
      addedLines: addedCount,
      removedLines: removedCount,
      unchangedLines,
      similarityRatio: denom === 0 ? 1 : Number(((2 * unchangedLines) / denom).toFixed(4)),
      truncated: true,
      hunks: buildHunks(lines),
    };
  }

  const stride = b.length + 1;
  const dp = new Uint32Array((a.length + 1) * stride);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const pos = i * stride + j;
      dp[pos] =
        a[i] === b[j]
          ? 1 + dp[pos + stride + 1]!
          : Math.max(dp[pos + stride]!, dp[pos + 1]!);
    }
  }

  const ops: StructuredDiffLine[] = [];
  let i = 0;
  let j = 0;
  let addedLines = 0;
  let removedLines = 0;
  let unchangedLines = 0;

  while (i < a.length || j < b.length) {
    const pos = i * stride + j;
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push({ kind: 'context', text: a[i]!, oldLine: i + 1, newLine: j + 1 });
      unchangedLines++;
      i++;
      j++;
    } else if (i < a.length && (j === b.length || dp[pos + stride]! >= dp[pos + 1]!)) {
      ops.push({ kind: 'removed', text: a[i]!, oldLine: i + 1, newLine: null });
      removedLines++;
      i++;
    } else {
      ops.push({ kind: 'added', text: b[j]!, oldLine: null, newLine: j + 1 });
      addedLines++;
      j++;
    }
  }

  const denom = a.length + b.length;
  return {
    path,
    identical: false,
    onlyWhitespaceDiff,
    addedLines,
    removedLines,
    unchangedLines,
    similarityRatio: denom === 0 ? 1 : Number(((2 * unchangedLines) / denom).toFixed(4)),
    truncated: false,
    hunks: buildHunks(ops),
  };
}

import { diffArrays } from 'diff';

/** Inclusive, 0-based line range (`startLine`..`endLine`). */
export interface LineRange {
  startLine: number;
  endLine: number;
}

export interface ReferenceHighlights {
  local: LineRange[];
  base: LineRange[];
  remote: LineRange[];
}

interface SideDiff {
  /** Ranges of lines in the old text that were removed or replaced. */
  oldRanges: LineRange[];
  /** Ranges of lines in the new text that were added or replaced. */
  newRanges: LineRange[];
}

function mergeRanges(ranges: LineRange[]): LineRange[] {
  const sorted = [...ranges].sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  const merged: LineRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.startLine <= last.endLine + 1) {
      last.endLine = Math.max(last.endLine, range.endLine);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function diffSides(oldLines: string[], newLines: string[]): SideDiff {
  const changes = diffArrays(oldLines, newLines);
  const oldRanges: LineRange[] = [];
  const newRanges: LineRange[] = [];
  let oldLine = 0;
  let newLine = 0;

  for (const change of changes) {
    const count = change.count ?? change.value.length;
    const removed = change.removed === true;
    const added = change.added === true;

    if (removed) {
      oldRanges.push({ startLine: oldLine, endLine: oldLine + count - 1 });
    }
    if (added) {
      newRanges.push({ startLine: newLine, endLine: newLine + count - 1 });
    }
    if (!added) oldLine += count;
    if (!removed) newLine += count;
  }

  return { oldRanges, newRanges };
}

/**
 * Line ranges to highlight in the Local / Base / Remote reference panes.
 *
 * Local and Remote highlight lines that differ from Base (added or replaced).
 * Base highlights lines that either side removed or replaced. When there is no
 * common Base (add/add), Local and Remote are compared against each other.
 * A missing side (deleted file) contributes no ranges of its own.
 */
export function computeReferenceHighlights(input: {
  base: string | null;
  local: string | null;
  remote: string | null;
}): ReferenceHighlights {
  const baseLines = input.base === null ? null : input.base.split('\n');
  const localLines = input.local === null ? null : input.local.split('\n');
  const remoteLines = input.remote === null ? null : input.remote.split('\n');

  const localRanges: LineRange[] = [];
  const baseRanges: LineRange[] = [];
  const remoteRanges: LineRange[] = [];

  if (baseLines) {
    if (localLines) {
      const diff = diffSides(baseLines, localLines);
      localRanges.push(...diff.newRanges);
      baseRanges.push(...diff.oldRanges);
    }
    if (remoteLines) {
      const diff = diffSides(baseLines, remoteLines);
      remoteRanges.push(...diff.newRanges);
      baseRanges.push(...diff.oldRanges);
    }
  } else if (localLines && remoteLines) {
    const diff = diffSides(localLines, remoteLines);
    localRanges.push(...diff.oldRanges);
    remoteRanges.push(...diff.newRanges);
  }

  return {
    local: mergeRanges(localRanges),
    base: mergeRanges(baseRanges),
    remote: mergeRanges(remoteRanges),
  };
}

import { diffArrays } from 'diff';

export type DiffChangeKind = 'added' | 'deleted' | 'modified';

export interface DiffLineMark {
  /** 0-based line index within that side's text. */
  line: number;
  kind: DiffChangeKind;
}

export interface DiffBlock {
  index: number;
  kind: DiffChangeKind;
  /** 0-based inclusive line range in the old text, or -1 when the block has no old lines. */
  oldStartLine: number;
  oldEndLine: number;
  newStartLine: number;
  newEndLine: number;
  /** 0-based line to center each pane on when jumping to this block. */
  oldAnchorLine: number;
  newAnchorLine: number;
}

export interface SideBySideDiff {
  oldLines: string[];
  newLines: string[];
  oldMarks: DiffLineMark[];
  newMarks: DiffLineMark[];
  blocks: DiffBlock[];
}

function clampLine(line: number, lineCount: number): number {
  return Math.max(0, Math.min(line, Math.max(0, lineCount - 1)));
}

/**
 * Compute a side-by-side line diff between the old and new versions of a file.
 * Adjacent removed+added lines form a "modified" block; removed-only lines are
 * "deleted" and added-only lines are "added". Missing sides (null) count as
 * files with no lines.
 */
export function computeSideBySideDiff(
  oldText: string | null,
  newText: string | null,
): SideBySideDiff {
  const oldLines = oldText === null ? [] : oldText.split('\n');
  const newLines = newText === null ? [] : newText.split('\n');
  const changes = diffArrays(oldLines, newLines);

  const oldMarks: DiffLineMark[] = [];
  const newMarks: DiffLineMark[] = [];
  const blocks: DiffBlock[] = [];

  let oldCursor = 0;
  let newCursor = 0;
  let pendingRemoved: number[] = [];
  let pendingAdded: number[] = [];

  const flush = () => {
    if (pendingRemoved.length === 0 && pendingAdded.length === 0) return;
    const kind: DiffChangeKind =
      pendingRemoved.length > 0 && pendingAdded.length > 0
        ? 'modified'
        : pendingRemoved.length > 0
          ? 'deleted'
          : 'added';

    if (kind === 'modified') {
      for (const line of pendingRemoved) oldMarks.push({ line, kind: 'modified' });
      for (const line of pendingAdded) newMarks.push({ line, kind: 'modified' });
    } else if (kind === 'deleted') {
      for (const line of pendingRemoved) oldMarks.push({ line, kind: 'deleted' });
    } else {
      for (const line of pendingAdded) newMarks.push({ line, kind: 'added' });
    }

    const oldStartLine = pendingRemoved.length > 0 ? pendingRemoved[0] : -1;
    const oldEndLine =
      pendingRemoved.length > 0 ? pendingRemoved[pendingRemoved.length - 1] : -1;
    const newStartLine = pendingAdded.length > 0 ? pendingAdded[0] : -1;
    const newEndLine = pendingAdded.length > 0 ? pendingAdded[pendingAdded.length - 1] : -1;

    blocks.push({
      index: blocks.length,
      kind,
      oldStartLine,
      oldEndLine,
      newStartLine,
      newEndLine,
      oldAnchorLine:
        oldStartLine >= 0 ? oldStartLine : clampLine(oldCursor, oldLines.length),
      newAnchorLine:
        newStartLine >= 0 ? newStartLine : clampLine(newCursor, newLines.length),
    });

    pendingRemoved = [];
    pendingAdded = [];
  };

  for (const change of changes) {
    const count = change.count ?? change.value.length;
    if (change.removed) {
      for (let i = 0; i < count; i++) pendingRemoved.push(oldCursor + i);
      oldCursor += count;
    } else if (change.added) {
      for (let i = 0; i < count; i++) pendingAdded.push(newCursor + i);
      newCursor += count;
    } else {
      flush();
      oldCursor += count;
      newCursor += count;
    }
  }
  flush();

  return { oldLines, newLines, oldMarks, newMarks, blocks };
}

export interface ComposeOptions {
  /** Blocks taken entirely from the new text (old block lines dropped, new lines inserted). */
  fullyApplyBlocks: Set<number>;
  /**
   * For blocks NOT in `fullyApplyBlocks`, new-side line indices to splice into
   * the old block (line-level partial apply). Unlisted new lines and untouched
   * old lines remain as they are in the old text.
   */
  keptNewLines?: Set<number>;
}

/**
 * Build a text from the old version with only the selected changes applied.
 * Used both for partial staging (old = index, target = new index content) and
 * for partial rollback (old = index, target = new working-tree content).
 */
export function composeText(
  oldText: string | null,
  newText: string,
  diff: SideBySideDiff,
  options: ComposeOptions,
): string {
  const oldLines = oldText === null ? [] : oldText.split('\n');
  const newLines = newText.split('\n');
  const out: string[] = [];
  let oldCursor = 0;

  for (const block of diff.blocks) {
    if (block.oldStartLine >= 0) {
      while (oldCursor < block.oldStartLine) {
        out.push(oldLines[oldCursor]);
        oldCursor++;
      }
    }

    const oldBlock =
      block.oldStartLine >= 0 ? oldLines.slice(block.oldStartLine, block.oldEndLine + 1) : [];
    if (block.oldStartLine >= 0) oldCursor = block.oldEndLine + 1;

    const newBlock =
      block.newStartLine >= 0 ? newLines.slice(block.newStartLine, block.newEndLine + 1) : [];

    if (options.fullyApplyBlocks.has(block.index)) {
      out.push(...newBlock);
      continue;
    }

    const kept = options.keptNewLines;
    const hasKeptLines =
      kept !== undefined &&
      block.newStartLine >= 0 &&
      newBlock.some((_, i) => kept.has(block.newStartLine + i));
    if (!hasKeptLines) {
      out.push(...oldBlock);
      continue;
    }

    const merged = oldBlock.slice();
    for (let i = 0; i < newBlock.length; i++) {
      const newLineIndex = block.newStartLine + i;
      if (!kept.has(newLineIndex)) continue;
      if (i < merged.length) merged[i] = newBlock[i];
      else merged.push(newBlock[i]);
    }
    out.push(...merged);
  }

  while (oldCursor < oldLines.length) {
    out.push(oldLines[oldCursor]);
    oldCursor++;
  }

  return out.join('\n');
}

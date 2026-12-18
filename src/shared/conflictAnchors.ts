import type { ConflictHunk } from './types';

/** 0-based line anchors per side, one per conflict hunk; -1 when unmappable. */
export interface SideAnchors {
  local: number[];
  base: number[];
  remote: number[];
}

/** First contiguous occurrence of `needle` in `haystack` starting at or after `from`, or -1. */
function findBlock(haystack: string[], needle: string[], from: number): number {
  if (needle.length === 0) return -1;
  const last = haystack.length - needle.length;
  outer: for (let i = Math.max(0, from); i <= last; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * Locate each hunk's block text inside one side's file. The cursor advances
 * past each match so repeated identical blocks resolve to successive positions.
 */
function locateSide(content: string | null, blocks: string[]): number[] {
  if (content === null) return blocks.map(() => -1);
  const lines = content.split('\n');
  const anchors: number[] = [];
  let cursor = 0;

  for (const block of blocks) {
    if (block.length === 0) {
      anchors.push(Math.min(cursor, Math.max(0, lines.length - 1)));
      continue;
    }
    const needle = block.split('\n');
    let found = findBlock(lines, needle, cursor);
    if (found < 0) found = findBlock(lines, needle, 0);
    anchors.push(found);
    if (found >= 0) cursor = Math.max(cursor, found + needle.length);
  }

  return anchors;
}

/**
 * Map every conflict hunk (whose coordinates live in the Result / working-tree
 * text) to a 0-based line in each of Local, Base and Remote.
 *
 * Git built the conflict blocks from the actual side blobs, so each hunk's
 * local/remote/base text appears verbatim in the matching side file. When the
 * conflict has no diff3 base section (default merge style), Base falls back to
 * Local's anchor clamped into Base's line range.
 */
export function computeConflictAnchors(
  hunks: ConflictHunk[],
  sides: { base: string | null; local: string | null; remote: string | null },
): SideAnchors {
  const local = locateSide(
    sides.local,
    hunks.map((hunk) => hunk.localText),
  );
  const remote = locateSide(
    sides.remote,
    hunks.map((hunk) => hunk.remoteText),
  );

  let base: number[];
  if (sides.base === null) {
    base = hunks.map(() => -1);
  } else if (hunks.length > 0 && hunks.every((hunk) => hunk.baseText !== null)) {
    base = locateSide(
      sides.base,
      hunks.map((hunk) => hunk.baseText ?? ''),
    );
  } else {
    const baseLineCount = Math.max(1, sides.base.split('\n').length);
    base = local.map((line) => (line < 0 ? -1 : Math.min(line, baseLineCount - 1)));
  }

  return { local, base, remote };
}

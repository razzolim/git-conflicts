import type { ConflictHunk, HunkChoice } from './types';

const START_RE = /^<{7}(?: (.*))?$/;
const BASE_RE = /^\|{7}(?: (.*))?$/;
const SEP_RE = /^={7}\s*$/;
const END_RE = /^>{7}(?: (.*))?$/;

/**
 * Parse git conflict blocks out of a file's text.
 *
 * Supports both the default merge style:
 *   <<<<<<< HEAD ... ======= ... >>>>>>> branch
 * and diff3 style (merge.conflictStyle=diff3):
 *   <<<<<<< HEAD ... ||||||| base ... ======= ... >>>>>>> branch
 *
 * Unbalanced / malformed blocks are ignored rather than throwing.
 */
export function parseConflictHunks(text: string): ConflictHunk[] {
  const lines = text.split('\n');
  const hunks: ConflictHunk[] = [];
  let i = 0;

  while (i < lines.length) {
    const startMatch = START_RE.exec(lines[i]);
    if (!startMatch) {
      i++;
      continue;
    }

    const startLine = i;
    const localLabel = (startMatch[1] ?? '').trim();
    const localLines: string[] = [];
    let baseLines: string[] | null = null;
    let separatorLine = -1;
    let restartAt = -1;
    let j = i + 1;

    // A new `<<<<<<<` before this block closes means the current block is
    // malformed: abandon it and re-parse from the nested start marker.
    for (; j < lines.length; j++) {
      if (START_RE.test(lines[j])) {
        restartAt = j;
        break;
      }
      if (BASE_RE.test(lines[j])) {
        baseLines = [];
        j++;
        break;
      }
      if (SEP_RE.test(lines[j])) {
        separatorLine = j;
        j++;
        break;
      }
      localLines.push(lines[j]);
    }

    if (restartAt >= 0) {
      i = restartAt;
      continue;
    }

    if (baseLines !== null && separatorLine < 0) {
      for (; j < lines.length; j++) {
        if (START_RE.test(lines[j])) {
          restartAt = j;
          break;
        }
        if (SEP_RE.test(lines[j])) {
          separatorLine = j;
          j++;
          break;
        }
        baseLines.push(lines[j]);
      }
    }

    if (restartAt >= 0) {
      i = restartAt;
      continue;
    }

    if (separatorLine < 0) {
      i++;
      continue;
    }

    const remoteLines: string[] = [];
    let endLine = -1;
    let remoteLabel = '';
    for (; j < lines.length; j++) {
      if (START_RE.test(lines[j])) {
        restartAt = j;
        break;
      }
      const endMatch = END_RE.exec(lines[j]);
      if (endMatch) {
        endLine = j;
        remoteLabel = (endMatch[1] ?? '').trim();
        break;
      }
      remoteLines.push(lines[j]);
    }

    if (restartAt >= 0) {
      i = restartAt;
      continue;
    }

    if (endLine < 0) {
      i++;
      continue;
    }

    hunks.push({
      index: hunks.length,
      startLine,
      separatorLine,
      endLine,
      localLabel,
      remoteLabel,
      localText: localLines.join('\n'),
      remoteText: remoteLines.join('\n'),
      baseText: baseLines ? baseLines.join('\n') : null,
    });
    i = endLine + 1;
  }

  return hunks;
}

/** Text that replaces a whole hunk (markers included) for the given choice. */
export function hunkReplacement(hunk: ConflictHunk, choice: HunkChoice): string {
  switch (choice) {
    case 'local':
      return hunk.localText;
    case 'remote':
      return hunk.remoteText;
    case 'both':
      return [hunk.localText, hunk.remoteText].filter((part) => part.length > 0).join('\n');
    case 'base':
      return hunk.baseText ?? '';
  }
}

/** Convenience helper: replace one hunk's lines in a text (used by tests and logic checks). */
export function replaceHunk(text: string, hunk: ConflictHunk, choice: HunkChoice): string {
  const lines = text.split('\n');
  const before = lines.slice(0, hunk.startLine);
  const after = lines.slice(hunk.endLine + 1);
  const replacement = hunkReplacement(hunk, choice);
  const replacementLines = replacement.length > 0 ? replacement.split('\n') : [];
  return [...before, ...replacementLines, ...after].join('\n');
}

/**
 * True when the text still contains git conflict marker lines.
 * Mirrors what `git diff --check` / git's own resolver looks for.
 */
export function hasConflictMarkers(text: string): boolean {
  return text.split('\n').some((line) => START_RE.test(line) || /^>{7}(?: .*)?$/.test(line));
}

export function countConflictHunks(text: string): number {
  return parseConflictHunks(text).length;
}

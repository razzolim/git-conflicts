import type { ConflictHunk } from './types';

/** Per-side decision for a conflict block. `null` means the side is still undecided. */
export type SideDecision = 'accept' | 'ignore' | null;

export interface SideDecisions {
  local: SideDecision;
  remote: SideDecision;
  /** Which side was accepted first (drives click-order append when both are accepted). */
  firstAccepted?: 'local' | 'remote' | null;
}

/**
 * Stable per-block key derived from its two sections. Editing a block's text
 * changes its signature, so stale decisions no longer match that block.
 */
export function conflictSignature(hunk: Pick<ConflictHunk, 'localText' | 'remoteText'>): string {
  return JSON.stringify([hunk.localText, hunk.remoteText]);
}

/**
 * Key for one specific block among `hunks`: its text signature plus its
 * occurrence number, so identical blocks in the same file stay distinct.
 */
export function conflictBlockKey(hunks: ConflictHunk[], index: number): string {
  const signature = conflictSignature(hunks[index]);
  let occurrence = 0;
  for (let i = 0; i < index; i++) {
    if (conflictSignature(hunks[i]) === signature) occurrence++;
  }
  return `${signature}#${occurrence}`;
}

/**
 * Replacement text for a block once both sides are decided (non-null):
 * - accept + ignore → the accepted side's text
 * - accept + accept → both sides, in the order they were accepted
 * - ignore + ignore → the Base (common ancestor) text when available, else empty
 */
export function resolveBlockText(
  hunk: ConflictHunk,
  local: Exclude<SideDecision, null>,
  remote: Exclude<SideDecision, null>,
  firstAccepted?: 'local' | 'remote' | null,
): string {
  const keepLocal = local === 'accept';
  const keepRemote = remote === 'accept';
  if (keepLocal && keepRemote) {
    const ordered =
      firstAccepted === 'remote'
        ? [hunk.remoteText, hunk.localText]
        : [hunk.localText, hunk.remoteText];
    return ordered.filter((part) => part.length > 0).join('\n');
  }
  if (keepLocal) return hunk.localText;
  if (keepRemote) return hunk.remoteText;
  return hunk.baseText ?? '';
}

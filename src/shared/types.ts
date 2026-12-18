/**
 * Types shared between the Electron main process, the preload bridge and the renderer.
 * Keep this file free of runtime dependencies.
 */

export type Side = 'base' | 'local' | 'remote';
export type HunkChoice = 'local' | 'remote' | 'both' | 'base';

export interface StagePresence {
  base: boolean;
  local: boolean;
  remote: boolean;
}

export type ConflictKind =
  | 'both-modified'
  | 'both-added'
  | 'deleted-by-them'
  | 'deleted-by-us'
  | 'both-deleted'
  | 'unknown';

export interface ConflictFileInfo {
  /** Repo-relative path in repo mode; absolute merged path in mergetool mode. */
  path: string;
  absPath: string;
  presence: StagePresence;
  kind: ConflictKind;
  /** True when at least one side is binary / not valid UTF-8. */
  binary: boolean;
}

export interface ConflictFileData extends ConflictFileInfo {
  /** File contents with normalized LF line endings, or null when the side does not exist. */
  base: string | null;
  local: string | null;
  remote: string | null;
  /** Initial Result content: the current working-tree file (i.e. git's conflict-marker output). */
  result: string;
  eol: '\n' | '\r\n';
}

/** A conflict block in the working-tree / result text, delimited by git's markers. */
export interface ConflictHunk {
  index: number;
  /** 0-based line numbers within the parsed text. */
  startLine: number;
  separatorLine: number;
  endLine: number;
  localLabel: string;
  remoteLabel: string;
  localText: string;
  remoteText: string;
  baseText: string | null;
}

export interface AppInfo {
  repoRoot: string;
  repoName: string;
  mergetoolMode: boolean;
  conflictCount: number;
  /** Which view the window should show ('changes' is launched via `git changes`). */
  view: 'conflicts' | 'changes';
}

export interface AcceptResult {
  ok: boolean;
  staged: boolean;
  error?: string;
}

export type ChangeStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'type-changed'
  | 'untracked'
  | 'unmerged';

export interface ChangeFileInfo {
  path: string;
  /** Original path for renames / copies. */
  oldPath?: string;
  status: ChangeStatus;
}

export interface ChangeSet {
  staged: ChangeFileInfo[];
  unstaged: ChangeFileInfo[];
}

export interface ChangeFileData {
  path: string;
  oldPath?: string;
  status: ChangeStatus;
  staged: boolean;
  /** Old side content (normalized LF), or null when the file does not exist there. */
  oldText: string | null;
  /** New side content (normalized LF), or null when the file does not exist there. */
  newText: string | null;
  binary: boolean;
  eol: '\n' | '\r\n';
}

export interface ConflictApi {
  info(): Promise<AppInfo>;
  list(): Promise<ConflictFileInfo[]>;
  load(path: string): Promise<ConflictFileData>;
  accept(
    path: string,
    content: string,
    options: { delete?: boolean; stage: boolean },
  ): Promise<AcceptResult>;
  /** Whole-file raw accept (used for binary files and delete-this-side choices). */
  acceptSide(path: string, side: Side | 'none', options: { stage: boolean }): Promise<AcceptResult>;
  /** Changed files (staged and unstaged) for the Changes diff view. */
  listChanges(): Promise<ChangeSet>;
  /** Old/new contents for one changed file. */
  loadChange(
    path: string,
    options: { staged: boolean; oldPath?: string; status?: ChangeStatus },
  ): Promise<ChangeFileData>;
  /** Write edits from the editable "Currently" pane to the working tree. */
  writeChange(path: string, content: string): Promise<void>;
  /** Stage the whole file (Accept all). */
  stageChange(path: string): Promise<void>;
  /** Stage just the given content of a partially accepted file. */
  stagePartialChange(path: string, content: string): Promise<void>;
  /** Roll back a file: unstage (staged) or restore/delete from the working tree (unstaged). */
  rollbackChange(path: string, options: { staged: boolean; oldPath?: string }): Promise<void>;
  quit(code?: number): Promise<void>;
}

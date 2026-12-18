import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  AcceptResult,
  ChangeFileData,
  ChangeFileInfo,
  ChangeSet,
  ChangeStatus,
  ConflictFileData,
  ConflictFileInfo,
  ConflictKind,
  StagePresence,
} from '../shared/types';

export class GitError extends Error {}

export interface UnmergedEntry {
  path: string;
  stages: Partial<Record<1 | 2 | 3, { mode: string; sha: string }>>;
}

/** Run git with an argument array (never a shell) and return raw stdout bytes. */
function gitExec(cwd: string, args: string[]): Buffer {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'buffer',
      maxBuffer: 128 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: Buffer };
    const stderr = e.stderr ? e.stderr.toString('utf8').trim() : '';
    throw new GitError(stderr || e.message);
  }
}

/** Run git with an argument array and optional stdin input; return raw stdout bytes. */
function gitExecWithInput(cwd: string, args: string[], input: Buffer | string): Buffer {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'buffer',
      maxBuffer: 128 * 1024 * 1024,
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: Buffer };
    const stderr = e.stderr ? e.stderr.toString('utf8').trim() : '';
    throw new GitError(stderr || e.message);
  }
}

function gitText(cwd: string, args: string[]): string {
  return gitExec(cwd, args).toString('utf8');
}

export function getRepoRoot(cwd: string): string {
  return gitText(cwd, ['rev-parse', '--show-toplevel']).trim();
}

export function getRepoName(repoRoot: string): string {
  try {
    const commonDir = gitText(repoRoot, ['rev-parse', '--git-common-dir']).trim();
    const abs = path.resolve(repoRoot, commonDir);
    if (path.basename(abs) === '.git') return path.basename(path.dirname(abs));
  } catch {
    // fall through
  }
  return path.basename(repoRoot);
}

/**
 * List every path with unmerged index stages, grouped by path.
 * `git ls-files --unmerged -z` emits NUL-terminated entries:
 *   <mode> SP <object> SP <stage> TAB <path> NUL
 */
export function listUnmerged(repoRoot: string): UnmergedEntry[] {
  const out = gitText(repoRoot, ['ls-files', '--unmerged', '-z']);
  const byPath = new Map<string, UnmergedEntry>();
  for (const record of out.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const meta = record.slice(0, tab).split(' ');
    const filePath = record.slice(tab + 1);
    const stage = Number(meta[2]);
    if (stage !== 1 && stage !== 2 && stage !== 3) continue;
    let entry = byPath.get(filePath);
    if (!entry) {
      entry = { path: filePath, stages: {} };
      byPath.set(filePath, entry);
    }
    entry.stages[stage] = { mode: meta[0], sha: meta[1] };
  }
  return [...byPath.values()];
}

function detectKind(presence: StagePresence): ConflictKind {
  const { base, local, remote } = presence;
  if (base && local && remote) return 'both-modified';
  if (!base && local && remote) return 'both-added';
  if (base && local && !remote) return 'deleted-by-them';
  if (base && !local && remote) return 'deleted-by-us';
  if (base && !local && !remote) return 'both-deleted';
  return 'unknown';
}

function presenceOf(entry: UnmergedEntry): StagePresence {
  return {
    base: Boolean(entry.stages[1]),
    local: Boolean(entry.stages[2]),
    remote: Boolean(entry.stages[3]),
  };
}

function isGitlink(entry: UnmergedEntry): boolean {
  return Object.values(entry.stages).some((s) => s?.mode === '160000');
}

interface Decoded {
  text: string | null;
  binary: boolean;
}

/** Decode a buffer as UTF-8. NUL bytes or invalid UTF-8 are treated as binary. */
export function decodeText(buf: Buffer): Decoded {
  if (buf.includes(0)) return { text: null, binary: true };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), binary: false };
  } catch {
    return { text: null, binary: true };
  }
}

export function normalizeEol(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

export function detectEol(text: string): '\n' | '\r\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function toEol(text: string, eol: '\n' | '\r\n'): string {
  const lf = normalizeEol(text);
  return eol === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf;
}

function assertInside(repoRoot: string, absPath: string): void {
  const rel = path.relative(repoRoot, absPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new GitError('Refusing to write outside the repository.');
  }
}

function readBufferSafe(absPath: string): Buffer | null {
  try {
    return fs.readFileSync(absPath);
  } catch {
    return null;
  }
}

function buildInfo(repoRoot: string, entry: UnmergedEntry): { info: ConflictFileInfo; eol: '\n' | '\r\n' } {
  const presence = presenceOf(entry);
  const absPath = path.join(repoRoot, entry.path);
  let binary = isGitlink(entry);
  let eol: '\n' | '\r\n' = '\n';

  for (const stage of [1, 2, 3] as const) {
    const st = entry.stages[stage];
    if (!st) continue;
    const decoded = decodeText(gitExec(repoRoot, ['cat-file', 'blob', st.sha]));
    if (decoded.binary) binary = true;
  }

  const worktreeBuf = readBufferSafe(absPath);
  if (worktreeBuf) {
    const decoded = decodeText(worktreeBuf);
    if (decoded.binary) binary = true;
    else if (decoded.text !== null) eol = detectEol(decoded.text);
  }

  return {
    info: {
      path: entry.path,
      absPath,
      presence,
      kind: detectKind(presence),
      binary,
    },
    eol,
  };
}

export interface RepoConflictList {
  repoRoot: string;
  repoName: string;
  files: ConflictFileInfo[];
}

/** Discover the repository and its unmerged files from a working directory. */
export function listConflicts(cwd: string): RepoConflictList {
  const repoRoot = getRepoRoot(cwd);
  const files = listUnmerged(repoRoot).map((entry) => buildInfo(repoRoot, entry).info);
  return { repoRoot, repoName: getRepoName(repoRoot), files };
}

/** Load the three stages plus the current working-tree content for one conflicted file. */
export function loadConflict(repoRoot: string, relPath: string): ConflictFileData {
  const entry = listUnmerged(repoRoot).find((e) => e.path === relPath);
  if (!entry) {
    throw new GitError(`No unmerged index entry for ${relPath}`);
  }
  const { info, eol } = buildInfo(repoRoot, entry);

  if (info.binary) {
    // Binary files are handled via acceptSide; text contents are not meaningful.
    return {
      ...info,
      base: entry.stages[1] ? '' : null,
      local: entry.stages[2] ? '' : null,
      remote: entry.stages[3] ? '' : null,
      result: '',
      eol,
    };
  }

  const readStage = (stage: 1 | 2 | 3): string | null => {
    const st = entry.stages[stage];
    if (!st) return null;
    const decoded = decodeText(gitExec(repoRoot, ['cat-file', 'blob', st.sha]));
    return decoded.text === null ? null : normalizeEol(decoded.text);
  };

  const worktreeBuf = readBufferSafe(info.absPath);
  const worktreeText = worktreeBuf ? decodeText(worktreeBuf).text : null;

  return {
    ...info,
    base: readStage(1),
    local: readStage(2),
    remote: readStage(3),
    result: worktreeText === null ? '' : normalizeEol(worktreeText),
    eol,
  };
}

export interface AcceptOptions {
  delete?: boolean;
  stage: boolean;
}

/**
 * Write the Result pane text verbatim to the working tree (preserving the
 * file's line-ending convention and mode), then optionally stage the path.
 */
export function acceptContent(
  repoRoot: string,
  relPath: string,
  content: string,
  options: AcceptOptions,
): AcceptResult {
  const absPath = path.join(repoRoot, relPath);
  assertInside(repoRoot, absPath);

  if (options.delete) {
    fs.rmSync(absPath, { force: true });
  } else {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    let eol: '\n' | '\r\n' = '\n';
    let mode: number | undefined;
    try {
      const stat = fs.statSync(absPath);
      mode = stat.mode & 0o777;
      const decoded = decodeText(fs.readFileSync(absPath));
      if (decoded.text !== null) eol = detectEol(decoded.text);
    } catch {
      // new file
    }
    fs.writeFileSync(absPath, toEol(content, eol), 'utf8');
    if (mode !== undefined) fs.chmodSync(absPath, mode);
  }

  let staged = false;
  if (options.stage) {
    gitExec(repoRoot, ['add', '-A', '--', relPath]);
    staged = true;
  }
  return { ok: true, staged };
}

/**
 * Take one whole side (used for binary files, or when taking a deleted side).
 * Copies the raw blob bytes so binary content is preserved exactly.
 */
export function acceptSide(
  repoRoot: string,
  relPath: string,
  side: 'base' | 'local' | 'remote' | 'none',
  options: { stage: boolean },
): AcceptResult {
  if (side === 'none') {
    return acceptContent(repoRoot, relPath, '', { delete: true, stage: options.stage });
  }

  const entry = listUnmerged(repoRoot).find((e) => e.path === relPath);
  const stageNumber = side === 'base' ? 1 : side === 'local' ? 2 : 3;
  const stageInfo = entry?.stages[stageNumber];

  if (!entry || !stageInfo) {
    // The chosen side does not exist: taking it means deleting the file.
    return acceptContent(repoRoot, relPath, '', { delete: true, stage: options.stage });
  }
  if (stageInfo.mode === '160000') {
    throw new GitError('Submodule (gitlink) conflicts must be resolved with the git CLI.');
  }

  const absPath = path.join(repoRoot, relPath);
  assertInside(repoRoot, absPath);
  const blob = gitExec(repoRoot, ['cat-file', 'blob', stageInfo.sha]);

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  let mode: number | undefined;
  try {
    mode = fs.statSync(absPath).mode & 0o777;
  } catch {
    // new file
  }
  fs.writeFileSync(absPath, blob);
  if (mode !== undefined) fs.chmodSync(absPath, mode);

  if (options.stage) {
    gitExec(repoRoot, ['add', '-A', '--', relPath]);
  }
  return { ok: true, staged: options.stage };
}

/** Read the raw bytes of each stage without decoding (mergetool / binary use). */
export function readStageBuffer(repoRoot: string, entry: UnmergedEntry, stage: 1 | 2 | 3): Buffer | null {
  const st = entry.stages[stage];
  if (!st) return null;
  return gitExec(repoRoot, ['cat-file', 'blob', st.sha]);
}

/* ---------- Changes view (staged / unstaged diff) ---------- */

const STATUS_BY_CODE: Record<string, ChangeStatus> = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'type-changed',
};

/**
 * Parse `git status --porcelain=v1 -z` output into staged and unstaged entries.
 * In the -z format rename/copy records are `XY SP to\0from\0`, and paths are not quoted.
 */
export function parseStatusPorcelain(output: string): ChangeSet {
  const records = output.split('\0');
  const staged: ChangeFileInfo[] = [];
  const unstaged: ChangeFileInfo[] = [];

  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record || record.length < 4) continue;

    const x = record[0];
    const y = record[1];
    const filePath = record.slice(3);
    let oldPath: string | undefined;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const next = records[++i];
      if (next) oldPath = next;
    }

    if (x === '?' && y === '?') {
      unstaged.push({ path: filePath, status: 'untracked' });
      continue;
    }
    if (x === '!' && y === '!') continue;

    const unmerged =
      x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
    if (unmerged) {
      unstaged.push({ path: filePath, status: 'unmerged' });
      continue;
    }

    const stagedStatus = STATUS_BY_CODE[x];
    if (x !== ' ' && stagedStatus) {
      staged.push({
        path: filePath,
        status: stagedStatus,
        ...(x === 'R' || x === 'C' ? { oldPath } : {}),
      });
    }
    const unstagedStatus = STATUS_BY_CODE[y];
    if (y !== ' ' && unstagedStatus) {
      unstaged.push({
        path: filePath,
        status: unstagedStatus,
        ...(y === 'R' || y === 'C' ? { oldPath } : {}),
      });
    }
  }

  const byPath = (a: ChangeFileInfo, b: ChangeFileInfo) => a.path.localeCompare(b.path);
  return { staged: staged.sort(byPath), unstaged: unstaged.sort(byPath) };
}

/** List staged and unstaged changes of the working tree. */
export function listChanges(repoRoot: string): ChangeSet {
  return parseStatusPorcelain(gitText(repoRoot, ['status', '--porcelain=v1', '-z']));
}

function catBlobSafe(repoRoot: string, spec: string): Buffer | null {
  try {
    return gitExec(repoRoot, ['cat-file', 'blob', spec]);
  } catch {
    return null;
  }
}

export interface LoadChangeOptions {
  staged: boolean;
  oldPath?: string;
  status?: ChangeStatus;
}

/**
 * Load the old and new text of one changed file for the diff viewer.
 * - Staged:   old = HEAD, new = index (stage 0)
 * - Unstaged: old = index, new = working tree
 */
export function loadChange(
  repoRoot: string,
  relPath: string,
  options: LoadChangeOptions,
): ChangeFileData {
  const { staged, oldPath, status } = options;
  const comparePath = oldPath ?? relPath;

  let oldBuf: Buffer | null;
  let newBuf: Buffer | null;

  if (staged) {
    oldBuf = catBlobSafe(repoRoot, `HEAD:${comparePath}`);
    newBuf = catBlobSafe(repoRoot, `:${relPath}`);
  } else {
    oldBuf = catBlobSafe(repoRoot, `:${comparePath}`);
    if (oldBuf === null && status === 'unmerged') {
      oldBuf = catBlobSafe(repoRoot, `HEAD:${comparePath}`);
    }
    const absPath = path.join(repoRoot, relPath);
    assertInside(repoRoot, absPath);
    newBuf = readBufferSafe(absPath);
  }

  let binary = false;
  const decode = (buf: Buffer | null): string | null => {
    if (buf === null) return null;
    const decoded = decodeText(buf);
    if (decoded.binary) {
      binary = true;
      return null;
    }
    return normalizeEol(decoded.text ?? '');
  };

  const oldText = decode(oldBuf);
  const newText = decode(newBuf);
  if (binary) {
    return {
      path: relPath,
      ...(oldPath ? { oldPath } : {}),
      status: status ?? (staged ? 'modified' : 'modified'),
      staged,
      oldText: null,
      newText: null,
      binary: true,
      eol: '\n',
    };
  }

  if (binary) {
    return {
      path: relPath,
      ...(oldPath ? { oldPath } : {}),
      status: status ?? 'modified',
      staged,
      oldText: null,
      newText: null,
      binary: true,
      eol: '\n',
    };
  }

  return {
    path: relPath,
    ...(oldPath ? { oldPath } : {}),
    status: status ?? 'modified',
    staged,
    oldText,
    newText,
    binary: false,
    eol: detectEol(newText ?? oldText ?? ''),
  };
}

/* ---------- Changes view mutations (edit / stage / rollback) ---------- */

/** Write the working-tree file for the "Currently" pane, preserving its eol and mode. */
export function writeChange(repoRoot: string, relPath: string, content: string): void {
  acceptContent(repoRoot, relPath, content, { stage: false });
}

/** Stage the whole working-tree file (whole-file Accept). */
export function stageChange(repoRoot: string, relPath: string): void {
  const absPath = path.join(repoRoot, relPath);
  assertInside(repoRoot, absPath);
  gitExec(repoRoot, ['add', '-A', '--', relPath]);
}

function indexEntryFor(repoRoot: string, relPath: string): { mode: string; sha: string } | null {
  const out = gitText(repoRoot, ['ls-files', '--stage', '-z', '--', relPath]);
  for (const record of out.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    if (record.slice(tab + 1) !== relPath) continue;
    const [mode, sha, stage] = record.slice(0, tab).split(' ');
    if (stage === '0' && mode && sha) return { mode, sha };
  }
  return null;
}

/**
 * Stage only part of a file by writing the given content (normalized LF text)
 * as the file's index blob, leaving the working tree untouched.
 */
export function stagePartialChange(repoRoot: string, relPath: string, contentLf: string): void {
  const absPath = path.join(repoRoot, relPath);
  assertInside(repoRoot, absPath);
  const entry = indexEntryFor(repoRoot, relPath);

  // Match the line-ending convention of the existing index blob (or worktree file).
  let eol: '\n' | '\r\n' = '\n';
  const referenceBuf = entry
    ? catBlobSafe(repoRoot, `:${relPath}`)
    : readBufferSafe(absPath);
  if (referenceBuf) {
    const decoded = decodeText(referenceBuf);
    if (decoded.text !== null) eol = detectEol(decoded.text);
  }

  const raw = Buffer.from(toEol(contentLf, eol), 'utf8');
  const sha = gitExecWithInput(repoRoot, ['hash-object', '-w', '--stdin'], raw)
    .toString('utf8')
    .trim();

  let mode = entry?.mode;
  if (!mode) {
    let executable = false;
    try {
      executable = (fs.statSync(absPath).mode & 0o111) !== 0;
    } catch {
      executable = false;
    }
    mode = executable ? '100755' : '100644';
  }

  gitExec(repoRoot, ['update-index', '--add', '--cacheinfo', `${mode},${sha},${relPath}`]);
}

export interface RollbackChangeOptions {
  staged: boolean;
  oldPath?: string;
}

/**
 * Roll back one changed file.
 * - staged:   unstage it (index returns to HEAD); an oldPath is restored too for renames.
 * - unstaged: restore the working-tree file from the index; untracked files are deleted.
 */
export function rollbackChange(
  repoRoot: string,
  relPath: string,
  options: RollbackChangeOptions,
): void {
  const absPath = path.join(repoRoot, relPath);
  assertInside(repoRoot, absPath);

  if (options.staged) {
    const paths = options.oldPath ? [relPath, options.oldPath] : [relPath];
    gitExec(repoRoot, ['restore', '--staged', '--', ...paths]);
    return;
  }

  let tracked = true;
  try {
    gitExec(repoRoot, ['ls-files', '--error-unmatch', '--', relPath]);
  } catch {
    tracked = false;
  }
  if (!tracked) {
    fs.rmSync(absPath, { force: true });
    return;
  }
  gitExec(repoRoot, ['restore', '--worktree', '--', relPath]);
}

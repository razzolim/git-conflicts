import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  acceptContent,
  acceptSide,
  getRepoRoot,
  listChanges,
  listConflicts,
  listUnmerged,
  loadChange,
  loadConflict,
  normalizeEol,
  rollbackChange,
  stageChange,
  stagePartialChange,
  writeChange,
} from '../src/main/git';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function initRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-conflict-test-'));
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}

function write(dir: string, rel: string, content: string): void {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function commitAll(dir: string, message: string): void {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-m', message]);
}

function mergeExpectingConflict(dir: string, branch: string): void {
  try {
    git(dir, ['merge', '--no-edit', branch]);
  } catch {
    return; // expected conflict
  }
  throw new Error('merge was expected to conflict');
}

interface Fixture {
  dir: string;
  cleanup: () => void;
}

/** main and feature both modify a.txt; both add new.txt; feature deletes gone.txt. */
function makeRepo(): Fixture {
  const dir = initRepo();
  write(dir, 'a.txt', 'line1\nline2\nline3\n');
  write(dir, 'gone.txt', 'to be deleted\n');
  commitAll(dir, 'base');

  git(dir, ['checkout', '-b', 'feature']);
  write(dir, 'a.txt', 'line1\nREMOTE\nline3\n');
  write(dir, 'new.txt', 'feature version\n');
  fs.rmSync(path.join(dir, 'gone.txt'));
  commitAll(dir, 'feature changes');

  git(dir, ['checkout', 'main']);
  write(dir, 'a.txt', 'line1\nLOCAL\nline3\n');
  write(dir, 'new.txt', 'main version\n');
  write(dir, 'gone.txt', 'modified on main\n');
  commitAll(dir, 'main changes');

  mergeExpectingConflict(dir, 'feature');
  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('getRepoRoot resolves a subdirectory to the working tree root', () => {
  const { dir, cleanup } = makeRepo();
  try {
    const sub = path.join(dir, 'a-dir', 'nested');
    fs.mkdirSync(sub, { recursive: true });
    assert.equal(fs.realpathSync(getRepoRoot(sub)), fs.realpathSync(dir));
  } finally {
    cleanup();
  }
});

test('listConflicts finds modified, both-added and delete/modify conflicts', () => {
  const { dir, cleanup } = makeRepo();
  try {
    const { repoRoot, repoName, files } = listConflicts(dir);
    assert.equal(fs.realpathSync(repoRoot), fs.realpathSync(dir));
    assert.equal(repoName, path.basename(dir));
    const byPath = new Map(files.map((f) => [f.path, f]));

    assert.equal(byPath.get('a.txt')?.kind, 'both-modified');
    assert.equal(byPath.get('new.txt')?.kind, 'both-added');
    assert.equal(byPath.get('gone.txt')?.kind, 'deleted-by-them');

    assert.deepEqual(byPath.get('a.txt')?.presence, { base: true, local: true, remote: true });
    assert.deepEqual(byPath.get('new.txt')?.presence, { base: false, local: true, remote: true });
    assert.deepEqual(byPath.get('gone.txt')?.presence, { base: true, local: true, remote: false });

    for (const f of files) {
      assert.equal(f.binary, false);
      assert.equal(f.absPath, path.join(repoRoot, f.path));
    }
  } finally {
    cleanup();
  }
});

test('loadConflict returns base, local, remote and the working-tree result', () => {
  const { dir, cleanup } = makeRepo();
  try {
    const data = loadConflict(dir, 'a.txt');
    assert.equal(data.base, 'line1\nline2\nline3\n');
    assert.equal(data.local, 'line1\nLOCAL\nline3\n');
    assert.equal(data.remote, 'line1\nREMOTE\nline3\n');
    assert.equal(
      data.result,
      'line1\n<<<<<<< HEAD\nLOCAL\n=======\nREMOTE\n>>>>>>> feature\nline3\n',
    );
    assert.equal(data.eol, '\n');

    const added = loadConflict(dir, 'new.txt');
    assert.equal(added.base, null);
    assert.equal(added.local, 'main version\n');
    assert.equal(added.remote, 'feature version\n');

    const gone = loadConflict(dir, 'gone.txt');
    assert.equal(gone.local, 'modified on main\n');
    assert.equal(gone.remote, null);
    assert.equal(gone.base, 'to be deleted\n');
  } finally {
    cleanup();
  }
});

test('acceptContent writes verbatim, preserves unmerged state without staging, and stages on request', () => {
  const { dir, cleanup } = makeRepo();
  try {
    const resolved = 'line1\nLOCAL and REMOTE\nline3\n';

    const first = acceptContent(dir, 'a.txt', resolved, { stage: false });
    assert.deepEqual(first, { ok: true, staged: false });
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), resolved);
    // Without `git add` the index still lists the path as unmerged.
    assert.ok(listUnmerged(dir).some((e) => e.path === 'a.txt'));

    const second = acceptContent(dir, 'a.txt', resolved, { stage: true });
    assert.deepEqual(second, { ok: true, staged: true });
    assert.ok(!listUnmerged(dir).some((e) => e.path === 'a.txt'));
    // Only a.txt was staged: the other conflicts remain unmerged in the index.
    assert.ok(listUnmerged(dir).some((e) => e.path === 'gone.txt'));
    assert.ok(listUnmerged(dir).some((e) => e.path === 'new.txt'));
  } finally {
    cleanup();
  }
});

test('acceptContent refuses to write outside the repository', () => {
  const { dir, cleanup } = makeRepo();
  try {
    assert.throws(() => acceptContent(dir, '../escape.txt', 'nope', { stage: false }), /outside the repository/);
  } finally {
    cleanup();
  }
});

test('acceptSide copies the chosen stage; a missing side deletes the file', () => {
  const { dir, cleanup } = makeRepo();
  try {
    acceptSide(dir, 'a.txt', 'local', { stage: false });
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'line1\nLOCAL\nline3\n');

    acceptSide(dir, 'a.txt', 'remote', { stage: false });
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'line1\nREMOTE\nline3\n');

    // new.txt has no base: taking base deletes the working-tree file.
    acceptSide(dir, 'new.txt', 'base', { stage: false });
    assert.equal(fs.existsSync(path.join(dir, 'new.txt')), false);

    // gone.txt has no remote: taking remote deletes the working-tree file.
    acceptSide(dir, 'gone.txt', 'remote', { stage: false });
    assert.equal(fs.existsSync(path.join(dir, 'gone.txt')), false);

    // staged accept removes the unmerged index entry.
    acceptSide(dir, 'a.txt', 'remote', { stage: true });
    assert.ok(!listUnmerged(dir).some((e) => e.path === 'a.txt'));
  } finally {
    cleanup();
  }
});

test('acceptContent preserves CRLF line endings and file mode', () => {
  const dir = initRepo();
  try {
    write(dir, 'crlf.txt', 'one\r\ntwo\r\nthree\r\n');
    commitAll(dir, 'base');
    git(dir, ['checkout', '-b', 'feature']);
    write(dir, 'crlf.txt', 'one\r\nREMOTE\r\nthree\r\n');
    commitAll(dir, 'feature');
    git(dir, ['checkout', 'main']);
    write(dir, 'crlf.txt', 'one\r\nLOCAL\r\nthree\r\n');
    commitAll(dir, 'main');
    mergeExpectingConflict(dir, 'feature');

    fs.chmodSync(path.join(dir, 'crlf.txt'), 0o755);

    const data = loadConflict(dir, 'crlf.txt');
    assert.equal(data.eol, '\r\n');
    // The editor receives LF-normalized text.
    assert.equal(data.result.includes('\r'), false);
    assert.equal(data.local, 'one\nLOCAL\nthree\n');

    acceptContent(dir, 'crlf.txt', 'one\nBOTH\nthree\n', { stage: false });
    const raw = fs.readFileSync(path.join(dir, 'crlf.txt'), 'utf8');
    assert.equal(raw, 'one\r\nBOTH\r\nthree\r\n');
    assert.equal(fs.statSync(path.join(dir, 'crlf.txt')).mode & 0o777, 0o755);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('binary files are flagged and acceptSide preserves their bytes exactly', () => {
  const dir = initRepo();
  try {
    const baseBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
    const localBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a, 0x0b]);
    const remoteBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0c, 0x0d]);

    fs.writeFileSync(path.join(dir, 'img.bin'), baseBytes);
    commitAll(dir, 'base');
    git(dir, ['checkout', '-b', 'feature']);
    fs.writeFileSync(path.join(dir, 'img.bin'), remoteBytes);
    commitAll(dir, 'feature');
    git(dir, ['checkout', 'main']);
    fs.writeFileSync(path.join(dir, 'img.bin'), localBytes);
    commitAll(dir, 'main');
    mergeExpectingConflict(dir, 'feature');

    const list = listConflicts(dir).files;
    assert.equal(list.find((f) => f.path === 'img.bin')?.binary, true);

    const data = loadConflict(dir, 'img.bin');
    assert.equal(data.binary, true);

    acceptSide(dir, 'img.bin', 'remote', { stage: true });
    assert.deepEqual(fs.readFileSync(path.join(dir, 'img.bin')), remoteBytes);
    assert.ok(!listUnmerged(dir).some((e) => e.path === 'img.bin'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeEol only affects CRLF', () => {
  assert.equal(normalizeEol('a\r\nb\r\n'), 'a\nb\n');
  assert.equal(normalizeEol('a\nb\n'), 'a\nb\n');
});

test('listChanges groups staged and unstaged changes with statuses and rename source', () => {
  const dir = initRepo();
  try {
    write(dir, 'a.txt', 'one\ntwo\n');
    write(dir, 'b.txt', 'moved content\n');
    write(dir, 'del.txt', 'to delete\n');
    commitAll(dir, 'base');

    write(dir, 'a.txt', 'one\nTWO\n'); // unstaged modification
    write(dir, 's.txt', 'brand new\n');
    git(dir, ['add', 's.txt']); // staged addition
    git(dir, ['rm', '-q', 'del.txt']); // staged deletion
    git(dir, ['mv', 'b.txt', 'moved.txt']); // staged rename
    write(dir, 'u.txt', 'untracked\n'); // untracked

    const changes = listChanges(dir);
    assert.deepEqual(changes.unstaged, [
      { path: 'a.txt', status: 'modified' },
      { path: 'u.txt', status: 'untracked' },
    ]);
    assert.deepEqual(changes.staged, [
      { path: 'del.txt', status: 'deleted' },
      { path: 'moved.txt', oldPath: 'b.txt', status: 'renamed' },
      { path: 's.txt', status: 'added' },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadChange returns old/new sides for staged, unstaged, untracked and renamed files', () => {
  const dir = initRepo();
  try {
    write(dir, 'a.txt', 'one\ntwo\n');
    write(dir, 'b.txt', 'moved content\n');
    write(dir, 'del.txt', 'to delete\n');
    commitAll(dir, 'base');

    write(dir, 'a.txt', 'one\nTWO\n');
    write(dir, 's.txt', 'brand new\n');
    git(dir, ['add', 's.txt']);
    git(dir, ['rm', '-q', 'del.txt']);
    git(dir, ['mv', 'b.txt', 'moved.txt']);
    write(dir, 'u.txt', 'untracked\n');

    const unstaged = loadChange(dir, 'a.txt', { staged: false, status: 'modified' });
    assert.equal(unstaged.oldText, 'one\ntwo\n');
    assert.equal(unstaged.newText, 'one\nTWO\n');
    assert.equal(unstaged.binary, false);

    const stagedAdd = loadChange(dir, 's.txt', { staged: true, status: 'added' });
    assert.equal(stagedAdd.oldText, null);
    assert.equal(stagedAdd.newText, 'brand new\n');

    const stagedDelete = loadChange(dir, 'del.txt', { staged: true, status: 'deleted' });
    assert.equal(stagedDelete.oldText, 'to delete\n');
    assert.equal(stagedDelete.newText, null);

    const stagedRename = loadChange(dir, 'moved.txt', {
      staged: true,
      oldPath: 'b.txt',
      status: 'renamed',
    });
    assert.equal(stagedRename.oldText, 'moved content\n');
    assert.equal(stagedRename.newText, 'moved content\n');

    const untracked = loadChange(dir, 'u.txt', { staged: false, status: 'untracked' });
    assert.equal(untracked.oldText, null);
    assert.equal(untracked.newText, 'untracked\n');

    // Binary payloads are detected instead of decoded.
    fs.writeFileSync(path.join(dir, 'img.bin'), Buffer.from([0x00, 0x01, 0x02]));
    const binary = loadChange(dir, 'img.bin', { staged: false, status: 'untracked' });
    assert.equal(binary.binary, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('changes mutations: edit, partial stage, whole-file stage and rollback', () => {
  const dir = initRepo();
  try {
    const base = '1\n2\n3\n4\n5\n';
    const edited = '1\nTWO\n3\n4\nFIVE\n';
    write(dir, 'a.txt', base);
    commitAll(dir, 'base');

    // Autosave-style edit writes the working tree.
    writeChange(dir, 'a.txt', edited);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), edited);

    // Stage only the first block (lines 2..2 changed); index gets "1\nTWO\n3\n4\n5\n".
    const partial = '1\nTWO\n3\n4\n5\n';
    stagePartialChange(dir, 'a.txt', partial);
    const stagedPart = loadChange(dir, 'a.txt', { staged: true, status: 'modified' });
    assert.equal(stagedPart.oldText, base);
    assert.equal(stagedPart.newText, partial);
    const unstagedRest = loadChange(dir, 'a.txt', { staged: false, status: 'modified' });
    assert.equal(unstagedRest.oldText, partial);
    assert.equal(unstagedRest.newText, edited);

    // Whole-file accept stages everything.
    stageChange(dir, 'a.txt');
    const stagedAll = loadChange(dir, 'a.txt', { staged: true, status: 'modified' });
    assert.equal(stagedAll.newText, edited);

    // Whole-file staged rollback unstages to HEAD.
    rollbackChange(dir, 'a.txt', { staged: true });
    const afterUnstage = loadChange(dir, 'a.txt', { staged: false, status: 'modified' });
    assert.equal(afterUnstage.oldText, base);
    assert.equal(afterUnstage.newText, edited);

    // Whole-file unstaged rollback restores the working file.
    rollbackChange(dir, 'a.txt', { staged: false });
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), base);

    // Rolling back an untracked file deletes it.
    write(dir, 'u.txt', 'hello\n');
    rollbackChange(dir, 'u.txt', { staged: false });
    assert.equal(fs.existsSync(path.join(dir, 'u.txt')), false);

    // Partial staging of an untracked (new) file creates a partial index blob.
    write(dir, 'new.txt', 'one\ntwo\n');
    stagePartialChange(dir, 'new.txt', 'one\n');
    assert.equal(fs.readFileSync(path.join(dir, 'new.txt'), 'utf8'), 'one\ntwo\n');
    const stagedNew = loadChange(dir, 'new.txt', { staged: true, status: 'added' });
    assert.equal(stagedNew.oldText, null);
    assert.equal(stagedNew.newText, 'one\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  GitError,
  acceptContent,
  acceptSide,
  decodeText,
  detectEol,
  getRepoName,
  getRepoRoot,
  listChanges,
  listConflicts,
  loadChange,
  loadConflict,
  normalizeEol,
  rollbackChange,
  stageChange,
  stagePartialChange,
  writeChange,
} from './git';
import type {
  AcceptResult,
  AppInfo,
  ChangeStatus,
  ConflictFileData,
  ConflictFileInfo,
  ConflictKind,
  Side,
  StagePresence,
} from '../shared/types';

type Session =
  | { mode: 'repo'; repoRoot: string; repoName: string }
  | { mode: 'changes'; repoRoot: string; repoName: string }
  | { mode: 'mergetool'; base: string; local: string; remote: string; merged: string };

interface CliArgs {
  cwd: string;
  changes: boolean;
  mergetool?: { base: string; local: string; remote: string; merged: string };
}

function parseArgs(argv: string[]): CliArgs {
  let cwd = process.cwd();
  let changes = false;
  let mergetool: CliArgs['mergetool'];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cwd' && argv[i + 1]) {
      cwd = path.resolve(argv[i + 1]);
      i++;
    } else if (argv[i] === '--changes') {
      changes = true;
    } else if (argv[i] === '--mergetool') {
      const [base, local, remote, merged] = argv.slice(i + 1, i + 5);
      if (base && local && remote && merged) {
        mergetool = { base, local, remote, merged };
      }
    }
  }
  return { cwd, changes, mergetool };
}

function fileExists(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function kindFromPresence(presence: StagePresence): ConflictKind {
  if (presence.base && presence.local && presence.remote) return 'both-modified';
  if (!presence.base && presence.local && presence.remote) return 'both-added';
  if (presence.base && presence.local && !presence.remote) return 'deleted-by-them';
  if (presence.base && !presence.local && presence.remote) return 'deleted-by-us';
  return 'unknown';
}

function buildSession(args: CliArgs): Session {
  if (args.mergetool) {
    return { mode: 'mergetool', ...args.mergetool };
  }
  if (args.changes) {
    const repoRoot = getRepoRoot(args.cwd);
    return { mode: 'changes', repoRoot, repoName: getRepoName(repoRoot) };
  }
  const list = listConflicts(args.cwd);
  return { mode: 'repo', repoRoot: list.repoRoot, repoName: list.repoName };
}

function appInfo(session: Session): AppInfo {
  if (session.mode === 'mergetool') {
    return {
      repoRoot: path.dirname(session.merged),
      repoName: path.basename(path.dirname(session.merged)),
      mergetoolMode: true,
      conflictCount: 1,
      view: 'conflicts',
    };
  }
  if (session.mode === 'changes') {
    return {
      repoRoot: session.repoRoot,
      repoName: session.repoName,
      mergetoolMode: false,
      conflictCount: 0,
      view: 'changes',
    };
  }
  const count = listConflicts(session.repoRoot).files.length;
  return {
    repoRoot: session.repoRoot,
    repoName: session.repoName,
    mergetoolMode: false,
    conflictCount: count,
    view: 'conflicts',
  };
}

function listFiles(session: Session): ConflictFileInfo[] {
  if (session.mode === 'repo') {
    return listConflicts(session.repoRoot).files;
  }
  if (session.mode === 'changes') return [];
  const data = loadFile(session, session.merged);
  return [
    {
      path: data.path,
      absPath: data.absPath,
      presence: data.presence,
      kind: data.kind,
      binary: data.binary,
    },
  ];
}

function loadFile(session: Session, filePath: string): ConflictFileData {
  if (session.mode === 'repo') {
    return loadConflict(session.repoRoot, filePath);
  }
  if (session.mode === 'changes') {
    throw new GitError('Conflicts are not available in changes mode.');
  }
  // Mergetool mode: $BASE $LOCAL $REMOTE $MERGED are plain files.
  const read = (p: string): Buffer | null => {
    try {
      return fs.readFileSync(p);
    } catch {
      return null;
    }
  };
  const baseBuf = read(session.base);
  const localBuf = read(session.local);
  const remoteBuf = read(session.remote);
  const mergedBuf = read(session.merged);
  const present = (b: Buffer | null) => b !== null;

  let binary = false;
  const texts: Record<'base' | 'local' | 'remote', string | null> = { base: null, local: null, remote: null };
  for (const [key, buf] of [
    ['base', baseBuf],
    ['local', localBuf],
    ['remote', remoteBuf],
  ] as const) {
    if (!buf) continue;
    const decoded = decodeText(buf);
    if (decoded.binary) binary = true;
    else texts[key] = normalizeEol(decoded.text ?? '');
  }
  let result = '';
  let eol: '\n' | '\r\n' = '\n';
  if (mergedBuf) {
    const decoded = decodeText(mergedBuf);
    if (decoded.binary) binary = true;
    else if (decoded.text !== null) {
      eol = detectEol(decoded.text);
      result = normalizeEol(decoded.text);
    }
  }

  const presence: StagePresence = {
    base: present(baseBuf),
    local: present(localBuf),
    remote: present(remoteBuf),
  };

  return {
    path: session.merged,
    absPath: session.merged,
    presence,
    kind: kindFromPresence(presence),
    binary,
    base: present(baseBuf) ? texts.base ?? '' : null,
    local: present(localBuf) ? texts.local ?? '' : null,
    remote: present(remoteBuf) ? texts.remote ?? '' : null,
    result,
    eol,
  };
}

function safe(err: unknown): AcceptResult {
  const message = err instanceof Error ? err.message : String(err);
  return { ok: false, staged: false, error: message };
}

function registerIpc(session: Session): void {
  ipcMain.handle('app:info', () => appInfo(session));

  ipcMain.handle('conflicts:list', () => listFiles(session));

  ipcMain.handle('conflicts:load', (_event, filePath: string) => loadFile(session, filePath));

  ipcMain.handle('changes:list', () => {
    if (session.mode === 'mergetool') {
      return { staged: [], unstaged: [] };
    }
    return listChanges(session.repoRoot);
  });

  ipcMain.handle(
    'changes:load',
    (
      _event,
      filePath: string,
      options: { staged: boolean; oldPath?: string; status?: ChangeStatus },
    ) => {
      if (session.mode === 'mergetool') {
        throw new Error('The Changes view is not available in mergetool mode.');
      }
      return loadChange(session.repoRoot, filePath, options);
    },
  );

  const changesRepoRoot = (): string => {
    if (session.mode === 'mergetool') {
      throw new Error('The Changes view is not available in mergetool mode.');
    }
    return session.repoRoot;
  };

  ipcMain.handle('changes:write', (_event, filePath: string, content: string) => {
    writeChange(changesRepoRoot(), filePath, content);
  });

  ipcMain.handle('changes:stage', (_event, filePath: string) => {
    stageChange(changesRepoRoot(), filePath);
  });

  ipcMain.handle('changes:stagePartial', (_event, filePath: string, content: string) => {
    stagePartialChange(changesRepoRoot(), filePath, content);
  });

  ipcMain.handle(
    'changes:rollback',
    (_event, filePath: string, options: { staged: boolean; oldPath?: string }) => {
      rollbackChange(changesRepoRoot(), filePath, options);
    },
  );

  ipcMain.handle(
    'conflicts:accept',
    (_event, filePath: string, content: string, options: { delete?: boolean; stage: boolean }) => {
      try {
        if (session.mode === 'repo') {
          return acceptContent(session.repoRoot, filePath, content, options);
        }
        if (session.mode === 'changes') {
          throw new GitError('Conflicts are not available in changes mode.');
        }
        // Mergetool mode: write the merged file directly, then exit 0 (resolved).
        fs.mkdirSync(path.dirname(session.merged), { recursive: true });
        fs.writeFileSync(session.merged, content, 'utf8');
        setTimeout(() => app.exit(0), 50);
        return { ok: true, staged: options.stage } satisfies AcceptResult;
      } catch (err) {
        return safe(err);
      }
    },
  );

  ipcMain.handle('app:quit', (_event, code?: number) => {
    setTimeout(() => app.exit(typeof code === 'number' ? code : 0), 20);
  });

  ipcMain.handle(
    'conflicts:acceptSide',
    (_event, filePath: string, side: Side | 'none', options: { stage: boolean }) => {
      try {
        if (session.mode === 'repo') {
          return acceptSide(session.repoRoot, filePath, side, options);
        }
        if (session.mode === 'changes') {
          throw new GitError('Conflicts are not available in changes mode.');
        }
        const src =
          side === 'base' ? session.base : side === 'local' ? session.local : side === 'remote' ? session.remote : '';
        if (side === 'none' || !fileExists(src)) {
          fs.rmSync(session.merged, { force: true });
        } else {
          fs.mkdirSync(path.dirname(session.merged), { recursive: true });
          fs.writeFileSync(session.merged, fs.readFileSync(src));
        }
        setTimeout(() => app.exit(0), 50);
        return { ok: true, staged: options.stage } satisfies AcceptResult;
      } catch (err) {
        return safe(err);
      }
    },
  );
}

function createWindow(session: Session): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: '#1e1f22',
    title: session.mode === 'changes' ? 'git changes' : 'git conflicts',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '../renderer/index.html'));

  if (process.env.GIT_CONFLICT_DEVTOOLS === '1') {
    win.webContents.openDevTools({ mode: 'detach' });
  }
  return win;
}

// No single-instance lock on purpose: each terminal invocation gets its own window.
app.whenReady().then(() => {
  const argv = process.argv.slice(app.isPackaged ? 1 : 2);
  let session: Session;
  try {
    session = buildSession(parseArgs(argv));
  } catch (err) {
    const message = err instanceof GitError ? err.message : String(err);
    dialog.showErrorBox('git conflicts', message);
    app.exit(1);
    return;
  }
  registerIpc(session);
  createWindow(session);
});

app.on('window-all-closed', () => {
  app.quit();
});

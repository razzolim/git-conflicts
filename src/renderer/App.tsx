import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseConflictHunks } from '../shared/conflictMarkers';
import { computeConflictAnchors } from '../shared/conflictAnchors';
import {
  conflictBlockKey,
  resolveBlockText,
  type SideDecisions,
  type SideDecision,
} from '../shared/conflictDecisions';
import type {
  AcceptResult,
  AppInfo,
  ConflictFileData,
  ConflictFileInfo,
  Side,
  StagePresence,
} from '../shared/types';
import { FileList } from './components/FileList';
import { ChangesView } from './components/ChangesView';
import { ReferencePanes, type ConflictFlag, type ReferencePanesHandle } from './components/ReferencePanes';
import { ResultEditor, type ResultEditorHandle } from './components/ResultEditor';
import { languageForPath } from './languages';

const SIDE_LABELS: Record<Side, string> = { local: 'Local', base: 'Base', remote: 'Remote' };

function splitPath(filePath: string): { dir: string; name: string } {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (idx < 0) return { dir: '', name: filePath };
  return { dir: filePath.slice(0, idx), name: filePath.slice(idx + 1) };
}

function sideButtonLabel(side: Side, presence: StagePresence): string {
  return presence[side] ? `Use ${SIDE_LABELS[side]}` : `Use ${SIDE_LABELS[side]} (delete)`;
}

function binarySideLabel(side: Side, presence: StagePresence): string {
  return presence[side] ? `Take ${SIDE_LABELS[side]}` : `Take ${SIDE_LABELS[side]} (delete)`;
}

interface Banner {
  text: string;
  tone: 'info' | 'error';
}

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [files, setFiles] = useState<ConflictFileInfo[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);

  const [dataByPath, setDataByPath] = useState<Record<string, ConflictFileData>>({});
  const [resultByPath, setResultByPath] = useState<Record<string, string>>({});
  const [deletedByPath, setDeletedByPath] = useState<Record<string, boolean>>({});
  const [acceptedByPath, setAcceptedByPath] = useState<Record<string, boolean>>({});
  const [stagedByPath, setStagedByPath] = useState<Record<string, boolean>>({});
  const [errorByPath, setErrorByPath] = useState<Record<string, string>>({});
  const [loadingByPath, setLoadingByPath] = useState<Record<string, boolean>>({});
  // Per-file, per-conflict-block accept/reject decisions for Local and Remote.
  const [decisionsByPath, setDecisionsByPath] = useState<
    Record<string, Record<string, SideDecisions>>
  >({});

  const [autoStage, setAutoStage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [currentHunkIndex, setCurrentHunkIndex] = useState(0);

  const inFlightRef = useRef<Set<string>>(new Set());
  const resultEditorRef = useRef<ResultEditorHandle | null>(null);
  const referencePanesRef = useRef<ReferencePanesHandle | null>(null);

  /* ---------- initial load ---------- */

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const appInfo = await window.api.info();
        if (cancelled) return;
        setInfo(appInfo);
        if (appInfo.view !== 'changes') {
          const list = await window.api.list();
          if (cancelled) return;
          const sorted = [...list].sort((a, b) => a.path.localeCompare(b.path));
          setFiles(sorted);
          if (sorted.length > 0) setActivePath(sorted[0].path);
        }
      } catch (err) {
        if (!cancelled) setFatal(String((err as Error)?.message ?? err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* ---------- lazy load of the active file ---------- */

  useEffect(() => {
    if (!activePath) return;
    if (dataByPath[activePath] || errorByPath[activePath] || inFlightRef.current.has(activePath)) return;

    inFlightRef.current.add(activePath);
    setLoadingByPath((prev) => ({ ...prev, [activePath]: true }));
    window.api
      .load(activePath)
      .then((data) => {
        setDataByPath((prev) => ({ ...prev, [activePath]: data }));
        setResultByPath((prev) => (activePath in prev ? prev : { ...prev, [activePath]: data.result }));
      })
      .catch((err) => {
        setErrorByPath((prev) => ({ ...prev, [activePath]: String((err as Error)?.message ?? err) }));
      })
      .finally(() => {
        inFlightRef.current.delete(activePath);
        setLoadingByPath((prev) => ({ ...prev, [activePath]: false }));
      });
  }, [activePath, dataByPath, errorByPath, reloadTick]);

  const retryLoad = (path: string) => {
    setErrorByPath((prev) => {
      const next = { ...prev };
      delete next[path];
      return next;
    });
    setReloadTick((t) => t + 1);
  };

  /* ---------- derived values ---------- */

  const activeData = activePath ? dataByPath[activePath] : undefined;
  const activeResult = activePath ? (resultByPath[activePath] ?? '') : '';
  const activeDeleted = activePath ? deletedByPath[activePath] === true : false;
  const activeAccepted = activePath ? acceptedByPath[activePath] === true : false;
  const activeError = activePath ? errorByPath[activePath] : undefined;
  const activeHunks = useMemo(() => parseConflictHunks(activeResult), [activeResult]);

  const hunkCountByPath = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const [path, text] of Object.entries(resultByPath)) {
      counts[path] = parseConflictHunks(text).length;
    }
    return counts;
  }, [resultByPath]);

  const remainingCount = files.filter((file) => !acceptedByPath[file.path]).length;

  // Top-bar conflict navigator: reset when switching files; the editor reports
  // the block under the cursor as it changes.
  useEffect(() => {
    setCurrentHunkIndex(0);
  }, [activePath]);

  const handleHunkChange = useCallback((index: number) => {
    setCurrentHunkIndex(index);
  }, []);

  // Where each conflict block lives in the Local / Base / Remote side files.
  const activeAnchors = useMemo(
    () =>
      activeData
        ? computeConflictAnchors(activeHunks, {
            base: activeData.base,
            local: activeData.local,
            remote: activeData.remote,
          })
        : null,
    [activeHunks, activeData],
  );

  // Conflict flags for the Local/Remote gutters: where each remaining block
  // sits in those files and each side's accept/ignore decision.
  const activeFlags = useMemo<ConflictFlag[]>(() => {
    if (!activeAnchors) return [];
    const fileDecisions = activePath ? decisionsByPath[activePath] : undefined;
    return activeHunks.map((hunk, index) => {
      const stored = fileDecisions?.[conflictBlockKey(activeHunks, index)];
      // A side with no content is auto-ignored and locked; if both sides are
      // empty the block still needs an explicit click to resolve.
      const localDisabled = hunk.localText.length === 0 && hunk.remoteText.length > 0;
      const remoteDisabled = hunk.remoteText.length === 0 && hunk.localText.length > 0;
      return {
        hunkIndex: index,
        localLine: activeAnchors.local[index] ?? -1,
        remoteLine: activeAnchors.remote[index] ?? -1,
        local: stored?.local ?? (localDisabled ? 'ignore' : null),
        remote: stored?.remote ?? (remoteDisabled ? 'ignore' : null),
        localDisabled,
        remoteDisabled,
      };
    });
  }, [activeAnchors, activeHunks, decisionsByPath, activePath]);

  /**
   * Apply an Accept or Ignore action to one side of a block (clicking the
   * active action again clears it). Once both sides are decided the block is
   * resolved (one fewer conflict) and the editor advances to the next block.
   */
  const handleSetDecision = useCallback(
    (hunkIndex: number, side: 'local' | 'remote', action: 'accept' | 'ignore') => {
      if (!activePath) return;
      const hunk = activeHunks[hunkIndex];
      if (!hunk) return;

      const key = conflictBlockKey(activeHunks, hunkIndex);
      const stored: SideDecisions = decisionsByPath[activePath]?.[key] ?? {
        local: null,
        remote: null,
        firstAccepted: null,
      };
      // Clicking the already-active action clears that side's decision.
      const value: SideDecision = stored[side] === action ? null : action;
      const next: SideDecisions = { ...stored, [side]: value };
      if (value === 'accept') {
        if (!stored.firstAccepted) next.firstAccepted = side;
      } else if (stored.firstAccepted === side) {
        next.firstAccepted = null;
      }

      const localEmpty = hunk.localText.length === 0 && hunk.remoteText.length > 0;
      const remoteEmpty = hunk.remoteText.length === 0 && hunk.localText.length > 0;
      const localEffective: SideDecision = next.local ?? (localEmpty ? 'ignore' : null);
      const remoteEffective: SideDecision = next.remote ?? (remoteEmpty ? 'ignore' : null);

      if (localEffective !== null && remoteEffective !== null) {
        const replacement = resolveBlockText(hunk, localEffective, remoteEffective, next.firstAccepted);
        resultEditorRef.current?.applyResolution(hunkIndex, replacement);
        // The block is gone; drop its stored decisions so undo brings it back undecided.
        setDecisionsByPath((prev) => {
          const file = { ...(prev[activePath] ?? {}) };
          delete file[key];
          return { ...prev, [activePath]: file };
        });
      } else {
        setDecisionsByPath((prev) => ({
          ...prev,
          [activePath]: { ...(prev[activePath] ?? {}), [key]: next },
        }));
      }
    },
    [activePath, activeHunks, decisionsByPath],
  );

  // Keep the three reference panes centered on the current conflict block, so
  // initial load, F7 / Shift+F7 and resolving a block move all four editors together.
  useEffect(() => {
    if (!activeAnchors || activeHunks.length === 0) return;
    const index = Math.max(0, Math.min(currentHunkIndex, activeHunks.length - 1));
    referencePanesRef.current?.revealLines({
      local: activeAnchors.local[index] ?? -1,
      base: activeAnchors.base[index] ?? -1,
      remote: activeAnchors.remote[index] ?? -1,
    });
  }, [activeAnchors, activeHunks.length, currentHunkIndex, activePath]);

  /* ---------- editing ---------- */

  const handleEdit = useCallback(
    (text: string) => {
      if (!activePath) return;
      setResultByPath((prev) => ({ ...prev, [activePath]: text }));
      setDeletedByPath((prev) => (prev[activePath] ? { ...prev, [activePath]: false } : prev));
      setAcceptedByPath((prev) => (prev[activePath] ? { ...prev, [activePath]: false } : prev));
    },
    [activePath],
  );

  /* ---------- accepting ---------- */

  const acceptOne = useCallback(
    async (path: string, confirmMarkers: boolean): Promise<boolean> => {
      const data = dataByPath[path];
      const text = resultByPath[path] ?? data?.result ?? '';
      const isDeleted = deletedByPath[path] === true;

      if (confirmMarkers && data && !data.binary) {
        const remaining = parseConflictHunks(text).length;
        if (remaining > 0) {
          const proceed = window.confirm(
            `This file still contains ${remaining} conflict block${remaining === 1 ? '' : 's'} (<<<<<<< … >>>>>>>).\n\n` +
              'Accept anyway and write the file with the markers still in it?',
          );
          if (!proceed) return false;
        }
      }

      let res: AcceptResult;
      try {
        res = isDeleted
          ? await window.api.accept(path, '', { delete: true, stage: autoStage })
          : await window.api.accept(path, text, { stage: autoStage });
      } catch (err) {
        res = { ok: false, staged: false, error: String((err as Error)?.message ?? err) };
      }

      if (!res.ok) {
        setBanner({ text: `Could not accept ${path}: ${res.error ?? 'unknown error'}`, tone: 'error' });
        return false;
      }
      setAcceptedByPath((prev) => ({ ...prev, [path]: true }));
      setStagedByPath((prev) => ({ ...prev, [path]: res.staged }));
      return true;
    },
    [dataByPath, resultByPath, deletedByPath, autoStage],
  );

  const acceptActive = useCallback(async () => {
    if (!activePath) return;
    setBusy(true);
    await acceptOne(activePath, true);
    setBusy(false);
  }, [activePath, acceptOne]);

  const acceptAll = useCallback(async () => {
    setBusy(true);
    setBanner(null);
    let accepted = 0;
    let stagedCount = 0;
    const skipped: string[] = [];

    for (const file of files) {
      if (acceptedByPath[file.path]) continue;

      let data = dataByPath[file.path];
      if (!data) {
        try {
          data = await window.api.load(file.path);
        } catch {
          skipped.push(file.path);
          continue;
        }
      }
      if (data.binary) {
        skipped.push(file.path);
        continue;
      }

      const text = resultByPath[file.path] ?? data.result;
      if (parseConflictHunks(text).length > 0) {
        skipped.push(file.path);
        continue;
      }

      const isDeleted = deletedByPath[file.path] === true;
      let res: AcceptResult;
      try {
        res = isDeleted
          ? await window.api.accept(file.path, '', { delete: true, stage: autoStage })
          : await window.api.accept(file.path, text, { stage: autoStage });
      } catch (err) {
        res = { ok: false, staged: false, error: String((err as Error)?.message ?? err) };
      }

      if (res.ok) {
        accepted++;
        if (res.staged) stagedCount++;
        setAcceptedByPath((prev) => ({ ...prev, [file.path]: true }));
        setStagedByPath((prev) => ({ ...prev, [file.path]: res.staged }));
      } else {
        skipped.push(file.path);
      }
    }

    const parts: string[] = [];
    parts.push(`Accepted ${accepted} file${accepted === 1 ? '' : 's'}${stagedCount > 0 ? ` (staged ${stagedCount})` : ''}.`);
    if (skipped.length > 0) {
      parts.push(
        `Skipped ${skipped.length} file${skipped.length === 1 ? '' : 's'} that still need attention ` +
          '(conflict blocks remain, or the file is binary — pick a side there explicitly).',
      );
    }
    setBanner({ text: parts.join(' '), tone: 'info' });
    setBusy(false);
  }, [files, acceptedByPath, dataByPath, resultByPath, deletedByPath, autoStage]);

  /* ---------- whole-file side choices ---------- */

  const takeWhole = (side: Side) => {
    if (!activePath || !activeData) return;
    const text = activeData[side];
    const isMissing = text === null;
    setDeletedByPath((prev) => ({ ...prev, [activePath]: isMissing }));
    setResultByPath((prev) => ({ ...prev, [activePath]: isMissing ? '' : text }));
    setAcceptedByPath((prev) => (prev[activePath] ? { ...prev, [activePath]: false } : prev));
    setBanner(null);
  };

  const takeBothWhole = () => {
    if (!activePath || !activeData) return;
    if (activeData.local === null || activeData.remote === null) return;
    const text = [activeData.local, activeData.remote].filter((part) => part.length > 0).join('\n');
    setDeletedByPath((prev) => ({ ...prev, [activePath]: false }));
    setResultByPath((prev) => ({ ...prev, [activePath]: text }));
    setAcceptedByPath((prev) => (prev[activePath] ? { ...prev, [activePath]: false } : prev));
    setBanner(null);
  };

  const resetToDisk = () => {
    if (!activePath || !activeData) return;
    setResultByPath((prev) => ({ ...prev, [activePath]: activeData.result }));
    setDeletedByPath((prev) => ({ ...prev, [activePath]: false }));
    setAcceptedByPath((prev) => (prev[activePath] ? { ...prev, [activePath]: false } : prev));
    setDecisionsByPath((prev) => {
      if (!(activePath in prev)) return prev;
      const next = { ...prev };
      delete next[activePath];
      return next;
    });
    setBanner(null);
  };

  const undelete = () => {
    if (!activePath) return;
    setDeletedByPath((prev) => ({ ...prev, [activePath]: false }));
  };

  const acceptBinarySide = async (side: Side) => {
    if (!activePath) return;
    setBusy(true);
    const res = await window.api.acceptSide(activePath, side, { stage: autoStage });
    setBusy(false);
    if (res.ok) {
      setAcceptedByPath((prev) => ({ ...prev, [activePath]: true }));
      setStagedByPath((prev) => ({ ...prev, [activePath]: res.staged }));
      setBanner({ text: `Took ${SIDE_LABELS[side]} for ${activePath}${res.staged ? ' and staged it' : ''}.`, tone: 'info' });
    } else {
      setBanner({ text: `Could not take ${SIDE_LABELS[side]}: ${res.error ?? 'unknown error'}`, tone: 'error' });
    }
  };

  /* ---------- shortcuts ---------- */

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (activePath && !busy) void acceptActive();
        return;
      }
      // IntelliJ's conflict shortcuts: F7 = next difference, Shift+F7 = previous.
      if (event.key === 'F7' && !mod && !event.altKey) {
        const editorHandle = resultEditorRef.current;
        if (!editorHandle) return;
        event.preventDefault();
        if (event.shiftKey) editorHandle.prevHunk();
        else editorHandle.nextHunk();
      }
    };
    // Capture phase so F7 still works while focus is inside a Monaco editor.
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [activePath, busy, acceptActive]);

  /* ---------- early states ---------- */

  if (fatal) {
    return (
      <div className="center-screen">
        <h2>Could not open the repository</h2>
        <pre>{fatal}</pre>
      </div>
    );
  }

  if (!info) {
    return <div className="center-screen">Loading…</div>;
  }

  const changesMode = info.view === 'changes';
  const activeSplit = activePath ? splitPath(activePath) : null;
  const language = activeData ? languageForPath(activeData.path) : 'plaintext';

  let footerNote = 'Edits are written verbatim when you click Accept file.';
  let footerTone = '';
  if (activeData?.binary) {
    footerNote = 'Binary file — choose one whole side.';
  } else if (activeAccepted) {
    footerNote = `Accepted ✓ — written to disk${stagedByPath[activePath!] ? ' and staged (git add)' : ' (not staged yet)'}.`;
    footerTone = 'ok';
  } else if (activeDeleted) {
    footerNote = 'This file will be removed from the working tree when you accept.';
    footerTone = 'warn';
  } else if (activeHunks.length > 0) {
    footerNote = `⚠ ${activeHunks.length} conflict block${activeHunks.length === 1 ? '' : 's'} left — resolve them above or keep editing by hand. Accept is allowed anyway.`;
    footerTone = 'warn';
  } else if (activeData) {
    footerNote = 'No conflict markers left — you can keep editing by hand; Accept writes exactly what is in the editor.';
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-mark">gc</span>
            {changesMode ? 'git changes' : 'git conflicts'}
            <span className="brand-repo" title={info.repoRoot}>
              {info.repoName}
            </span>
          </div>
          {!changesMode && activeData && !activeData.binary && (
            <div className="conflict-nav" aria-label="Conflict navigation">
              <button
                type="button"
                className="icon-btn"
                title="Previous conflict (⇧F7)"
                disabled={activeHunks.length === 0}
                onClick={() => resultEditorRef.current?.prevHunk()}
              >
                ▲
              </button>
              <span
                className="conflict-nav-count"
                title="Conflict block under the cursor. Use F7 / ⇧F7 to jump between conflicts."
              >
                Conflict{' '}
                <strong>
                  {activeHunks.length > 0 ? Math.min(currentHunkIndex, activeHunks.length - 1) + 1 : 0}
                </strong>{' '}
                / {activeHunks.length}
              </span>
              <button
                type="button"
                className="icon-btn"
                title="Next conflict (F7)"
                disabled={activeHunks.length === 0}
                onClick={() => resultEditorRef.current?.nextHunk()}
              >
                ▼
              </button>
              <span className="conflict-nav-hint">
                <kbd>F7</kbd> / <kbd>⇧F7</kbd>
              </span>
            </div>
          )}
        </div>
        <div className="topbar-right">
          {!changesMode && !info.mergetoolMode && (
            <span className="remaining">
              <strong>{remainingCount}</strong> of <strong>{files.length}</strong> remaining
            </span>
          )}
          {!changesMode && !info.mergetoolMode && (
            <label className="toggle" title="Run `git add` for each file as soon as you accept it.">
              <input type="checkbox" checked={autoStage} onChange={(e) => setAutoStage(e.target.checked)} />
              Stage on accept
            </label>
          )}
          {!changesMode && !info.mergetoolMode && (
            <button
              type="button"
              className="btn"
              onClick={() => void acceptAll()}
              disabled={busy || remainingCount === 0}
              title="Accept every file whose Result pane no longer contains conflict markers."
            >
              Accept all
            </button>
          )}
          <button type="button" className="btn primary" onClick={() => void window.api.quit(0)} title="Close the window and return to the CLI">
            Done
          </button>
        </div>
      </header>

      {!changesMode && banner && (
        <div className={`banner${banner.tone === 'error' ? ' error' : ''}`} role="status">
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} title="Dismiss">
            ✕
          </button>
        </div>
      )}

      <div className="body">
        {changesMode ? (
          <ChangesView />
        ) : (
          <>
        <aside className="sidebar">
          <div className="sidebar-head">
            <span>Conflicted files</span>
            <span className="pill">{files.length}</span>
          </div>
          <FileList
            files={files}
            activePath={activePath}
            accepted={acceptedByPath}
            hunkCountByPath={hunkCountByPath}
            willDelete={deletedByPath}
            errors={errorByPath}
            onSelect={(path) => {
              setActivePath(path);
              setBanner(null);
            }}
          />
          <div className="sidebar-foot">
            Pick a file, resolve it in the <strong>Result</strong> pane, then <strong>Accept</strong>. Edit freely — the
            whole file is yours. Back in the terminal: <code>git add</code>, then commit or <code>git merge --continue</code>.
          </div>
        </aside>

        <main className="workspace">
          {!activePath && (
            <div className="empty-workspace">
              <h2>No conflicted files</h2>
              <span>Nothing to resolve in {info.repoRoot}.</span>
            </div>
          )}

          {activePath && activeSplit && (
            <div className="filebar">
              <div className="filebar-path" title={activePath}>
                {activeSplit.dir && <span className="dir">{activeSplit.dir}/</span>}
                <span>{activeSplit.name}</span>
                {activeData?.presence && (
                  <span className="tag">
                    {activeData.kind === 'both-added'
                      ? 'both added'
                      : activeData.kind === 'deleted-by-them'
                        ? 'deleted by them'
                        : activeData.kind === 'deleted-by-us'
                          ? 'deleted by us'
                          : activeData.kind === 'both-modified'
                            ? 'both modified'
                            : 'conflict'}
                  </span>
                )}
              </div>

              {activeData && !activeData.binary && (
                <div className="filebar-actions" aria-label="Whole-file actions">
                  <button type="button" className="btn tiny local-accent" onClick={() => takeWhole('local')} title="Replace the whole Result with the Local (ours) version">
                    {sideButtonLabel('local', activeData.presence)}
                  </button>
                  <button
                    type="button"
                    className="btn tiny base-accent"
                    onClick={() => takeWhole('base')}
                    disabled={!activeData.presence.base}
                    title="Replace the whole Result with the Base (common ancestor) version"
                  >
                    Use Base
                  </button>
                  <button type="button" className="btn tiny remote-accent" onClick={() => takeWhole('remote')} title="Replace the whole Result with the Remote (theirs) version">
                    {sideButtonLabel('remote', activeData.presence)}
                  </button>
                  <button
                    type="button"
                    className="btn tiny"
                    onClick={takeBothWhole}
                    disabled={activeData.local === null || activeData.remote === null}
                    title="Replace the whole Result with Local followed by Remote"
                  >
                    Use Both
                  </button>
                  <span className="filebar-sep" />
                  <span style={{ color: 'var(--dim)', fontSize: 11 }}>whole file</span>
                </div>
              )}
            </div>
          )}

          {activePath && activeError && (
            <div className="empty-workspace">
              <h2>Could not load {activeSplit?.name}</h2>
              <pre style={{ userSelect: 'text', color: 'var(--red)', maxWidth: 700, whiteSpace: 'pre-wrap' }}>{activeError}</pre>
              <button type="button" className="btn" onClick={() => retryLoad(activePath)}>
                Retry
              </button>
            </div>
          )}

          {activePath && !activeData && !activeError && (
            <div className="empty-workspace">
              <span>{loadingByPath[activePath] ? 'Loading…' : 'Preparing…'}</span>
            </div>
          )}

          {activePath && activeData && activeData.binary && (
            <div className="binary-card">
              <h2>Binary file</h2>
              <p>
                <code>{activePath}</code> can’t be edited as text. Pick one whole side — the raw bytes of that version
                are copied into the working tree.
              </p>
              <div className="binary-actions">
                <button type="button" className="btn local-accent" disabled={busy} onClick={() => void acceptBinarySide('local')}>
                  {binarySideLabel('local', activeData.presence)}
                </button>
                {activeData.presence.base && (
                  <button type="button" className="btn base-accent" disabled={busy} onClick={() => void acceptBinarySide('base')}>
                    Take Base
                  </button>
                )}
                <button type="button" className="btn remote-accent" disabled={busy} onClick={() => void acceptBinarySide('remote')}>
                  {binarySideLabel('remote', activeData.presence)}
                </button>
              </div>
              {activeAccepted && <span className="tag green">accepted</span>}
            </div>
          )}

          {activePath && activeData && !activeData.binary && (
            <>
              <ReferencePanes
                ref={referencePanesRef}
                data={activeData}
                language={language}
                conflicts={activeFlags}
                onSetDecision={handleSetDecision}
              />

              <ResultEditor
                key={activePath}
                ref={resultEditorRef}
                value={activeResult}
                language={language}
                deleted={activeDeleted}
                onEdit={handleEdit}
                onUndelete={undelete}
                onHunkChange={handleHunkChange}
              />

              <div className="result-footer">
                <span className={`footer-note${footerTone ? ` ${footerTone}` : ''}`}>{footerNote}</span>
                <div className="footer-actions">
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={resetToDisk}
                    title="Discard your edits and restore the file as git left it on disk (same as Reload)"
                  >
                    Reset to git’s version
                  </button>
                  <button
                    type="button"
                    className="btn green"
                    disabled={busy}
                    onClick={() => void acceptActive()}
                    title="Write the editor content to disk (⌘S / Ctrl+S)"
                  >
                    Accept file <kbd>⌘S</kbd>
                  </button>
                </div>
              </div>
            </>
          )}
        </main>
          </>
        )}
      </div>
    </div>
  );
}

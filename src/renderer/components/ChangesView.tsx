import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChangeFileData,
  ChangeFileInfo,
  ChangeSet,
  ChangeStatus,
} from '../../shared/types';
import { languageForPath } from '../languages';
import { FileDiff } from './FileDiff';

interface Selection {
  path: string;
  staged: boolean;
  oldPath?: string;
  status: ChangeStatus;
}

interface Badge {
  letter: string;
  tone: string;
  label: string;
}

function errorText(err: unknown): string {
  return String((err as Error)?.message ?? err);
}

function statusBadge(status: ChangeStatus): Badge {
  switch (status) {
    case 'added':
      return { letter: 'A', tone: 'green', label: 'added' };
    case 'modified':
      return { letter: 'M', tone: 'blue', label: 'modified' };
    case 'deleted':
      return { letter: 'D', tone: 'red', label: 'deleted' };
    case 'renamed':
      return { letter: 'R', tone: 'warn', label: 'renamed' };
    case 'copied':
      return { letter: 'C', tone: 'warn', label: 'copied' };
    case 'type-changed':
      return { letter: 'T', tone: 'warn', label: 'type changed' };
    case 'untracked':
      return { letter: 'U', tone: '', label: 'untracked' };
    case 'unmerged':
      return { letter: '!', tone: 'red', label: 'conflicted' };
  }
}

function splitPath(filePath: string): { dir: string; name: string } {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (idx < 0) return { dir: '', name: filePath };
  return { dir: filePath.slice(0, idx), name: filePath.slice(idx + 1) };
}

function diffLabels(diff: ChangeFileData, staged: boolean): { oldLabel: string; newLabel: string } {
  if (staged) {
    return {
      oldLabel: diff.oldText === null ? 'No previous version (HEAD)' : 'HEAD',
      newLabel: 'Staged (index)',
    };
  }
  return {
    oldLabel: diff.oldText === null ? 'No staged version' : 'Staged (index)',
    newLabel: diff.status === 'deleted' ? 'Deleted in working tree' : 'Working tree',
  };
}

function chooseSelection(set: ChangeSet, prev: Selection | null): Selection | null {
  if (prev) {
    const still = (prev.staged ? set.staged : set.unstaged).find(
      (file) => file.path === prev.path,
    );
    if (still) return { ...prev, oldPath: still.oldPath, status: still.status };
  }
  const firstUnstaged = set.unstaged[0];
  if (firstUnstaged) {
    return {
      path: firstUnstaged.path,
      staged: false,
      oldPath: firstUnstaged.oldPath,
      status: firstUnstaged.status,
    };
  }
  const firstStaged = set.staged[0];
  if (firstStaged) {
    return {
      path: firstStaged.path,
      staged: true,
      oldPath: firstStaged.oldPath,
      status: firstStaged.status,
    };
  }
  return null;
}

interface SectionProps {
  title: string;
  items: ChangeFileInfo[];
  staged: boolean;
  selection: Selection | null;
  onSelect(selection: Selection): void;
}

function ChangeSection({ title, items, staged, selection, onSelect }: SectionProps) {
  if (items.length === 0) return null;
  return (
    <div className="changes-section">
      <div className="changes-section-head">
        <span>{title}</span>
        <span className="pill">{items.length}</span>
      </div>
      {items.map((item) => {
        const { dir, name } = splitPath(item.path);
        const badge = statusBadge(item.status);
        const isActive = selection?.path === item.path && selection.staged === staged;
        return (
          <button
            key={item.path}
            type="button"
            role="option"
            aria-selected={isActive}
            className={`file-item${isActive ? ' active' : ''}`}
            title={item.oldPath ? `${item.oldPath} → ${item.path}` : item.path}
            onClick={() =>
              onSelect({ path: item.path, staged, oldPath: item.oldPath, status: item.status })
            }
          >
            <span className={`change-status tag ${badge.tone}`} aria-hidden="true">
              {badge.letter}
            </span>
            <span className="file-labels">
              <span className="file-name">{name}</span>
              {dir && <span className="file-dir">{dir}</span>}
              <span className="file-meta">
                <span className={`tag ${badge.tone}`}>{badge.label}</span>
                {item.oldPath && <span className="tag">from {splitPath(item.oldPath).name}</span>}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function ChangesView() {
  const [changeSet, setChangeSet] = useState<ChangeSet | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [diff, setDiff] = useState<ChangeFileData | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffVersion, setDiffVersion] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const requestIdRef = useRef(0);

  // Latest text typed into the Currently pane and its debounced save.
  const currentTextRef = useRef<string | null>(null);
  const pendingSaveTextRef = useRef<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const selectionRef = useRef<Selection | null>(null);
  selectionRef.current = selection;

  const cancelPendingSave = useCallback((): string | null => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveTextRef.current;
    pendingSaveTextRef.current = null;
    return pending;
  }, []);

  // Flush an unsaved edit if the window closes.
  useEffect(
    () => () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      const pending = pendingSaveTextRef.current;
      const previous = selectionRef.current;
      if (pending !== null && previous) {
        void window.api.writeChange(previous.path, pending).catch(() => {});
      }
    },
    [],
  );

  const applyChangeSet = useCallback((set: ChangeSet) => {
    setChangeSet(set);
    setSelection((prev) => chooseSelection(set, prev));
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      applyChangeSet(await window.api.listChanges());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [applyChangeSet]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!selection) {
      setDiff(null);
      setDiffError(null);
      return;
    }
    const requestId = ++requestIdRef.current;
    setDiffLoading(true);
    setDiffError(null);
    window.api
      .loadChange(selection.path, {
        staged: selection.staged,
        oldPath: selection.oldPath,
        status: selection.status,
      })
      .then((data) => {
        if (requestId !== requestIdRef.current) return;
        setDiff(data);
        setDiffVersion((v) => v + 1);
        currentTextRef.current = data.newText;
      })
      .catch((err) => {
        if (requestId !== requestIdRef.current) return;
        setDiff(null);
        setDiffError(errorText(err));
      })
      .finally(() => {
        if (requestId === requestIdRef.current) setDiffLoading(false);
      });
  }, [selection, reloadTick]);

  const reloadAfterAction = useCallback(async () => {
    applyChangeSet(await window.api.listChanges());
    setReloadTick((t) => t + 1);
  }, [applyChangeSet]);

  const runAction = useCallback(
    async (work: () => Promise<void>) => {
      setActionError(null);
      setActionBusy(true);
      try {
        await work();
      } catch (err) {
        setActionError(errorText(err));
      } finally {
        setActionBusy(false);
      }
    },
    [],
  );

  const handleSelect = useCallback(
    (next: Selection) => {
      const pending = cancelPendingSave();
      const previous = selectionRef.current;
      if (pending !== null && previous) {
        void window.api.writeChange(previous.path, pending).catch(() => {});
      }
      currentTextRef.current = null;
      setActionError(null);
      setSelection(next);
    },
    [cancelPendingSave],
  );

  const handleDiffEdit = useCallback(
    (text: string) => {
      if (!selection) return;
      currentTextRef.current = text;
      pendingSaveTextRef.current = text;
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      const path = selection.path;
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const toSave = pendingSaveTextRef.current;
        pendingSaveTextRef.current = null;
        if (toSave === null) return;
        window.api.writeChange(path, toSave).catch((err) => setActionError(errorText(err)));
      }, 400);
    },
    [selection],
  );

  const handleAcceptText = useCallback(
    (targetContent: string, currentText: string) => {
      if (!selection) return;
      const target = selection;
      void runAction(async () => {
        cancelPendingSave();
        currentTextRef.current = targetContent;
        await window.api.writeChange(target.path, currentText);
        await window.api.stagePartialChange(target.path, targetContent);
        await reloadAfterAction();
      });
    },
    [selection, runAction, cancelPendingSave, reloadAfterAction],
  );

  const handleRollbackText = useCallback(
    (targetContent: string) => {
      if (!selection) return;
      const target = selection;
      void runAction(async () => {
        cancelPendingSave();
        currentTextRef.current = targetContent;
        await window.api.writeChange(target.path, targetContent);
        await reloadAfterAction();
      });
    },
    [selection, runAction, cancelPendingSave, reloadAfterAction],
  );

  const handleAcceptAll = useCallback(() => {
    if (!selection) return;
    const target = selection;
    void runAction(async () => {
      const pending = cancelPendingSave();
      const text = pending ?? currentTextRef.current;
      if (text !== null) await window.api.writeChange(target.path, text);
      await window.api.stageChange(target.path);
      await reloadAfterAction();
    });
  }, [selection, runAction, cancelPendingSave, reloadAfterAction]);

  const handleRollbackAll = useCallback(() => {
    if (!selection) return;
    const target = selection;
    if (!target.staged) {
      const proceed = window.confirm(
        `Discard all changes to ${target.path}?\n\nThis cannot be undone.`,
      );
      if (!proceed) return;
    }
    void runAction(async () => {
      cancelPendingSave();
      currentTextRef.current = null;
      await window.api.rollbackChange(target.path, {
        staged: target.staged,
        oldPath: target.oldPath,
      });
      await reloadAfterAction();
    });
  }, [selection, runAction, cancelPendingSave, reloadAfterAction]);

  const totalCount = (changeSet?.staged.length ?? 0) + (changeSet?.unstaged.length ?? 0);
  const selectedSplit = selection ? splitPath(selection.path) : null;
  const selectedBadge = selection ? statusBadge(selection.status) : null;
  const labels = diff && selection ? diffLabels(diff, selection.staged) : null;

  return (
    <>
      <aside className="sidebar">
        <div className="sidebar-head">
          <span>Changes</span>
          <span className="sidebar-head-actions">
            <span className="pill">{totalCount}</span>
            <button
              type="button"
              className="icon-btn"
              title="Refresh changes"
              onClick={() => void loadList()}
              disabled={loading}
            >
              ↻
            </button>
          </span>
        </div>
        <div className="file-list" role="listbox" aria-label="Changed files">
          {error && <div className="changes-message error">{error}</div>}
          {!error && loading && !changeSet && (
            <div className="changes-message">Loading changes…</div>
          )}
          {!error && changeSet && totalCount === 0 && (
            <div className="changes-message">No local changes.</div>
          )}
          {changeSet && (
            <>
              <ChangeSection
                title="Unstaged Changes"
                items={changeSet.unstaged}
                staged={false}
                selection={selection}
                onSelect={handleSelect}
              />
              <ChangeSection
                title="Staged Changes"
                items={changeSet.staged}
                staged
                selection={selection}
                onSelect={handleSelect}
              />
            </>
          )}
        </div>
        <div className="sidebar-foot">
          Unstaged compares the working tree with the index; staged compares the index with HEAD. Edit the
          Currently pane directly; use the gutter or toolbar to accept (stage) or rollback lines, blocks or the
          whole file. <kbd>F7</kbd> / <kbd>⇧F7</kbd> jump between differences.
        </div>
      </aside>

      <main className="workspace">
        {actionError && (
          <div className="banner error" role="status">
            <span>{actionError}</span>
            <button type="button" onClick={() => setActionError(null)} title="Dismiss">
              ✕
            </button>
          </div>
        )}

        {!selection && !loading && !error && (
          <div className="empty-workspace">
            <h2>No changed files</h2>
            <span>Your working tree matches the index and HEAD.</span>
          </div>
        )}

        {selection && (
          <div className="filebar">
            <div className="filebar-path" title={selection.path}>
              {selectedSplit?.dir && <span className="dir">{selectedSplit.dir}/</span>}
              <span>{selectedSplit?.name}</span>
              {selectedBadge && (
                <span className={`tag ${selectedBadge.tone}`}>{selectedBadge.label}</span>
              )}
              {selection.oldPath && (
                <span className="tag" title={selection.oldPath}>
                  from {splitPath(selection.oldPath).name}
                </span>
              )}
            </div>
            <div className="filebar-actions">
              <span className="tag">
                {selection.staged ? 'staged (index vs HEAD)' : 'unstaged (index vs working tree)'}
              </span>
            </div>
          </div>
        )}

        {selection && diffError && (
          <div className="empty-workspace">
            <h2>Could not load {selectedSplit?.name}</h2>
            <pre
              style={{ userSelect: 'text', color: 'var(--red)', maxWidth: 700, whiteSpace: 'pre-wrap' }}
            >
              {diffError}
            </pre>
            <button type="button" className="btn" onClick={() => setReloadTick((t) => t + 1)}>
              Retry
            </button>
          </div>
        )}

        {selection && !diff && !diffError && (
          <div className="empty-workspace">
            <span>{diffLoading ? 'Loading…' : 'Preparing…'}</span>
          </div>
        )}

        {selection &&
          diff &&
          !diffError &&
          (diff.binary ? (
            <div className="binary-card">
              <h2>Binary file</h2>
              <p>
                <code>{selection.path}</code> can’t be shown as a text diff.
              </p>
              <div className="binary-actions">
                <button
                  type="button"
                  className="btn local-accent"
                  disabled={diff.staged || actionBusy}
                  title={
                    diff.staged
                      ? 'This file is already staged.'
                      : 'Accept the whole file: stage it (git add).'
                  }
                  onClick={handleAcceptAll}
                >
                  Accept file
                </button>
                <button
                  type="button"
                  className="btn remote-accent"
                  disabled={actionBusy}
                  title={
                    diff.staged
                      ? 'Rollback the whole file: unstage it.'
                      : 'Rollback the whole file: discard all working-tree changes.'
                  }
                  onClick={handleRollbackAll}
                >
                  Rollback file
                </button>
              </div>
            </div>
          ) : (
            <FileDiff
              key={`${selection.staged ? 'staged' : 'unstaged'}:${selection.path}:${diffVersion}`}
              diff={diff}
              oldLabel={labels?.oldLabel ?? ''}
              newLabel={labels?.newLabel ?? ''}
              language={languageForPath(diff.path)}
              editable={!diff.staged && !diff.binary && diff.newText !== null}
              canAct={!diff.staged}
              canAcceptFile={!diff.staged}
              busy={actionBusy}
              onEdit={handleDiffEdit}
              onAcceptText={handleAcceptText}
              onRollbackText={handleRollbackText}
              onAcceptAll={handleAcceptAll}
              onRollbackAll={handleRollbackAll}
            />
          ))}
      </main>
    </>
  );
}

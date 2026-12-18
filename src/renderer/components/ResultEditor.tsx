import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import { hunkReplacement, parseConflictHunks } from '../../shared/conflictMarkers';
import type { ConflictHunk, HunkChoice } from '../../shared/types';

const RESULT_OPTIONS = {
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  fontSize: 13,
  lineHeight: 20,
  fontFamily: "'JetBrains Mono', 'SF Mono', 'Fira Code', Menlo, Consolas, monospace",
  renderLineHighlight: 'line' as const,
  automaticLayout: true,
  wordWrap: 'off' as const,
  tabSize: 2,
  padding: { top: 8 },
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
  overviewRulerLanes: 0,
  hideCursorInOverviewRuler: true,
};

export interface ResultEditorHandle {
  /** Jump to the next conflict block (F7). */
  nextHunk(): void;
  /** Jump to the previous conflict block (Shift+F7). */
  prevHunk(): void;
  /** Resolve a specific conflict block (0-based) with the given replacement text. */
  applyResolution(hunkIndex: number, replacement: string): void;
}

interface Props {
  value: string;
  language: string;
  deleted: boolean;
  /** Fired on every edit. `source` distinguishes model edits from external value updates. */
  onEdit(text: string): void;
  onUndelete(): void;
  /** Reports the conflict block under the cursor (0-based) and the total count. */
  onHunkChange?(index: number, total: number): void;
}

export const ResultEditor = forwardRef<ResultEditorHandle, Props>(function ResultEditor(
  { value, language, deleted, onEdit, onUndelete, onHunkChange },
  ref,
) {
  const [currentHunk, setCurrentHunk] = useState(0);
  const hunks = useMemo(() => parseConflictHunks(value), [value]);

  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const decorationsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const currentHunkRef = useRef(0);
  currentHunkRef.current = currentHunk;

  // Keep the selected hunk index in range as hunks are resolved or re-created.
  useEffect(() => {
    if (hunks.length === 0) {
      if (currentHunk !== 0) setCurrentHunk(0);
    } else if (currentHunk > hunks.length - 1) {
      setCurrentHunk(hunks.length - 1);
    }
  }, [hunks.length, currentHunk]);

  // Let the top bar show which conflict block is under the cursor.
  useEffect(() => {
    onHunkChange?.(hunks.length === 0 ? 0 : Math.min(currentHunk, hunks.length - 1), hunks.length);
  }, [hunks.length, currentHunk, onHunkChange]);

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
    decorationsRef.current = editor.createDecorationsCollection([]);

    // Open on the first conflict block.
    const initial = parseConflictHunks(editor.getValue());
    if (initial.length > 0) {
      editor.revealLineInCenter(initial[0].startLine + 1, monaco.editor.ScrollType.Immediate);
    }

    const cursorSub = editor.onDidChangeCursorPosition((event) => {
      const line = event.position.lineNumber - 1;
      const fresh = parseConflictHunks(editor.getValue());
      const idx = fresh.findIndex((h) => line >= h.startLine && line <= h.endLine);
      if (idx >= 0 && idx !== currentHunkRef.current) {
        setCurrentHunk(idx);
      }
    });
    const disposeSub = editor.onDidDispose(() => {
      cursorSub.dispose();
      disposeSub.dispose();
      editorRef.current = null;
      decorationsRef.current = null;
    });
  };

  // Highlight conflict blocks; the hunk under the cursor gets the stronger tint.
  useEffect(() => {
    const collection = decorationsRef.current;
    const editor = editorRef.current;
    if (!collection || !editor || !editor.getModel()) return;

    collection.set(
      hunks.map((hunk, idx) => ({
        range: new monaco.Range(hunk.startLine + 1, 1, hunk.endLine + 1, 1),
        options: {
          isWholeLine: true,
          className: idx === currentHunk ? 'hunk-line hunk-line-current' : 'hunk-line',
          linesDecorationsClassName: idx === currentHunk ? 'hunk-gutter hunk-gutter-current' : 'hunk-gutter',
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      })),
    );
  }, [hunks, currentHunk, value]);

  const goToHunk = (index: number) => {
    if (hunks.length === 0) return;
    const bounded = Math.max(0, Math.min(index, hunks.length - 1));
    setCurrentHunk(bounded);
    const editor = editorRef.current;
    if (editor) {
      editor.revealLineInCenter(hunks[bounded].startLine + 1, monaco.editor.ScrollType.Smooth);
      editor.setPosition({ lineNumber: hunks[bounded].startLine + 1, column: 1 });
      editor.focus();
    }
  };

  /**
   * Replace one whole conflict block (markers included) with the text produced
   * by `getReplacement`. This is a normal Monaco edit: the user can undo it,
   * and they remain free to keep typing in the Result pane afterwards.
   *
   * When `hunkIndex` is given the block at that index is resolved (used by the
   * Local/Remote gutter flags and decisions); otherwise the block under the
   * cursor is used.
   */
  const applyHunkAtIndex = (
    getReplacement: (hunk: ConflictHunk) => string,
    hunkIndex?: number,
  ) => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;

    const fresh = parseConflictHunks(model.getValue());
    const index =
      hunkIndex !== undefined && hunkIndex >= 0 && hunkIndex < fresh.length
        ? hunkIndex
        : Math.min(currentHunkRef.current, fresh.length - 1);
    const hunk = fresh[index];
    if (!hunk) return;

    const startLineNumber = hunk.startLine + 1;
    const endLineNumber = hunk.endLine + 1;
    const isLastLine = endLineNumber === model.getLineCount();
    const endPosition = isLastLine
      ? new monaco.Position(endLineNumber, model.getLineMaxColumn(endLineNumber))
      : new monaco.Position(endLineNumber + 1, 1);

    const replacement = getReplacement(hunk);
    const text = replacement.length > 0 && !isLastLine ? `${replacement}\n` : replacement;

    editor.executeEdits('git-conflicts-resolve-hunk', [
      {
        range: new monaco.Range(startLineNumber, 1, endPosition.lineNumber, endPosition.column),
        text,
        forceMoveMarkers: true,
      },
    ]);

    // Resolving a block advances to the next remaining one; if the last block
    // was just resolved, wrap to the remaining conflict before it.
    const remaining = parseConflictHunks(model.getValue());
    if (remaining.length > 0) {
      const nextIndex = Math.min(index, remaining.length - 1);
      currentHunkRef.current = nextIndex;
      setCurrentHunk(nextIndex);
      editor.revealLineInCenter(remaining[nextIndex].startLine + 1, monaco.editor.ScrollType.Smooth);
      editor.setPosition({ lineNumber: remaining[nextIndex].startLine + 1, column: 1 });
    }
    editor.focus();
  };

  const applyHunk = (choice: HunkChoice) => applyHunkAtIndex((hunk) => hunkReplacement(hunk, choice));
  const applyResolution = (hunkIndex: number, replacement: string) =>
    applyHunkAtIndex(() => replacement, hunkIndex);

  useImperativeHandle(
    ref,
    () => ({
      nextHunk: () => goToHunk(currentHunkRef.current + 1),
      prevHunk: () => goToHunk(currentHunkRef.current - 1),
      applyResolution,
    }),
    [hunks],
  );

  const hasHunks = hunks.length > 0;
  const current = hasHunks ? hunks[Math.min(currentHunk, hunks.length - 1)] : null;

  return (
    <section className="result-section" aria-label="Result">
      <div className="result-toolbar">
        <span className="result-title">
          Result <span className="editable-badge">editable</span>
        </span>

        <div className="hunk-nav" aria-label="Conflict blocks">
          <button
            type="button"
            className="icon-btn"
            title="Previous conflict block (⇧F7)"
            disabled={!hasHunks}
            onClick={() => goToHunk(currentHunk - 1)}
          >
            ▲
          </button>
          <span title="Conflict blocks are the <<<<<<< … >>>>>>> regions. Click one or move the cursor into it.">
            {hasHunks ? `${Math.min(currentHunk, hunks.length - 1) + 1} / ${hunks.length}` : '0 / 0'}
          </span>
          <button
            type="button"
            className="icon-btn"
            title="Next conflict block (F7)"
            disabled={!hasHunks}
            onClick={() => goToHunk(currentHunk + 1)}
          >
            ▼
          </button>
        </div>

        <span className="toolbar-spacer" />

        <div className="hunk-actions" aria-label="Actions for the current conflict block">
          <span className="hunk-actions-label">Current block:</span>
          <button
            type="button"
            className="btn tiny local-accent"
            disabled={!hasHunks}
            title="Replace the current conflict block with the Local (ours) version. You can still edit freely afterwards."
            onClick={() => applyHunk('local')}
          >
            Take Local
          </button>
          <button
            type="button"
            className="btn tiny remote-accent"
            disabled={!hasHunks}
            title="Replace the current conflict block with the Remote (theirs) version. You can still edit freely afterwards."
            onClick={() => applyHunk('remote')}
          >
            Take Remote
          </button>
          <button
            type="button"
            className="btn tiny"
            disabled={!hasHunks}
            title="Keep both sides: Local followed by Remote."
            onClick={() => applyHunk('both')}
          >
            Take Both
          </button>
          <button
            type="button"
            className="btn tiny base-accent"
            disabled={!current || current.baseText === null}
            title="Replace the current conflict block with the Base (common ancestor) version. Requires a diff3-style conflict."
            onClick={() => applyHunk('base')}
          >
            Take Base
          </button>
        </div>
      </div>

      <div className="result-body">
        <Editor
          height="100%"
          width="100%"
          language={language}
          theme="gc-dark"
          value={value}
          onChange={(text) => onEdit(text ?? '')}
          onMount={handleMount}
          options={RESULT_OPTIONS}
        />

        {deleted && (
          <div className="delete-overlay">
            <strong>This file will be deleted when you accept</strong>
            <span>
              You picked a side where the file does not exist. Accepting removes the file from the working tree.
            </span>
            <button type="button" className="btn" onClick={onUndelete}>
              Keep the file and edit instead
            </button>
          </div>
        )}
      </div>
    </section>
  );
});

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import type { ChangeFileData } from '../../shared/types';
import { composeText, computeSideBySideDiff, type DiffLineMark } from '../diffModel';

const DIFF_OPTIONS = {
  readOnly: true,
  domReadOnly: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  fontSize: 12.5,
  lineHeight: 19,
  fontFamily: "'JetBrains Mono', 'SF Mono', 'Fira Code', Menlo, Consolas, monospace",
  renderLineHighlight: 'none' as const,
  automaticLayout: true,
  wordWrap: 'off' as const,
  padding: { top: 8 },
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
  overviewRulerLanes: 0,
  hideCursorInOverviewRuler: true,
  glyphMargin: true,
};

const CURRENT_EDITABLE_OPTIONS = {
  ...DIFF_OPTIONS,
  readOnly: false,
  domReadOnly: false,
  renderLineHighlight: 'line' as const,
};

type Side = 'old' | 'new';

function actionLineForBlock(block: { newStartLine: number; newAnchorLine: number }): number {
  return block.newStartLine >= 0 ? block.newStartLine : block.newAnchorLine;
}

interface Props {
  diff: ChangeFileData;
  oldLabel: string;
  newLabel: string;
  language: string;
  /** The Currently pane can be edited (unstaged working-tree text file). */
  editable: boolean;
  /** Block/line accept & rollback actions are available (unstaged files). */
  canAct: boolean;
  /** Whole-file Accept is available (not already staged). */
  canAcceptFile: boolean;
  busy: boolean;
  /** Called on every edit in the Currently pane. */
  onEdit(text: string): void;
  /** Stage the given partial content (index should become targetContent). */
  onAcceptText(targetContent: string, currentText: string): void;
  /** Revert the given selected changes in the working tree (write targetContent). */
  onRollbackText(targetContent: string): void;
  onAcceptAll(): void;
  onRollbackAll(): void;
}

export function FileDiff({
  diff,
  oldLabel,
  newLabel,
  language,
  editable,
  canAct,
  canAcceptFile,
  busy,
  onEdit,
  onAcceptText,
  onRollbackText,
  onAcceptAll,
  onRollbackAll,
}: Props) {
  const [currentText, setCurrentText] = useState(diff.newText ?? '');
  const [currentBlock, setCurrentBlock] = useState(0);
  const [selectedRange, setSelectedRange] = useState({ start: 0, end: 0 });

  const model = useMemo(
    () => computeSideBySideDiff(diff.oldText, currentText),
    [diff.oldText, currentText],
  );
  const blocks = model.blocks;

  const currentBlockRef = useRef(0);
  currentBlockRef.current = currentBlock;
  const modelRef = useRef(model);
  modelRef.current = model;
  const currentTextRef = useRef(currentText);
  currentTextRef.current = currentText;

  const propsRef = useRef({
    editable,
    canAct,
    onEdit,
    onAcceptText,
    onRollbackText,
  });
  propsRef.current = { editable, canAct, onEdit, onAcceptText, onRollbackText };

  const selectedChangedLines = useMemo(() => {
    const set = new Set<number>();
    for (const mark of model.newMarks) {
      if (mark.line >= selectedRange.start && mark.line <= selectedRange.end) set.add(mark.line);
    }
    return [...set].sort((a, b) => a - b);
  }, [model, selectedRange]);
  const selectedChangedLinesRef = useRef(selectedChangedLines);
  selectedChangedLinesRef.current = selectedChangedLines;

  const editorsRef = useRef<Record<Side, monaco.editor.IStandaloneCodeEditor | null>>({
    old: null,
    new: null,
  });
  const decorationsRef = useRef<Record<Side, monaco.editor.IEditorDecorationsCollection | null>>({
    old: null,
    new: null,
  });
  const programmaticRef = useRef(
    new WeakMap<monaco.editor.IStandaloneCodeEditor, { top: number; left: number }>(),
  );
  const syncLockRef = useRef(false);
  const syncLockTimerRef = useRef<number | null>(null);
  const pendingRevealRef = useRef<{ oldLine: number; newLine: number } | null>(null);

  const applyDecorations = useCallback((side: Side) => {
    const editor = editorsRef.current[side];
    const collection = decorationsRef.current[side];
    if (!editor || !collection || !editor.getModel()) return;

    const m = modelRef.current;
    const stickiness = monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges;
    const decorations: monaco.editor.IModelDeltaDecoration[] = [];

    const marks: DiffLineMark[] = side === 'old' ? m.oldMarks : m.newMarks;
    for (const mark of marks) {
      decorations.push({
        range: new monaco.Range(mark.line + 1, 1, mark.line + 1, 1),
        options: {
          isWholeLine: true,
          className: `diff-line diff-line-${mark.kind}`,
          linesDecorationsClassName: `diff-gutter diff-gutter-${mark.kind}`,
          stickiness,
        },
      });
    }

    if (propsRef.current.canAct) {
      if (side === 'old') {
        // Keep both panes' code columns aligned: Currently uses two glyph lanes.
        for (const lane of [monaco.editor.GlyphMarginLane.Left, monaco.editor.GlyphMarginLane.Center]) {
          decorations.push({
            range: new monaco.Range(1, 1, 1, 1),
            options: {
              glyphMarginClassName: 'diff-lane-spacer',
              glyphMargin: { position: lane },
              stickiness,
            },
          });
        }
      } else {
        for (const block of m.blocks) {
          const line = actionLineForBlock(block) + 1;
          const lineRange = new monaco.Range(line, 1, line, 1);
          decorations.push({
            range: lineRange,
            options: {
              glyphMarginClassName: 'diff-act diff-act-accept',
              glyphMargin: { position: monaco.editor.GlyphMarginLane.Left },
              glyphMarginHoverMessage: { value: 'Accept this block (stage only this change).' },
              stickiness,
            },
          });
          decorations.push({
            range: lineRange,
            options: {
              glyphMarginClassName: 'diff-act diff-act-rollback',
              glyphMargin: { position: monaco.editor.GlyphMarginLane.Center },
              glyphMarginHoverMessage: { value: 'Rollback this block (discard this change).' },
              stickiness,
            },
          });
        }
      }
    }

    collection.set(decorations);
  }, []);

  const applyPendingReveal = useCallback(() => {
    const target = pendingRevealRef.current;
    if (!target) return;
    let revealed = false;

    for (const side of ['old', 'new'] as const) {
      const editor = editorsRef.current[side];
      const editorModel = editor?.getModel();
      if (!editor || !editorModel) continue;

      if (!revealed) {
        syncLockRef.current = true;
        if (syncLockTimerRef.current !== null) window.clearTimeout(syncLockTimerRef.current);
        revealed = true;
      }
      const wanted = side === 'old' ? target.oldLine : target.newLine;
      const clamped = Math.max(0, Math.min(wanted, editorModel.getLineCount() - 1));
      editor.revealLineInCenter(clamped + 1, monaco.editor.ScrollType.Immediate);
    }

    if (revealed) {
      syncLockTimerRef.current = window.setTimeout(() => {
        syncLockRef.current = false;
        syncLockTimerRef.current = null;
      }, 0);
    }
  }, []);

  const goToBlock = useCallback(
    (index: number) => {
      const currentBlocks = modelRef.current.blocks;
      if (currentBlocks.length === 0) return;
      const bounded = Math.max(0, Math.min(index, currentBlocks.length - 1));
      setCurrentBlock(bounded);
      const block = currentBlocks[bounded];
      pendingRevealRef.current = { oldLine: block.oldAnchorLine, newLine: block.newAnchorLine };
      applyPendingReveal();
    },
    [applyPendingReveal],
  );

  // Open on the first difference block when the editor comes up.
  useEffect(() => {
    const first = modelRef.current.blocks[0];
    pendingRevealRef.current = first
      ? { oldLine: first.oldAnchorLine, newLine: first.newAnchorLine }
      : null;
    applyPendingReveal();
  }, [applyPendingReveal]);

  useEffect(() => {
    applyDecorations('old');
    applyDecorations('new');
  }, [model, canAct, applyDecorations]);

  // F7 / Shift+F7 jump between differences (capture phase: works inside Monaco).
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'F7' || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      if (event.shiftKey) goToBlock(currentBlockRef.current - 1);
      else goToBlock(currentBlockRef.current + 1);
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [goToBlock]);

  const performBlockAction = useCallback(
    (blockIndex: number, action: 'accept' | 'rollback') => {
      const m = modelRef.current;
      const block = m.blocks.find((candidate) => candidate.index === blockIndex);
      if (!block) return;
      const newText = currentTextRef.current;
      if (action === 'accept') {
        const target = composeText(diff.oldText, newText, m, {
          fullyApplyBlocks: new Set([block.index]),
        });
        propsRef.current.onAcceptText(target, newText);
      } else {
        const fullyApplyBlocks = new Set(
          m.blocks.filter((candidate) => candidate.index !== block.index).map((c) => c.index),
        );
        const target = composeText(diff.oldText, newText, m, { fullyApplyBlocks });
        propsRef.current.onRollbackText(target);
      }
    },
    [diff.oldText],
  );

  const performLineAction = useCallback(
    (action: 'accept' | 'rollback') => {
      const m = modelRef.current;
      const selected = selectedChangedLinesRef.current;
      if (selected.length === 0) return;
      const selectedSet = new Set(selected);
      const newText = currentTextRef.current;

      if (action === 'accept') {
        const fullyApplyBlocks = new Set<number>();
        for (const block of m.blocks) {
          if (block.newStartLine < 0) continue;
          let allSelected = true;
          for (let line = block.newStartLine; line <= block.newEndLine; line++) {
            if (!selectedSet.has(line)) {
              allSelected = false;
              break;
            }
          }
          if (allSelected && block.newEndLine >= block.newStartLine) fullyApplyBlocks.add(block.index);
        }
        const target = composeText(diff.oldText, newText, m, {
          fullyApplyBlocks,
          keptNewLines: selectedSet,
        });
        propsRef.current.onAcceptText(target, newText);
      } else {
        const affected = new Set<number>();
        const keptNewLines = new Set<number>();
        for (const block of m.blocks) {
          if (block.newStartLine < 0) continue;
          let touches = false;
          for (let line = block.newStartLine; line <= block.newEndLine; line++) {
            if (selectedSet.has(line)) {
              touches = true;
              break;
            }
          }
          if (!touches) continue;
          affected.add(block.index);
          for (let line = block.newStartLine; line <= block.newEndLine; line++) {
            if (!selectedSet.has(line)) keptNewLines.add(line);
          }
        }
        const fullyApplyBlocks = new Set<number>();
        for (const block of m.blocks) {
          if (!affected.has(block.index)) fullyApplyBlocks.add(block.index);
        }
        const target = composeText(diff.oldText, newText, m, {
          fullyApplyBlocks,
          keptNewLines,
        });
        propsRef.current.onRollbackText(target);
      }
    },
    [diff.oldText],
  );

  const makeHandleMount = (side: Side): OnMount => (editor) => {
    editorsRef.current[side] = editor;
    decorationsRef.current[side] = editor.createDecorationsCollection([]);
    applyDecorations(side);
    applyPendingReveal();

    const subs: monaco.IDisposable[] = [];

    if (side === 'new') {
      subs.push(
        editor.onDidChangeCursorSelection(() => {
          const selection = editor.getSelection();
          if (!selection) return;
          const start = Math.min(selection.startLineNumber, selection.endLineNumber) - 1;
          const end = Math.max(selection.startLineNumber, selection.endLineNumber) - 1;
          setSelectedRange({ start, end });
        }),
      );

      subs.push(
        editor.onMouseDown((event) => {
          if (!propsRef.current.canAct) return;
          if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
          const lineNumber = event.target.position?.lineNumber;
          if (!lineNumber) return;
          const lane = event.target.detail.glyphMarginLane;
          let action: 'accept' | 'rollback';
          if (lane === monaco.editor.GlyphMarginLane.Left) action = 'accept';
          else if (lane === monaco.editor.GlyphMarginLane.Center) action = 'rollback';
          else return;
          const line = lineNumber - 1;
          const block = modelRef.current.blocks.find(
            (candidate) => actionLineForBlock(candidate) === line,
          );
          if (!block) return;
          event.event.preventDefault();
          event.event.stopPropagation();
          performBlockAction(block.index, action);
        }),
      );
    }

    const otherSide: Side = side === 'old' ? 'new' : 'old';
    subs.push(
      editor.onDidScrollChange(() => {
        if (syncLockRef.current) return;
        const top = editor.getScrollTop();
        const left = editor.getScrollLeft();

        const expected = programmaticRef.current.get(editor);
        if (expected && expected.top === top && expected.left === left) {
          programmaticRef.current.delete(editor);
          return;
        }

        const other = editorsRef.current[otherSide];
        if (!other) return;
        let moved = false;
        if (other.getScrollTop() !== top) {
          other.setScrollTop(top);
          moved = true;
        }
        if (other.getScrollLeft() !== left) {
          other.setScrollLeft(left);
          moved = true;
        }
        if (moved) {
          programmaticRef.current.set(other, {
            top: other.getScrollTop(),
            left: other.getScrollLeft(),
          });
        }
      }),
    );

    const disposeSub = editor.onDidDispose(() => {
      for (const sub of subs) sub.dispose();
      disposeSub.dispose();
      if (editorsRef.current[side] === editor) {
        editorsRef.current[side] = null;
        decorationsRef.current[side] = null;
      }
    });
  };

  const handleEditText = useCallback((text: string) => {
    setCurrentText(text);
    propsRef.current.onEdit(text);
  }, []);

  const hasBlocks = blocks.length > 0;
  const clampedCurrent = hasBlocks ? Math.min(currentBlock, blocks.length - 1) : 0;
  const lineSelectionCount = selectedChangedLines.length;
  const lineActionDisabled = !canAct || busy || lineSelectionCount === 0;

  return (
    <section className="diff-section" aria-label="File diff">
      <div className="result-toolbar diff-toolbar">
        <span className="result-title">Diff</span>
        <div className="hunk-nav" aria-label="Differences">
          <button
            type="button"
            className="icon-btn"
            title="Previous difference (⇧F7)"
            disabled={!hasBlocks}
            onClick={() => goToBlock(currentBlock - 1)}
          >
            ▲
          </button>
          <span title="Differences between the two versions. Use F7 / ⇧F7 to jump between them.">
            {hasBlocks ? `${clampedCurrent + 1} / ${blocks.length}` : '0 / 0'}
          </span>
          <button
            type="button"
            className="icon-btn"
            title="Next difference (F7)"
            disabled={!hasBlocks}
            onClick={() => goToBlock(currentBlock + 1)}
          >
            ▼
          </button>
        </div>

        <span className="toolbar-spacer" />

        <div className="diff-actions" aria-label="Change actions">
          <button
            type="button"
            className="btn tiny local-accent"
            disabled={lineActionDisabled}
            title={
              lineSelectionCount > 0
                ? `Stage only the selected changed line${lineSelectionCount === 1 ? '' : 's'} (${lineSelectionCount}).`
                : 'Place the cursor on (or select) a changed line in the Currently pane.'
            }
            onClick={() => performLineAction('accept')}
          >
            Accept line
          </button>
          <button
            type="button"
            className="btn tiny remote-accent"
            disabled={lineActionDisabled}
            title={
              lineSelectionCount > 0
                ? `Rollback the selected changed line${lineSelectionCount === 1 ? '' : 's'} to the Before version.`
                : 'Place the cursor on (or select) a changed line in the Currently pane.'
            }
            onClick={() => performLineAction('rollback')}
          >
            Rollback line
          </button>
          <span className="filebar-sep" />
          <button
            type="button"
            className="btn tiny local-accent"
            disabled={!canAcceptFile || busy}
            title={
              canAcceptFile
                ? 'Accept the whole file: stage all its changes (git add).'
                : 'This file is already staged.'
            }
            onClick={onAcceptAll}
          >
            Accept file
          </button>
          <button
            type="button"
            className="btn tiny remote-accent"
            disabled={busy}
            title={
              diff.staged
                ? 'Rollback the whole file: unstage it (restore the index from HEAD).'
                : 'Rollback the whole file: discard all working-tree changes.'
            }
            onClick={onRollbackAll}
          >
            Rollback file
          </button>
        </div>
      </div>

      <div className="diff-panes">
        <div className="diff-pane">
          <div className="pane-head old">
            <span className="dot" />
            <span>Before</span>
            <span className="label-tail">{oldLabel}</span>
          </div>
          <div className="pane-body">
            <Editor
              height="100%"
              width="100%"
              language={language}
              theme="gc-dark"
              defaultValue={diff.oldText ?? ''}
              options={DIFF_OPTIONS}
              onMount={makeHandleMount('old')}
            />
          </div>
        </div>
        <div className="diff-pane">
          <div className="pane-head new">
            <span className="dot" />
            <span>Currently</span>
            <span className="label-tail">{newLabel}</span>
          </div>
          <div className="pane-body">
            <Editor
              height="100%"
              width="100%"
              language={language}
              theme="gc-dark"
              defaultValue={diff.newText ?? ''}
              options={editable ? CURRENT_EDITABLE_OPTIONS : DIFF_OPTIONS}
              onChange={(text) => {
                if (editable) handleEditText(text ?? '');
              }}
              onMount={makeHandleMount('new')}
            />
          </div>
        </div>
      </div>
    </section>
  );
}

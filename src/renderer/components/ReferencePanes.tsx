import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import type { ConflictFileData } from '../../shared/types';
import type { SideDecision } from '../../shared/conflictDecisions';
import { languageForPath } from '../languages';
import { computeReferenceHighlights, type LineRange } from '../diffDecorations';

const REFERENCE_OPTIONS = {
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

type RefTone = 'local' | 'base' | 'remote';

export interface ConflictFlag {
  hunkIndex: number;
  /** 0-based line where this conflict block starts in the Local file (-1 if unknown). */
  localLine: number;
  /** 0-based line where this conflict block starts in the Remote file (-1 if unknown). */
  remoteLine: number;
  /** Decision for the Local side of this block (null = undecided). */
  local: SideDecision;
  /** Decision for the Remote side of this block (null = undecided). */
  remote: SideDecision;
  /** True when the Local side has no content (auto-ignored, not clickable). */
  localDisabled: boolean;
  /** True when the Remote side has no content (auto-ignored, not clickable). */
  remoteDisabled: boolean;
}

interface FlagMarker {
  hunkIndex: number;
  /** 0-based line of the flag in this pane. */
  line: number;
  decision: SideDecision;
  disabled: boolean;
}

interface PaneProps {
  tone: RefTone;
  title: string;
  subtitle: string;
  content: string | null;
  missingText: string;
  language: string;
  /** 0-based line ranges that differ from the other sides (highlighted). */
  ranges: LineRange[];
  /** Conflict flags to render in the gutter margin (Local / Remote only). */
  flags: FlagMarker[];
  /** Reserve two glyph-margin lanes (Accept + Ignore) so all panes align. */
  reserveTwoLanes: boolean;
  onSetDecision?(hunkIndex: number, side: 'local' | 'remote', action: 'accept' | 'ignore'): void;
  onEditorMount(tone: RefTone, editor: monaco.editor.IStandaloneCodeEditor): void;
}

function ReferencePane({
  tone,
  title,
  subtitle,
  content,
  missingText,
  language,
  ranges,
  flags,
  reserveTwoLanes,
  onSetDecision,
  onEditorMount,
}: PaneProps) {
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const decorationsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const rangesRef = useRef(ranges);
  rangesRef.current = ranges;
  const flagsRef = useRef(flags);
  flagsRef.current = flags;
  const reserveTwoLanesRef = useRef(reserveTwoLanes);
  reserveTwoLanesRef.current = reserveTwoLanes;
  const onSetDecisionRef = useRef(onSetDecision);
  onSetDecisionRef.current = onSetDecision;

  const applyDecorations = useCallback(() => {
    const collection = decorationsRef.current;
    const editor = editorRef.current;
    if (!collection || !editor || !editor.getModel()) return;

    const stickiness = monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges;

    const decorations: monaco.editor.IModelDeltaDecoration[] = rangesRef.current.map((range) => ({
      range: new monaco.Range(range.startLine + 1, 1, range.endLine + 1, 1),
      options: {
        isWholeLine: true,
        className: `ref-changed ref-changed-${tone}`,
        linesDecorationsClassName: `ref-gutter ref-gutter-${tone}`,
        stickiness,
      },
    }));

    // Keep two glyph lanes reserved on every pane while conflicts exist, so
    // the code columns of Local / Base / Remote stay vertically aligned.
    if (reserveTwoLanesRef.current) {
      for (const lane of [monaco.editor.GlyphMarginLane.Left, monaco.editor.GlyphMarginLane.Center]) {
        decorations.push({
          range: new monaco.Range(1, 1, 1, 1),
          options: {
            glyphMarginClassName: 'ref-flag-spacer',
            glyphMargin: { position: lane },
            stickiness,
          },
        });
      }
    }

    if (tone !== 'base') {
      const sideLabel = tone === 'local' ? 'Local' : 'Remote';
      for (const flag of flagsRef.current) {
        const lineRange = new monaco.Range(flag.line + 1, 1, flag.line + 1, 1);
        const acceptActive = !flag.disabled && flag.decision === 'accept';
        const ignoreActive = !flag.disabled && flag.decision === 'ignore';
        const disabledClass = flag.disabled ? ' ref-flag-disabled' : '';

        const acceptHover = flag.disabled
          ? `${sideLabel} side has no content here — nothing to accept.`
          : acceptActive
            ? `${sideLabel}: accepted. Click to undo.`
            : `Accept the ${sideLabel} side.`;
        const ignoreHover = flag.disabled
          ? `${sideLabel} side has no content here (already ignored).`
          : ignoreActive
            ? `${sideLabel}: ignored. Click to undo.`
            : `Ignore the ${sideLabel} side.`;

        decorations.push({
          range: lineRange,
          options: {
            glyphMarginClassName: `ref-flag ref-flag-accept ref-flag-${tone}${acceptActive ? ' ref-flag-on' : ''}${disabledClass}`,
            glyphMargin: { position: monaco.editor.GlyphMarginLane.Left },
            glyphMarginHoverMessage: { value: acceptHover },
            stickiness,
          },
        });
        decorations.push({
          range: lineRange,
          options: {
            glyphMarginClassName: `ref-flag ref-flag-ignore${ignoreActive ? ' ref-flag-on' : ''}${disabledClass}`,
            glyphMargin: { position: monaco.editor.GlyphMarginLane.Center },
            glyphMarginHoverMessage: { value: ignoreHover },
            stickiness,
          },
        });
      }
    }

    collection.set(decorations);
  }, [tone]);

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
    decorationsRef.current = editor.createDecorationsCollection([]);
    applyDecorations();
    onEditorMount(tone, editor);

    const mouseSub = editor.onMouseDown((event) => {
      if (tone === 'base') return;
      const setDecision = onSetDecisionRef.current;
      if (!setDecision) return;
      if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
      const lineNumber = event.target.position?.lineNumber;
      if (!lineNumber) return;
      const lane = event.target.detail.glyphMarginLane;
      let action: 'accept' | 'ignore';
      if (lane === monaco.editor.GlyphMarginLane.Left) action = 'accept';
      else if (lane === monaco.editor.GlyphMarginLane.Center) action = 'ignore';
      else return;
      const line = lineNumber - 1;
      const flag = flagsRef.current.find((candidate) => candidate.line === line);
      if (!flag || flag.disabled) return;
      event.event.preventDefault();
      event.event.stopPropagation();
      setDecision(flag.hunkIndex, tone, action);
    });

    const disposeSub = editor.onDidDispose(() => {
      mouseSub.dispose();
      disposeSub.dispose();
      if (editorRef.current === editor) {
        editorRef.current = null;
        decorationsRef.current = null;
      }
    });
  };

  useEffect(() => {
    applyDecorations();
  }, [ranges, flags, reserveTwoLanes, applyDecorations]);

  return (
    <section className="ref-pane" aria-label={title}>
      <div className={`pane-head ${tone}`}>
        <span className="dot" />
        <span>{title}</span>
        <span className="label-tail">{subtitle}</span>
      </div>
      <div className="pane-body">
        {content === null ? (
          <div className="pane-empty">
            <strong>{missingText}</strong>
            <span>No content for this side.</span>
          </div>
        ) : (
          <Editor
            height="100%"
            width="100%"
            language={language}
            theme="gc-dark"
            value={content}
            options={REFERENCE_OPTIONS}
            onMount={handleMount}
          />
        )}
      </div>
    </section>
  );
}

interface Props {
  data: ConflictFileData;
  language?: string;
  /** Remaining conflict blocks, with their anchor lines and per-side decisions. */
  conflicts?: ConflictFlag[];
  /** Called when a Local/Remote gutter Accept or Ignore button is clicked. */
  onSetDecision?(hunkIndex: number, side: 'local' | 'remote', action: 'accept' | 'ignore'): void;
}

export interface RefLines {
  local: number;
  base: number;
  remote: number;
}

export interface ReferencePanesHandle {
  /**
   * Center each pane on the given 0-based line of its file. A negative line
   * leaves that pane where it is, and calls made before Monaco has mounted are
   * applied as soon as each editor comes up.
   */
  revealLines(lines: RefLines): void;
}

const TONES: readonly RefTone[] = ['local', 'base', 'remote'];
const NO_REVEAL: RefLines = { local: -1, base: -1, remote: -1 };

export const ReferencePanes = forwardRef<ReferencePanesHandle, Props>(function ReferencePanes(
  { data, language, conflicts = [], onSetDecision },
  ref,
) {
  const lang = language ?? languageForPath(data.path);
  const reserveTwoLanes = conflicts.length > 0;

  const highlights = useMemo(
    () => computeReferenceHighlights({ base: data.base, local: data.local, remote: data.remote }),
    [data.base, data.local, data.remote],
  );

  const localFlags = useMemo<FlagMarker[]>(
    () =>
      conflicts
        .filter((flag) => flag.localLine >= 0)
        .map((flag) => ({
          hunkIndex: flag.hunkIndex,
          line: flag.localLine,
          decision: flag.local,
          disabled: flag.localDisabled,
        })),
    [conflicts],
  );

  const remoteFlags = useMemo<FlagMarker[]>(
    () =>
      conflicts
        .filter((flag) => flag.remoteLine >= 0)
        .map((flag) => ({
          hunkIndex: flag.hunkIndex,
          line: flag.remoteLine,
          decision: flag.remote,
          disabled: flag.remoteDisabled,
        })),
    [conflicts],
  );

  const editorsRef = useRef<Record<RefTone, monaco.editor.IStandaloneCodeEditor | null>>({
    local: null,
    base: null,
    remote: null,
  });
  // Scroll positions we set programmatically on the other panes, so their
  // scroll events echo back without re-syncing.
  const programmaticRef = useRef(
    new WeakMap<monaco.editor.IStandaloneCodeEditor, { top: number; left: number }>(),
  );
  // While the panes are being centered on a conflict independently, scroll
  // events must not be propagated to the other panes.
  const syncLockRef = useRef(false);
  const syncLockTimerRef = useRef<number | null>(null);
  const pendingRevealRef = useRef<RefLines>(NO_REVEAL);

  const applyPendingReveal = useCallback(() => {
    const lines = pendingRevealRef.current;
    let revealed = false;

    for (const tone of TONES) {
      const editor = editorsRef.current[tone];
      const line = lines[tone];
      const model = editor?.getModel();
      if (!editor || !model || line < 0) continue;

      if (!revealed) {
        syncLockRef.current = true;
        if (syncLockTimerRef.current !== null) window.clearTimeout(syncLockTimerRef.current);
        revealed = true;
      }
      const clamped = Math.min(line, model.getLineCount() - 1);
      editor.revealLineInCenter(clamped + 1, monaco.editor.ScrollType.Immediate);
    }

    if (revealed) {
      syncLockTimerRef.current = window.setTimeout(() => {
        syncLockRef.current = false;
        syncLockTimerRef.current = null;
      }, 0);
    }
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      revealLines(lines) {
        pendingRevealRef.current = lines;
        applyPendingReveal();
      },
    }),
    [applyPendingReveal],
  );

  const handleEditorMount = useCallback(
    (tone: RefTone, editor: monaco.editor.IStandaloneCodeEditor) => {
      editorsRef.current[tone] = editor;

      // A conflict jump may have been requested before Monaco finished loading.
      applyPendingReveal();

      const scrollSub = editor.onDidScrollChange(() => {
        if (syncLockRef.current) return;
        const top = editor.getScrollTop();
        const left = editor.getScrollLeft();

        const expected = programmaticRef.current.get(editor);
        if (expected && expected.top === top && expected.left === left) {
          programmaticRef.current.delete(editor);
          return;
        }

        for (const otherTone of TONES) {
          if (otherTone === tone) continue;
          const other = editorsRef.current[otherTone];
          if (!other) continue;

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
            // Read back the clamped values so the echo event is recognised.
            programmaticRef.current.set(other, {
              top: other.getScrollTop(),
              left: other.getScrollLeft(),
            });
          }
        }
      });

      editor.onDidDispose(() => {
        scrollSub.dispose();
        if (editorsRef.current[tone] === editor) editorsRef.current[tone] = null;
      });
    },
    [applyPendingReveal],
  );

  return (
    <div className="refs">
      <ReferencePane
        tone="local"
        title="Local"
        subtitle="ours · HEAD"
        content={data.local}
        missingText="Deleted by us"
        language={lang}
        ranges={highlights.local}
        flags={localFlags}
        reserveTwoLanes={reserveTwoLanes}
        onSetDecision={onSetDecision}
        onEditorMount={handleEditorMount}
      />
      <ReferencePane
        tone="base"
        title="Base"
        subtitle="common ancestor"
        content={data.base}
        missingText="No common base"
        language={lang}
        ranges={highlights.base}
        flags={[]}
        reserveTwoLanes={reserveTwoLanes}
        onEditorMount={handleEditorMount}
      />
      <ReferencePane
        tone="remote"
        title="Remote"
        subtitle="theirs · incoming"
        content={data.remote}
        missingText="Deleted by them"
        language={lang}
        ranges={highlights.remote}
        flags={remoteFlags}
        reserveTwoLanes={reserveTwoLanes}
        onSetDecision={onSetDecision}
        onEditorMount={handleEditorMount}
      />
    </div>
  );
});

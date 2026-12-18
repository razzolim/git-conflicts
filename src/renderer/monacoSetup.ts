import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';
// Monaco 0.58 exposes worker modules through the package exports map
// ("./*" -> "./esm/vs/*.js"), so import them without the esm/vs prefix.
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';

// Use the locally bundled Monaco instance: no CDN, works offline inside the packaged app.
(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_workerId: string, label: string): Worker {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

loader.config({ monaco });

monaco.editor.defineTheme('gc-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#1e1f22',
    'editor.foreground': '#dfe1e5',
    'editor.lineHighlightBackground': '#26282b',
    'editor.lineHighlightBorder': '#00000000',
    'editorLineNumber.foreground': '#5a5d63',
    'editorLineNumber.activeForeground': '#a8adb5',
    'editorGutter.background': '#1e1f22',
    'editor.selectionBackground': '#2f4a7a',
    'editorIndentGuide.background1': '#2f3136',
    'editorIndentGuide.activeBackground1': '#4a4d53',
    'editorWidget.background': '#2b2d30',
    'editorWidget.border': '#393b40',
    'focusBorder': '#3574f0',
  },
});

export { monaco };

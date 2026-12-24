import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import {
  bracketMatching,
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from '@codemirror/language';
import { julia } from '@codemirror/legacy-modes/mode/julia';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { verilog } from '@codemirror/legacy-modes/mode/verilog';
import { type Diagnostic, lintGutter, setDiagnostics } from '@codemirror/lint';
import { EditorState as CMEditorState, Compartment, type Extension, Prec } from '@codemirror/state';
import {
  placeholder as cmPlaceholder,
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import {
  continueMarkdownList,
  type EditorEdit,
  type EditorState,
  handleBackspacePair,
  handleNewline,
  handlePairKey,
  indentSelection,
  wrapInline,
} from '../lib/editorAssist';
import type { CellKind } from '../types';

/** What the rest of the app may ask a mounted editor to do. */
export interface EditorHandle {
  focus: () => void;
  setSelectionRange: (start: number, end: number) => void;
  /** Scroll so `line` (1-based) is near the top of the editor. */
  scrollToLine: (line: number) => void;
  scrollIntoView: (options?: ScrollIntoViewOptions) => void;
  getElement: () => HTMLElement | null;
}

export interface EditorDiagnostic {
  line: number;
  column: number;
  message: string;
  severity: 'error' | 'warning' | 'info';
}

interface CodeEditorProps {
  value: string;
  kind: CellKind;
  placeholderText: string;
  ariaLabel: string;
  /** Compiler diagnostics drawn as inline markers and gutter dots. */
  diagnostics?: EditorDiagnostic[];
  onChange: (value: string) => void;
  onFocusCell: () => void;
  /** Shift/Cmd+Enter: run or compile the cell. */
  onSubmit: () => void;
  /** Escape: leave the editor for the rendered pane. */
  onEscape: () => void;
  /** Alt+Enter: toggle between source and output. */
  onToggleView?: () => void;
}

/** Tau's syntax colors, drawn from the theme tokens so both themes work. */
const tauHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--syntax-keyword)' },
  { tag: [tags.string, tags.regexp, tags.special(tags.string)], color: 'var(--syntax-string)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--syntax-number)' },
  {
    tag: [tags.lineComment, tags.blockComment, tags.comment],
    color: 'var(--syntax-comment)',
    fontStyle: 'italic',
  },
  {
    tag: [tags.function(tags.variableName), tags.definition(tags.function(tags.variableName))],
    color: 'var(--syntax-function)',
  },
  { tag: [tags.typeName, tags.className, tags.tagName], color: 'var(--syntax-type)' },
  { tag: [tags.propertyName, tags.variableName], color: 'var(--syntax-variable)' },
  { tag: tags.heading, color: 'var(--text-strong)', fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.link, color: 'var(--accent-ink)', textDecoration: 'underline' },
  { tag: tags.invalid, color: '#d66' },
]);

/** Language support per cell kind; unknown kinds get plain text. */
function languageFor(kind: CellKind): Extension {
  switch (kind) {
    case 'markdown':
      return markdown();
    case 'python':
    case 'sage':
      return python();
    case 'latex':
      return StreamLanguage.define(stex);
    case 'verilog':
      return StreamLanguage.define(verilog);
    case 'oscar':
      return StreamLanguage.define(julia);
    default:
      return [];
  }
}

function toEditorState(view: EditorView): EditorState {
  const selection = view.state.selection.main;
  return { value: view.state.doc.toString(), start: selection.from, end: selection.to };
}

/**
 * Apply a full-value edit as a minimal change so CodeMirror's history keeps
 * sensible undo steps, then restore the requested selection.
 */
function dispatchEdit(view: EditorView, edit: EditorEdit): boolean {
  const current = view.state.doc.toString();
  const next = edit.value;
  let prefix = 0;
  while (prefix < current.length && prefix < next.length && current[prefix] === next[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < current.length - prefix &&
    suffix < next.length - prefix &&
    current[current.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  view.dispatch({
    changes: {
      from: prefix,
      to: current.length - suffix,
      insert: next.slice(prefix, next.length - suffix),
    },
    selection: { anchor: edit.start, head: edit.end },
    scrollIntoView: true,
  });
  return true;
}

/**
 * CodeMirror 6 editor with line numbers, syntax highlighting, bracket
 * matching, and Tau's own editing assists (pairing, list continuation,
 * indentation) layered on top of the standard keymap.
 */
export const CodeEditor = forwardRef<EditorHandle, CodeEditorProps>(function CodeEditor(
  {
    value,
    kind,
    placeholderText,
    ariaLabel,
    diagnostics,
    onChange,
    onFocusCell,
    onSubmit,
    onEscape,
    onToggleView,
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageCompartment = useRef(new Compartment());
  const placeholderCompartment = useRef(new Compartment());
  const ariaCompartment = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onFocusCellRef = useRef(onFocusCell);
  const onSubmitRef = useRef(onSubmit);
  const onEscapeRef = useRef(onEscape);
  const onToggleViewRef = useRef(onToggleView);
  const kindRef = useRef(kind);
  onChangeRef.current = onChange;
  onFocusCellRef.current = onFocusCell;
  onSubmitRef.current = onSubmit;
  onEscapeRef.current = onEscape;
  onToggleViewRef.current = onToggleView;
  kindRef.current = kind;

  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    setSelectionRange: (start, end) => {
      const view = viewRef.current;
      if (!view) return;
      const length = view.state.doc.length;
      view.dispatch({
        selection: {
          anchor: Math.min(Math.max(start, 0), length),
          head: Math.min(Math.max(end, 0), length),
        },
        scrollIntoView: true,
      });
    },
    scrollToLine: (line) => {
      const view = viewRef.current;
      if (!view) return;
      const clamped = Math.min(Math.max(line, 1), view.state.doc.lines);
      const info = view.state.doc.line(clamped);
      view.dispatch({
        effects: EditorView.scrollIntoView(info.from, { y: 'start', yMargin: 48 }),
      });
    },
    scrollIntoView: (options) => viewRef.current?.dom.scrollIntoView(options),
    getElement: () => viewRef.current?.dom ?? null,
  }));

  // Create the view once; props that change are reconfigured below.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the view is created once; changing props are reconfigured by the effects below.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const assistKeymap = keymap.of([
      {
        key: 'Tab',
        run: (view) => {
          const edit = indentSelection(toEditorState(view));
          return edit ? dispatchEdit(view, edit) : false;
        },
        shift: (view) => {
          const edit = indentSelection(toEditorState(view), true);
          return edit ? dispatchEdit(view, edit) : false;
        },
      },
      {
        key: 'Enter',
        run: (view) => {
          const state = toEditorState(view);
          const edit =
            kindRef.current === 'markdown' || kindRef.current === 'text'
              ? (continueMarkdownList(state) ?? handleNewline(state, kindRef.current))
              : handleNewline(state, kindRef.current);
          return edit ? dispatchEdit(view, edit) : false;
        },
      },
      {
        key: 'Backspace',
        run: (view) => {
          const edit = handleBackspacePair(toEditorState(view));
          return edit ? dispatchEdit(view, edit) : false;
        },
      },
      {
        key: 'Mod-b',
        run: (view) => {
          if (kindRef.current !== 'markdown') return false;
          return dispatchEdit(view, wrapInline(toEditorState(view), '**'));
        },
      },
      {
        key: 'Mod-i',
        run: (view) => {
          if (kindRef.current !== 'markdown') return false;
          return dispatchEdit(view, wrapInline(toEditorState(view), '*'));
        },
      },
      {
        key: 'Mod-Enter',
        run: () => {
          onSubmitRef.current();
          return true;
        },
      },
      {
        key: 'Shift-Enter',
        run: () => {
          onSubmitRef.current();
          return true;
        },
      },
      {
        key: 'Escape',
        run: (view) => {
          view.contentDOM.blur();
          onEscapeRef.current();
          return true;
        },
      },
      {
        any: (view, event) => {
          if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
          const key = event.key;
          if (key.length !== 1) return false;
          const edit = handlePairKey(toEditorState(view), key);
          return edit ? dispatchEdit(view, edit) : false;
        },
      },
    ]);

    const view = new EditorView({
      parent: host,
      state: CMEditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          history(),
          drawSelection(),
          highlightActiveLine(),
          bracketMatching(),
          lintGutter(),
          syntaxHighlighting(tauHighlightStyle),
          EditorView.lineWrapping,
          Prec.highest(assistKeymap),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          languageCompartment.current.of(languageFor(kind)),
          placeholderCompartment.current.of(cmPlaceholder(placeholderText)),
          ariaCompartment.current.of(EditorView.contentAttributes.of({ 'aria-label': ariaLabel })),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            onChangeRef.current(update.state.doc.toString());
          }),
          EditorView.domEventHandlers({
            focus: () => {
              onFocusCellRef.current();
              return false;
            },
          }),
          EditorView.theme({
            '&': { backgroundColor: 'transparent' },
            '.cm-content': { padding: '19px 20px' },
            '.cm-gutters': {
              backgroundColor: 'transparent',
              border: 'none',
              paddingLeft: '6px',
              color: 'var(--text-hint)',
            },
            '.cm-activeLine': { backgroundColor: 'transparent' },
            '.cm-activeLineGutter': { backgroundColor: 'transparent' },
            '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent-ink)' },
            '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
              backgroundColor: 'var(--bg-selected)',
            },
            '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
              backgroundColor: 'var(--bg-head-nested)',
              outline: '1px solid var(--border-on)',
            },
            '&.cm-focused': { outline: 'none' },
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // Push external changes (undo, replace-all, template load) into the editor.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value === current) return;
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }, [value]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: languageCompartment.current.reconfigure(languageFor(kind)),
    });
  }, [kind]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: placeholderCompartment.current.reconfigure(cmPlaceholder(placeholderText)),
    });
  }, [placeholderText]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: ariaCompartment.current.reconfigure(
        EditorView.contentAttributes.of({ 'aria-label': ariaLabel }),
      ),
    });
  }, [ariaLabel]);

  // Lean diagnostics become inline markers with gutter dots.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const mapped: Diagnostic[] = (diagnostics ?? []).map((diagnostic) => {
      const lineNumber = Math.min(Math.max(diagnostic.line, 1), view.state.doc.lines);
      const line = view.state.doc.line(lineNumber);
      const from = Math.min(line.from + Math.max(diagnostic.column - 1, 0), line.to);
      const to = Math.min(Math.max(from + 1, line.from), line.to);
      return {
        from,
        to,
        severity: diagnostic.severity,
        message: diagnostic.message,
      };
    });
    view.dispatch(setDiagnostics(view.state, mapped));
  }, [diagnostics]);

  return <div ref={hostRef} className={`code-editor-cm ${kind}`} />;
});

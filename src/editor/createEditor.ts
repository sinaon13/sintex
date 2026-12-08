import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import {
  Compartment,
  EditorState,
  Extension,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  ViewPlugin,
  ViewUpdate,
} from "@codemirror/view";
import { bidiExtension, lineBidiStateField } from "./bidi";
import { richPreviewExtension } from "./richPreview";
import { autoLrFacet, seamlessLrExtension } from "./seamlessLr";
import { zwnjIndicatorExtension, zwnjKeymap } from "./zwnj";

export type EditorMode = "rich" | "code";

export interface SinTeXEditorConfig {
  parent: HTMLElement;
  initialDoc: string;
  initialMode: EditorMode;
  initialDarkTheme: boolean;
  autoLr: boolean;
  showZwnj: boolean;
  getTexFilePath: () => string | null;
  onDocChange: (doc: string) => void;
  onCtrlClickLine: (line: number, column: number) => void;
  onOpenDocInfo: () => void;
  onSwitchToCode: () => void;
}

export interface SinTeXEditorHandle {
  view: EditorView;
  setMode: (mode: EditorMode) => void;
  setDarkTheme: (isDark: boolean) => void;
  setAutoLr: (enabled: boolean) => void;
  setShowZwnj: (visible: boolean) => void;
  setDocument: (text: string) => void;
  getDocument: () => string;
  jumpToLine: (lineNumber: number, flash?: boolean) => void;
}

// Flash highlight effect for SyncTeX reverse-sync / error clicks
const setFlashLineEffect = StateEffect.define<number | null>();

const flashLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setFlashLineEffect)) {
        if (eff.value === null || eff.value < 1 || eff.value > tr.state.doc.lines) {
          return Decoration.none;
        }
        const line = tr.state.doc.line(eff.value);
        return Decoration.set([
          Decoration.line({ class: "cm-sync-flash-line" }).range(line.from),
        ]);
      }
    }
    return tr.docChanged ? decos.map(tr.changes) : decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// Lightweight LaTeX syntax coloring for Code mode (zero heavy Lezer grammar overhead).
// On RTL lines, skip adding sub-marks inside Bidi-isolated LTR islands (\lr{}, \Cli{}, $...$)
// so CodeMirror never splits a single <span dir="ltr"> island into multiple RTL-ordered siblings.
function buildCodeHighlightDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const bidiInfos = view.state.field(lineBidiStateField, false);
  for (const { from, to } of view.visibleRanges) {
    const startLine = view.state.doc.lineAt(from).number;
    const endLine = view.state.doc.lineAt(to).number;
    for (let ln = startLine; ln <= endLine; ln++) {
      const line = view.state.doc.line(ln);
      const isRtlLine = bidiInfos?.[ln - 1]?.dir === "rtl";
      const text = line.text;
      let i = 0;
      while (i < text.length) {
        const ch = text[i];
        if (ch === "%" && (i === 0 || text[i - 1] !== "\\")) {
          builder.add(
            line.from + i,
            line.to,
            Decoration.mark({ class: "cm-tex-comment" })
          );
          break;
        }
        if (ch === "$" && (i === 0 || text[i - 1] !== "\\")) {
          const dbl = text[i + 1] === "$";
          const delimLen = dbl ? 2 : 1;
          let j = i + delimLen;
          while (j < text.length) {
            if (text[j] === "$" && text[j - 1] !== "\\") {
              if (!dbl || text[j + 1] === "$") {
                if (!isRtlLine) {
                  builder.add(
                    line.from + i,
                    line.from + j + delimLen,
                    Decoration.mark({ class: "cm-tex-math" })
                  );
                }
                i = j + delimLen;
                break;
              }
            }
            j++;
          }
          if (j >= text.length) i++;
          continue;
        }
        if (ch === "\\") {
          // On RTL lines, skip over \lr{...}, \Cli{...}, \texttt{...}, \ref{...} as atomic islands
          if (isRtlLine) {
            const islandMatch = text
              .slice(i)
              .match(/^\\(?:lr|Cli|texttt|ref|pageref|eqref|label|cite|url|href|hyperlink|hyperref)\*?(?:\[[^\]]*\])?\{/);
            if (islandMatch) {
              const openIdx = i + islandMatch[0].length - 1;
              let depth = 0;
              let endIdx = -1;
              for (let k = openIdx; k < text.length; k++) {
                if (text[k] === "\\" && k + 1 < text.length) {
                  k++;
                  continue;
                }
                if (text[k] === "{") depth++;
                else if (text[k] === "}") {
                  depth--;
                  if (depth === 0) {
                    endIdx = k;
                    break;
                  }
                }
              }
              if (endIdx !== -1) {
                i = endIdx + 1;
                continue;
              }
            }
          }

          const m = text.slice(i).match(/^\\[a-zA-Z@]+\*?/);
          if (m) {
            const cls =
              m[0] === "\\begin" || m[0] === "\\end"
                ? "cm-tex-env-cmd"
                : m[0] === "\\lr"
                  ? "cm-tex-lr-cmd"
                  : "cm-tex-cmd";
            if (!isRtlLine) {
              builder.add(
                line.from + i,
                line.from + i + m[0].length,
                Decoration.mark({ class: cls })
              );
            }
            i += m[0].length;
            continue;
          }
        }
        if (!isRtlLine && (ch === "{" || ch === "}")) {
          builder.add(
            line.from + i,
            line.from + i + 1,
            Decoration.mark({ class: "cm-tex-brace" })
          );
        }
        i++;
      }
    }
  }
  return builder.finish();
}

const codeHighlightExtension: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildCodeHighlightDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildCodeHighlightDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);

const baseEditorTheme = EditorView.theme({
  ".cm-cursor, .cm-dropCursor": { borderLeft: "2px solid var(--accent)" },
  ".cm-selectionBackground": { backgroundColor: "var(--selection-bg)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
    backgroundColor: "var(--selection-bg)",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--selection-match-bg)" },
});

export function createSinTeXEditor(cfg: SinTeXEditorConfig): SinTeXEditorHandle {
  const modeCompartment = new Compartment();
  const darkThemeCompartment = new Compartment();
  const historyCompartment = new Compartment();
  const autoLrCompartment = new Compartment();
  const zwnjCompartment = new Compartment();
  let currentMode: EditorMode = cfg.initialMode;

  const buildModeExtensions = (mode: EditorMode): Extension => {
    if (mode === "rich") {
      return [
        bidiExtension(true),
        seamlessLrExtension(),
        richPreviewExtension({
          getTexFilePath: cfg.getTexFilePath,
          onOpenDocInfo: cfg.onOpenDocInfo,
          onSwitchToCode: cfg.onSwitchToCode,
        }),
        EditorView.editorAttributes.of({ class: "cm-mode-rich" }),
      ];
    }
    return [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      bidiExtension(false),
      codeHighlightExtension,
      EditorView.editorAttributes.of({ class: "cm-mode-code" }),
    ];
  };

  let suppressOnChange = false;
  let flashTimer: number | null = null;

  const ctrlClickHandler = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos === null) return false;
      const line = view.state.doc.lineAt(pos);
      const col = Math.max(0, pos - line.from);
      event.preventDefault();
      cfg.onCtrlClickLine(line.number, col);
      return true;
    },
  });

  const findInitialCursorPos = (docText: string): number => {
    const idx = docText.indexOf("\\begin{document}");
    if (idx === -1) return 0;
    const afterLine = docText.indexOf("\n", idx);
    if (afterLine === -1) return 0;
    let pos = afterLine + 1;
    // Skip blank lines and initial structural/title lines so headings render cleanly on open
    while (pos < docText.length) {
      const nextNl = docText.indexOf("\n", pos);
      const lineEnd = nextNl === -1 ? docText.length : nextNl;
      const trimmed = docText.slice(pos, lineEnd).trim();
      if (
        trimmed === "" ||
        /^\\(?:section|subsection|Question|MakeHumanTitlePage|MakeProjectTitle|pagenumbering|setcounter|pagestyle|clearpage|newpage|Needspace)/.test(
          trimmed
        )
      ) {
        if (nextNl === -1) break;
        pos = nextNl + 1;
        continue;
      }
      break;
    }
    return pos;
  };

  const state = EditorState.create({
    doc: cfg.initialDoc,
    selection: { anchor: findInitialCursorPos(cfg.initialDoc) },
    extensions: [
      historyCompartment.of(history()),
      drawSelection(),
      highlightSelectionMatches(),
      EditorView.lineWrapping,
      EditorView.perLineTextDirection.of(true),
      darkThemeCompartment.of(EditorView.darkTheme.of(cfg.initialDarkTheme)),
      baseEditorTheme,
      lineBidiStateField,
      flashLineField,
      autoLrCompartment.of(autoLrFacet.of(cfg.autoLr)),
      zwnjCompartment.of(zwnjIndicatorExtension(cfg.showZwnj)),
      modeCompartment.of(buildModeExtensions(cfg.initialMode)),
      zwnjKeymap,
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      ctrlClickHandler,
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !suppressOnChange) {
          cfg.onDocChange(update.state.doc.toString());
        }
      }),
    ],
  });

  const view = new EditorView({ state, parent: cfg.parent });

  return {
    view,
    setMode(mode: EditorMode) {
      currentMode = mode;
      view.dispatch({
        effects: modeCompartment.reconfigure(buildModeExtensions(mode)),
      });
    },
    setDarkTheme(isDark: boolean) {
      view.dispatch({
        effects: darkThemeCompartment.reconfigure(EditorView.darkTheme.of(isDark)),
      });
    },
    setAutoLr(enabled: boolean) {
      view.dispatch({
        effects: autoLrCompartment.reconfigure(autoLrFacet.of(enabled)),
      });
    },
    setShowZwnj(visible: boolean) {
      view.dispatch({
        effects: zwnjCompartment.reconfigure(zwnjIndicatorExtension(visible)),
      });
    },
    setDocument(text: string) {
      suppressOnChange = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: findInitialCursorPos(text) },
        effects: historyCompartment.reconfigure([]),
      });
      view.dispatch({
        effects: historyCompartment.reconfigure(history()),
      });
      suppressOnChange = false;
    },
    getDocument() {
      return view.state.doc.toString();
    },
    jumpToLine(lineNumber: number, flash = true) {
      const clamped = Math.max(1, Math.min(lineNumber, view.state.doc.lines));
      if (currentMode === "rich") {
        const infos = view.state.field(lineBidiStateField, false);
        if (infos?.[clamped - 1]?.zone === "preamble") {
          cfg.onSwitchToCode();
        }
      }
      const line = view.state.doc.line(clamped);
      view.dispatch({
        selection: { anchor: line.from },
        effects: [
          EditorView.scrollIntoView(line.from, { y: "center" }),
          ...(flash ? [setFlashLineEffect.of(clamped)] : []),
        ],
      });
      view.focus();
      if (flash) {
        if (flashTimer !== null) window.clearTimeout(flashTimer);
        flashTimer = window.setTimeout(() => {
          view.dispatch({ effects: setFlashLineEffect.of(null) });
        }, 1800);
      }
    },
  };
}

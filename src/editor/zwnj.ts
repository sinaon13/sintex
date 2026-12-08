import { Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, keymap, ViewPlugin, ViewUpdate } from "@codemirror/view";

export const ZWNJ = "\u200c";

export function insertZwnj(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: ZWNJ },
    selection: { anchor: from + 1 },
    userEvent: "input.type",
  });
  return true;
}

export const zwnjKeymap: Extension = keymap.of([
  { key: "Shift-Space", run: insertZwnj },
  { key: "Ctrl-Shift-2", run: insertZwnj },
  { key: "Ctrl-@", run: insertZwnj },
]);

function buildZwnjDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    for (let i = 0; i < text.length; i++) {
      if (text[i] === ZWNJ) {
        builder.add(
          from + i,
          from + i + 1,
          Decoration.mark({
            class: "cm-zwnj-mark",
            attributes: { title: "نیم‌فاصله (ZWNJ)" },
          })
        );
      }
    }
  }
  return builder.finish();
}

export function zwnjIndicatorExtension(visible: boolean): Extension {
  if (!visible) return [];
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildZwnjDecorations(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = buildZwnjDecorations(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations }
  );
}

import { EditorState, TransactionSpec } from "@codemirror/state";
import { Direction, EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { bidiExtension, lineBidiStateField } from "../src/editor/bidi";
import { applyHeading, insertInlineMath } from "../src/editor/latexActions";
import { richPreviewExtension } from "../src/editor/richPreview";
import { autoLrFacet, seamlessLrExtension } from "../src/editor/seamlessLr";

function createRichState(doc: string, anchor = 0): EditorState {
  return EditorState.create({
    doc,
    selection: { anchor },
    extensions: [
      lineBidiStateField,
      autoLrFacet.of(true),
      bidiExtension(true),
      seamlessLrExtension(),
      richPreviewExtension({
        getTexFilePath: () => null,
        onOpenDocInfo: () => {},
        onSwitchToCode: () => {},
      }),
    ],
  });
}

function collectDecorations(state: EditorState) {
  const ranges: Array<{ from: number; to: number; spec: Record<string, unknown> }> = [];
  for (const source of state.facet(EditorView.decorations)) {
    if (typeof source === "function") continue;
    const iter = source.iter();
    while (iter.value) {
      ranges.push({
        from: iter.from,
        to: iter.to,
        spec: iter.value.spec as Record<string, unknown>,
      });
      iter.next();
    }
  }
  return ranges;
}

function collectIsolates(state: EditorState) {
  const ranges: Array<{ from: number; to: number; bidiIsolate?: Direction | null }> = [];
  for (const source of state.facet(EditorView.bidiIsolatedRanges)) {
    if (typeof source === "function") continue;
    const iter = source.iter();
    while (iter.value) {
      ranges.push({
        from: iter.from,
        to: iter.to,
        bidiIsolate: (iter.value.spec as { bidiIsolate?: Direction | null }).bidiIsolate,
      });
      iter.next();
    }
  }
  return ranges;
}

describe("Rich preview, Bidi isolates, and LaTeX actions", () => {
  it("enables perLineTextDirection and exposes LTR bidiIsolatedRanges without line decorations", () => {
    const doc = "متن \\lr{Test} و \\Cli{echo $PATH} است.";
    const st = createRichState(doc, 0);
    expect(st.facet(EditorView.perLineTextDirection)).toBe(true);

    const isolates = collectIsolates(st);
    expect(isolates.length).toBeGreaterThanOrEqual(2);
    for (const iso of isolates) {
      expect(iso.to).toBeGreaterThan(iso.from);
      expect(iso.bidiIsolate).toBe(Direction.LTR);
    }
  });

  it("keeps headings and \\item bullets persistently hidden when cursor is inside them", () => {
    const doc = [
      "\\documentclass{article}",
      "\\usepackage{xepersian}",
      "\\begin{document}",
      "\\section*{عنوان بخش}\\label{sec:1}",
      "\\begin{itemize}",
      "  \\item مورد اول",
      "\\end{itemize}",
      "\\end{document}",
    ].join("\n");

    const headingLine = doc.indexOf("عنوان");
    const stHeading = createRichState(doc, headingLine + 2);
    const decosH = collectDecorations(stHeading);
    // Prefix `\section*{` stays replaced even with cursor inside heading text
    const secStart = doc.indexOf("\\section*{");
    expect(decosH.some((d) => d.from === secStart && d.to === secStart + 10)).toBe(true);
    // Trailing `\label{sec:1}` stays replaced
    const labelStart = doc.indexOf("\\label{sec:1}");
    expect(decosH.some((d) => d.from === labelStart && d.to === labelStart + 13)).toBe(true);

    const itemLine = doc.indexOf("مورد اول");
    const stItem = createRichState(doc, itemLine);
    const decosI = collectDecorations(stItem);
    const itemCmdStart = doc.indexOf("\\item ");
    expect(decosI.some((d) => d.from === itemCmdStart && d.to === itemCmdStart + 6)).toBe(true);
  });

  it("uses strict cursor overlap for inline $...$ and ignores commented % \\[ display math", () => {
    const doc = [
      "\\documentclass{article}",
      "\\usepackage{xepersian}",
      "\\begin{document}",
      "مقدار $x+1$ است.",
      "% \\[ y = 2 \\]",
      "دستور \\Cli{echo $HOME} و $$z$$",
      "\\end{document}",
    ].join("\n");

    const mathStart = doc.indexOf("$x+1$");
    const mathEnd = mathStart + 5;

    // Collapsed cursor right at outer boundary does NOT expand $x+1$
    const stAtBoundary = createRichState(doc, mathStart);
    const decosBoundary = collectDecorations(stAtBoundary);
    expect(decosBoundary.some((d) => d.from === mathStart && d.to === mathEnd && d.spec.widget)).toBe(true);

    // Collapsed cursor strictly inside expands $x+1$ with .cm-math-editing isolate
    const stInside = createRichState(doc, mathStart + 1);
    const isolatesInside = collectIsolates(stInside);
    expect(isolatesInside.some((i) => i.from === mathStart && i.to === mathEnd)).toBe(true);

    // Commented `% \[ y = 2 \]` must NOT create a KaTeX widget
    const commentedStart = doc.indexOf("\\[ y = 2 \\]");
    expect(
      decosBoundary.some((d) => d.from <= commentedStart && d.to >= commentedStart + 5 && d.spec.widget)
    ).toBe(false);

    // `$HOME` inside `\Cli{echo $HOME}` and `$$z$$` must NOT create inline KaTeX widgets
    const cliLineStart = doc.indexOf("دستور");
    const cliLineEnd = doc.indexOf("\n\\end{document}");
    expect(
      decosBoundary.some((d) => d.from >= cliLineStart && d.to <= cliLineEnd && d.spec.widget)
    ).toBe(false);
  });

  it("insertInlineMath inserts $x$ with x selected on empty selection, and applyHeading swaps instead of nesting", () => {
    const makeMockView = (doc: string, from: number, to = from) => {
      let cur = EditorState.create({ doc, selection: { anchor: from, head: to } });
      return {
        get state() {
          return cur;
        },
        dispatch(...specs: readonly TransactionSpec[]) {
          cur = cur.update(...specs).state;
        },
        focus() {},
      } as unknown as EditorView;
    };

    const v1 = makeMockView("مقدار ", 6);
    insertInlineMath(v1);
    expect(v1.state.doc.toString()).toBe("مقدار $x$");
    expect(v1.state.selection.main.from).toBe(7);
    expect(v1.state.selection.main.to).toBe(8);

    const v2 = makeMockView("\\section*{مقدمه}", 12);
    applyHeading(v2, 2);
    expect(v2.state.doc.toString()).toBe("\\subsection*{مقدمه}");

    applyHeading(v2, 3);
    expect(v2.state.doc.toString()).toBe("\\subsubsection*{مقدمه}");
  });
});

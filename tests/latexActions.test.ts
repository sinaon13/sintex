import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  applyHeading,
  buildTableSnippet,
  hasPackage,
  insertFigureSnippet,
} from "../src/editor/latexActions";
import { handleRichEnter } from "../src/editor/richPreview";

/** Lightweight mock EditorView backed by real EditorState for command unit tests. */
function mockView(doc: string, anchor: number, head = anchor): {
  view: EditorView;
  getState: () => EditorState;
} {
  let state = EditorState.create({ doc, selection: { anchor, head } });
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0]) {
      state = state.update(spec).state;
    },
    focus() {},
  } as unknown as EditorView;
  return { view, getState: () => state };
}

describe("Preamble-aware insertables", () => {
  it("detects packages across comma lists and ignores commented packages", () => {
    const doc = [
      "\\documentclass{article}",
      "% \\usepackage{float}",
      "\\usepackage{amsmath,amssymb}",
      "\\usepackage[table]{xcolor}",
      "\\begin{document}",
      "\\end{document}",
    ].join("\n");

    expect(hasPackage(doc, "float")).toBe(false);
    expect(hasPackage(doc, "amsmath")).toBe(true);
    expect(hasPackage(doc, "amssymb")).toBe(true);
    expect(hasPackage(doc, "xcolor")).toBe(true);
  });

  it("inserts [!htbp] figure when float package is absent (like 7/sd/HW3) and auto-adds graphicx if missing", () => {
    const doc = [
      "\\documentclass{article}",
      "\\usepackage{xepersian}",
      "\\begin{document}",
      "متن نمونه",
      "\\end{document}",
    ].join("\n");
    const pos = doc.indexOf("متن نمونه") + "متن نمونه".length;
    const { view, getState } = mockView(doc, pos);

    insertFigureSnippet(view, "images/3x4_new.jpg");
    const out = getState().doc.toString();

    expect(out).toContain("\\begin{figure}[!htbp]");
    expect(out).not.toContain("\\begin{figure}[H]");
    expect(out.indexOf("\\usepackage{graphicx}")).toBeLessThan(out.indexOf("\\usepackage{xepersian}"));

    // Caption placeholder should be selected for instant editing
    const sel = getState().selection.main;
    expect(out.slice(sel.from, sel.to)).toBe("توضیح تصویر");
  });

  it("uses [H] figure when float package is loaded", () => {
    const doc = [
      "\\documentclass{article}",
      "\\usepackage{graphicx}",
      "\\usepackage{float}",
      "\\usepackage{xepersian}",
      "\\begin{document}",
      "",
      "\\end{document}",
    ].join("\n");
    const pos = doc.indexOf("\n\n") + 1;
    const { view, getState } = mockView(doc, pos);

    insertFigureSnippet(view, "images/fig1.png");
    const out = getState().doc.toString();
    expect(out).toContain("\\begin{figure}[H]");
    expect(out.match(/\\usepackage\{graphicx\}/g)?.length).toBe(1);
  });

  it("adapts inserted tables to document preamble packages", () => {
    const minimalDoc = "\\documentclass{article}\n\\usepackage{xepersian}\n\\begin{document}\n\\end{document}";
    const plainTable = buildTableSnippet(minimalDoc, "persian");
    expect(plainTable).toContain("\\begin{table}[!htbp]");
    expect(plainTable).toContain("\\begin{tabular}{|c|c|c|}");
    expect(plainTable).toContain("\\hline");
    expect(plainTable).not.toContain("\\toprule");
    expect(plainTable).not.toContain("\\rowcolors");
    expect(plainTable).not.toContain("tabularx");

    const richTemplateDoc = [
      "\\usepackage{float,booktabs,tabularx}",
      "\\usepackage[table]{xcolor}",
      "\\definecolor{ThemeTableHead}{HTML}{DCE6F2}",
      "\\begin{document}",
      "\\end{document}",
    ].join("\n");
    const styledTable = buildTableSnippet(richTemplateDoc, "persian");
    expect(styledTable).toContain("\\begin{table}[H]");
    expect(styledTable).toContain("\\begin{tabularx}");
    expect(styledTable).toContain("\\toprule[1pt]");
    expect(styledTable).toContain("\\rowcolors{2}{white}{ThemeRowAlt}");
  });
});

describe("Word-like headings and Rich Enter behavior", () => {
  it("applies, swaps, and toggles headings cleanly", () => {
    const { view, getState } = mockView("مقدمه", 5);
    applyHeading(view, 1);
    expect(getState().doc.toString()).toBe("\\section*{مقدمه}");

    applyHeading(view, 2);
    expect(getState().doc.toString()).toBe("\\subsection*{مقدمه}");

    applyHeading(view, 3);
    expect(getState().doc.toString()).toBe("\\subsubsection*{مقدمه}");

    // Clicking H3 again unwraps back to plain text
    applyHeading(view, 3);
    expect(getState().doc.toString()).toBe("مقدمه");
  });

  it("exits heading braces cleanly on Enter instead of splitting \\section*{}", () => {
    const doc = "\\section*{سوال ۱}\\label{sec:s1}";
    // Cursor right before `}` (at end of "سوال ۱")
    const cursorBeforeBrace = doc.indexOf("}");
    const { view, getState } = mockView(doc, cursorBeforeBrace);

    expect(handleRichEnter(view)).toBe(true);
    expect(getState().doc.toString()).toBe("\\section*{سوال ۱}\\label{sec:s1}\n");
    expect(getState().selection.main.head).toBe(doc.length + 1);
  });

  it("auto-continues non-empty \\item on Enter and exits list on empty \\item", () => {
    const doc = "\\begin{itemize}\n  \\item مورد اول\n\\end{itemize}";
    const endOfItem = doc.indexOf("مورد اول") + "مورد اول".length;
    const { view, getState } = mockView(doc, endOfItem);

    // 1. Pressing Enter on non-empty item adds next \item
    expect(handleRichEnter(view)).toBe(true);
    expect(getState().doc.toString()).toBe(
      "\\begin{itemize}\n  \\item مورد اول\n  \\item \n\\end{itemize}"
    );

    // 2. Pressing Enter again on the empty \item removes it and exits past \end{itemize}
    expect(handleRichEnter(view)).toBe(true);
    expect(getState().doc.toString()).toBe(
      "\\begin{itemize}\n  \\item مورد اول\n\\end{itemize}\n"
    );
  });
});

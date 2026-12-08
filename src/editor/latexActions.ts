import { ChangeSpec, EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { findBalancedBrace, stripInlineComment } from "./bidi";

/**
 * Check whether the document preamble loads a given LaTeX package
 * (handling comma-separated lists like `\usepackage{amsmath,amssymb}` and ignoring `%` comments).
 */
export function hasPackage(docText: string, pkgName: string): boolean {
  const beginDoc = docText.indexOf("\\begin{document}");
  const preamble = (beginDoc === -1 ? docText : docText.slice(0, beginDoc))
    .split("\n")
    .map(stripInlineComment)
    .join("\n");

  const re = /\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(preamble)) !== null) {
    const pkgs = m[1].split(",").map((p) => p.trim());
    if (pkgs.includes(pkgName)) return true;
  }
  return false;
}

function hasXcolorTableOption(docText: string): boolean {
  const beginDoc = docText.indexOf("\\begin{document}");
  const preamble = (beginDoc === -1 ? docText : docText.slice(0, beginDoc))
    .split("\n")
    .map(stripInlineComment)
    .join("\n");

  return (
    /\\usepackage\[[^\]]*\btable\b[^\]]*\]\{[^}]*\bxcolor\b[^}]*\}/.test(preamble) ||
    hasPackage(docText, "colortbl")
  );
}

/**
 * If a required package is missing from the preamble, return a surgical ChangeSpec
 * inserting `\usepackage{pkg}` immediately before `\usepackage{xepersian}` (so xepersian
 * stays the last loaded package) or before `\begin{document}`.
 */
function ensurePackageChange(docText: string, pkgName: string): ChangeSpec | null {
  if (hasPackage(docText, pkgName)) return null;
  const beginDoc = docText.indexOf("\\begin{document}");
  if (beginDoc === -1) return null;

  const preamble = docText.slice(0, beginDoc);
  const xeMatch = preamble.match(/^[^\n%]*\\usepackage(?:\[[^\]]*\])?\{xepersian\}/m);
  const insertAt = xeMatch?.index !== undefined ? xeMatch.index : beginDoc;
  return { from: insertAt, to: insertAt, insert: `\\usepackage{${pkgName}}\n` };
}

function blockPrefixForPos(docText: string, pos: number): string {
  if (pos === 0) return "";
  if (docText.slice(Math.max(0, pos - 2), pos) === "\n\n") return "";
  if (docText[pos - 1] === "\n") return "\n";
  return "\n\n";
}

export function applyHeading(view: EditorView, level: 1 | 2 | 3): void {
  const cmd = level === 1 ? "\\section*" : level === 2 ? "\\subsection*" : "\\subsubsection*";
  const { from, to } = view.state.selection.main;
  const startLine = view.state.doc.lineAt(from);
  const endLine = view.state.doc.lineAt(to);

  if (startLine.number === endLine.number) {
    const existing = startLine.text.match(/^(\s*)(\\(?:section|subsection|subsubsection)\*?)\{/);
    if (existing) {
      const cmdFrom = startLine.from + existing[1].length;
      const openBrace = existing[1].length + existing[2].length;
      const closeBrace = findBalancedBrace(startLine.text, openBrace);

      // Clicking the same heading level toggles it back to plain text (Word-like)
      if (existing[2] === cmd && closeBrace !== -1) {
        const inner = startLine.text.slice(openBrace + 1, closeBrace);
        view.dispatch({
          changes: { from: cmdFrom, to: startLine.from + closeBrace + 1, insert: inner },
          selection: EditorSelection.cursor(cmdFrom + inner.length),
          userEvent: "input",
        });
        view.focus();
        return;
      }

      // Otherwise swap heading level cleanly
      const cmdTo = cmdFrom + existing[2].length;
      const delta = cmd.length - existing[2].length;
      const mapPos = (p: number) =>
        p <= cmdFrom ? p : p < cmdTo ? cmdFrom + cmd.length : p + delta;
      view.dispatch({
        changes: { from: cmdFrom, to: cmdTo, insert: cmd },
        selection: EditorSelection.range(mapPos(from), mapPos(to)),
        userEvent: "input",
      });
      view.focus();
      return;
    }
  }

  const selected = view.state.doc.sliceString(from, to);

  if (selected.length > 0) {
    const insert = `${cmd}{${selected}}`;
    view.dispatch({
      changes: { from, to, insert },
      selection: EditorSelection.cursor(from + cmd.length + 1 + selected.length),
      userEvent: "input",
    });
  } else {
    const line = startLine;
    const trimmed = line.text.trim();
    if (trimmed.length > 0 && !trimmed.startsWith("\\")) {
      const insert = `${cmd}{${trimmed}}`;
      view.dispatch({
        changes: { from: line.from, to: line.to, insert },
        selection: EditorSelection.cursor(line.from + insert.length - 1),
        userEvent: "input",
      });
    } else {
      const placeholder = level === 1 ? "عنوان بخش" : level === 2 ? "زیربخش" : "زیرعنوان";
      const lead = trimmed.length > 0 ? "\n" : "";
      const insert = `${lead}${cmd}{${placeholder}}`;
      const targetPos = trimmed.length > 0 ? line.to : from;
      const titleStart = targetPos + lead.length + cmd.length + 1;
      view.dispatch({
        changes: { from: targetPos, to: targetPos, insert },
        selection: EditorSelection.range(titleStart, titleStart + placeholder.length),
        userEvent: "input",
      });
    }
  }
  view.focus();
}

export function toggleWrapCommand(
  view: EditorView,
  cmd: "textbf" | "textit" | "lr" | "texttt"
): void {
  const { from, to } = view.state.selection.main;
  const selected = view.state.doc.sliceString(from, to);
  const prefix = `\\${cmd}{`;

  // Unwrap if already wrapped
  if (
    from >= prefix.length &&
    view.state.doc.sliceString(from - prefix.length, from) === prefix &&
    view.state.doc.sliceString(to, to + 1) === "}"
  ) {
    view.dispatch({
      changes: [
        { from: from - prefix.length, to: from, insert: "" },
        { from: to, to: to + 1, insert: "" },
      ],
      selection: EditorSelection.range(from - prefix.length, to - prefix.length),
      userEvent: "input",
    });
    view.focus();
    return;
  }

  const insert = `${prefix}${selected}}`;
  const cursorPos = selected.length > 0 ? from + insert.length : from + prefix.length;
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(cursorPos),
    userEvent: "input",
  });
  view.focus();
}

export function insertList(view: EditorView, ordered: boolean): void {
  const env = ordered ? "enumerate" : "itemize";
  const { from, to } = view.state.selection.main;
  const docText = view.state.doc.toString();
  const selected = view.state.doc.sliceString(from, to).trim();

  let body: string;
  if (selected.length > 0) {
    body = selected
      .split("\n")
      .map((l) => `  \\item ${l.replace(/^\s*\\item\s*/, "")}`)
      .join("\n");
  } else {
    body = "  \\item ";
  }

  const lead = selected.length === 0 ? blockPrefixForPos(docText, from) : "";
  const insert = `${lead}\\begin{${env}}\n${body}\n\\end{${env}}\n`;
  const cursorPos =
    selected.length > 0
      ? from + insert.length
      : from + lead.length + `\\begin{${env}}\n  \\item `.length;

  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(cursorPos),
    userEvent: "input",
  });
  view.focus();
}

export function insertInlineMath(view: EditorView): void {
  const { from, to } = view.state.selection.main;
  const selected = view.state.doc.sliceString(from, to);
  if (selected.length === 0) {
    view.dispatch({
      changes: { from, to, insert: "$x$" },
      selection: EditorSelection.range(from + 1, from + 2),
      userEvent: "input",
    });
  } else {
    const insert = `$${selected}$`;
    view.dispatch({
      changes: { from, to, insert },
      selection: EditorSelection.cursor(from + 1 + selected.length),
      userEvent: "input",
    });
  }
  view.focus();
}

export function insertDisplayMath(view: EditorView): void {
  const { from, to } = view.state.selection.main;
  const docText = view.state.doc.toString();
  const selected = view.state.doc.sliceString(from, to).trim();
  const body = selected || "x = y";
  const lead = blockPrefixForPos(docText, from);
  const insert = `${lead}\\[\n${body}\n\\]\n`;
  const bodyStart = from + lead.length + 3;
  view.dispatch({
    changes: { from, to, insert },
    selection:
      selected.length > 0
        ? EditorSelection.cursor(bodyStart + body.length)
        : EditorSelection.range(bodyStart, bodyStart + body.length),
    userEvent: "input",
  });
  view.focus();
}

export function buildTableSnippet(docText: string, style: "persian" | "latin"): string {
  const floatOpt = hasPackage(docText, "float") ? "[H]" : "[!htbp]";
  const booktabs = hasPackage(docText, "booktabs");
  const themed = docText.includes("ThemeTableHead") && hasXcolorTableOption(docText);
  const useTabularx = style === "persian" && hasPackage(docText, "tabularx");

  const topRule = booktabs ? "\\toprule[1pt]" : "\\hline";
  const midRule = booktabs ? "\\midrule[0.6pt]" : "\\hline";
  const botRule = booktabs ? "\\bottomrule[1pt]" : "\\hline";
  const rowColors = themed ? "\\rowcolors{2}{white}{ThemeRowAlt}\n" : "";
  const headRowColor = themed ? "\\rowcolor{ThemeTableHead}\n" : "";
  const headCell = (label: string) => (themed ? `\\textcolor{ThemeNavy}{${label}}` : label);

  if (style === "latin") {
    const passCell = docText.includes("StatusGreen") ? "\\textcolor{StatusGreen}{Pass}" : "Pass";
    const failCell = docText.includes("StatusRed") ? "\\textcolor{StatusRed}{Fail}" : "Fail";
    return (
      `\\begin{table}${floatOpt}\n` +
      `\\centering\n` +
      `\\caption{عنوان جدول}\n` +
      `\\begin{latin}\n` +
      `\\small\n` +
      `${rowColors}` +
      `\\begin{tabular}{|c|c|c|}\n` +
      `${topRule}\n` +
      `${headRowColor}` +
      `${headCell("Column 1")} & ${headCell("Column 2")} & ${headCell("Result")} \\\\\n` +
      `${midRule}\n` +
      `Item A & 10 & ${passCell} \\\\\n` +
      `Item B & 20 & ${failCell} \\\\\n` +
      `${botRule}\n` +
      `\\end{tabular}\n` +
      `\\end{latin}\n` +
      `\\end{table}\n`
    );
  }

  const tabEnv = useTabularx ? "tabularx" : "tabular";
  const tabHeader = useTabularx
    ? `\\begin{tabularx}{\\textwidth}{|c|c|X|}`
    : `\\begin{tabular}{|c|c|c|}`;

  return (
    `\\begin{table}${floatOpt}\n` +
    `\\centering\n` +
    `\\caption{عنوان جدول}\n` +
    `${rowColors}` +
    `${tabHeader}\n` +
    `${topRule}\n` +
    `${headRowColor}` +
    `${headCell("ستون اول")} & ${headCell("ستون دوم")} & ${headCell("توضیح")} \\\\\n` +
    `${midRule}\n` +
    `مورد ۱ & مقدار ۱ & توضیح کوتاه \\\\\n` +
    `مورد ۲ & مقدار ۲ & توضیح کوتاه \\\\\n` +
    `${botRule}\n` +
    `\\end{${tabEnv}}\n` +
    `\\end{table}\n`
  );
}

export function insertTemplateTable(view: EditorView, style: "persian" | "latin" = "persian"): void {
  const { from, to } = view.state.selection.main;
  const docText = view.state.doc.toString();
  const lead = blockPrefixForPos(docText, from);
  const snippet = lead + buildTableSnippet(docText, style);

  const captionMarker = "\\caption{";
  const capIdx = snippet.indexOf(captionMarker);
  const capStart = capIdx !== -1 ? from + capIdx + captionMarker.length : from + snippet.length;
  const capEnd = capIdx !== -1 ? capStart + "عنوان جدول".length : capStart;

  view.dispatch({
    changes: { from, to, insert: snippet },
    selection: EditorSelection.range(capStart, capEnd),
    userEvent: "input",
  });
  view.focus();
}

export function insertFigureSnippet(
  view: EditorView,
  relPath: string,
  caption = "توضیح تصویر"
): void {
  const { from, to } = view.state.selection.main;
  const docText = view.state.doc.toString();
  const floatOpt = hasPackage(docText, "float") ? "[H]" : "[!htbp]";
  const safeLabel = relPath
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .toLowerCase();

  const lead = blockPrefixForPos(docText, from);
  const snippet =
    `${lead}\\begin{figure}${floatOpt}\n` +
    `  \\centering\n` +
    `  \\includegraphics[width=0.82\\linewidth]{${relPath}}\n` +
    `  \\caption{${caption}}\\label{fig:${safeLabel || "img"}}\n` +
    `\\end{figure}\n`;

  const pkgChange = ensurePackageChange(docText, "graphicx");
  const pkgDelta = pkgChange ? "\\usepackage{graphicx}\n".length : 0;

  const captionMarker = "\\caption{";
  const capRel = snippet.indexOf(captionMarker) + captionMarker.length;
  const capStart = from + pkgDelta + capRel;
  const capEnd = capStart + caption.length;

  const changes: ChangeSpec[] = pkgChange
    ? [pkgChange, { from, to, insert: snippet }]
    : [{ from, to, insert: snippet }];

  view.dispatch({
    changes,
    selection: EditorSelection.range(capStart, capEnd),
    userEvent: "input",
  });
  view.focus();
}

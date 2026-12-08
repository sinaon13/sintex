import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export function applyHeading(view: EditorView, level: 1 | 2 | 3): void {
  const cmd = level === 1 ? "\\section*" : level === 2 ? "\\subsection*" : "\\subsubsection*";
  const { from, to } = view.state.selection.main;
  const startLine = view.state.doc.lineAt(from);
  const endLine = view.state.doc.lineAt(to);

  // If cursor/selection is on an existing heading line, swap its prefix instead of nesting
  if (startLine.number === endLine.number) {
    const existing = startLine.text.match(/^(\s*)(\\(?:section|subsection|subsubsection)\*?)\{/);
    if (existing) {
      const cmdFrom = startLine.from + existing[1].length;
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
    // If line is already empty or plain text, wrap the line text
    if (trimmed.length > 0 && !trimmed.startsWith("\\")) {
      const insert = `${cmd}{${trimmed}}`;
      view.dispatch({
        changes: { from: line.from, to: line.to, insert },
        selection: EditorSelection.cursor(line.from + insert.length - 1),
        userEvent: "input",
      });
    } else {
      const placeholder = level === 1 ? "سوال ۱" : level === 2 ? "الف)" : "زیربخش";
      const insert = `${cmd}{${placeholder}}`;
      view.dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.range(
          from + cmd.length + 1,
          from + cmd.length + 1 + placeholder.length
        ),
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
  const selected = view.state.doc.sliceString(from, to).trim();

  let body: string;
  if (selected.length > 0) {
    body = selected
      .split("\n")
      .map((l) => `  \\item ${l.replace(/^\\item\s*/, "")}`)
      .join("\n");
  } else {
    body = "  \\item ";
  }

  const insert = `\\begin{${env}}\n${body}\n\\end{${env}}`;
  const cursorPos =
    selected.length > 0
      ? from + insert.length
      : from + `\\begin{${env}}\n  \\item `.length;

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
  const selected = view.state.doc.sliceString(from, to).trim();
  const body = selected || "x = ";
  const insert = `\n\\[\n${body}\n\\]\n`;
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(from + 4 + body.length),
    userEvent: "input",
  });
  view.focus();
}

export function insertTemplateTable(view: EditorView, style: "persian" | "latin" = "persian"): void {
  const { from, to } = view.state.selection.main;
  const snippet =
    style === "latin"
      ? `\n\\begin{table}[H]\n\\centering\n\\caption{عنوان جدول}\n\\begin{latin}\n\\small\n\\rowcolors{2}{white}{ThemeRowAlt}\n\\begin{tabular}{|c|c|c|}\n\\toprule[1pt]\n\\rowcolor{ThemeTableHead}\n\\textcolor{ThemeNavy}{Column 1} & \\textcolor{ThemeNavy}{Column 2} & \\textcolor{ThemeNavy}{Result} \\\\\n\\midrule[0.6pt]\nItem A & 10 & \\textcolor{StatusGreen}{Pass} \\\\\nItem B & 20 & \\textcolor{StatusRed}{Fail} \\\\\n\\bottomrule[1pt]\n\\end{tabular}\n\\end{latin}\n\\end{table}\n`
      : `\n\\begin{table}[H]\n\\centering\n\\caption{عنوان جدول}\n\\rowcolors{2}{white}{ThemeRowAlt}\n\\begin{tabularx}{\\textwidth}{|c|c|X|}\n\\toprule[1pt]\n\\rowcolor{ThemeTableHead}\n\\textcolor{ThemeNavy}{ستون اول} & \\textcolor{ThemeNavy}{ستون دوم} & \\textcolor{ThemeNavy}{توضیح} \\\\\n\\midrule[0.6pt]\nمورد ۱ & مقدار ۱ & توضیح کوتاه \\\\\nمورد ۲ & مقدار ۲ & توضیح کوتاه \\\\\n\\bottomrule[1pt]\n\\end{tabularx}\n\\end{table}\n`;

  view.dispatch({
    changes: { from, to, insert: snippet },
    selection: EditorSelection.cursor(from + snippet.length),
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
  const safeLabel = relPath
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .toLowerCase();
  const snippet = `\n\\begin{figure}[H]\n  \\centering\n  \\includegraphics[width=0.82\\linewidth]{${relPath}}\n  \\caption{${caption}}\\label{fig:${safeLabel || "img"}}\n\\end{figure}\n`;
  view.dispatch({
    changes: { from, to, insert: snippet },
    selection: EditorSelection.cursor(from + snippet.length),
    userEvent: "input",
  });
  view.focus();
}

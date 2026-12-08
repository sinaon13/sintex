import { Extension, RangeSetBuilder, StateField, Text } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView } from "@codemirror/view";

export type LineZone = "preamble" | "ltr-env" | "prose" | "comment";

export interface LineBidiInfo {
  lineNumber: number; // 1-based
  zone: LineZone;
  dir: "rtl" | "ltr";
  envName: string | null;
}

export interface LtrIsland {
  from: number; // offset relative to line start
  to: number;
  kind: "lr" | "math" | "cmd" | "code";
}

const PERSIAN_ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

const LTR_ENVS = new Set([
  "latin",
  "lstlisting",
  "verbatim",
  "minted",
  "align",
  "align*",
  "equation",
  "equation*",
  "gather",
  "gather*",
  "multline",
  "multline*",
  "flalign",
  "flalign*",
  "eqnarray",
  "eqnarray*",
  "tikzpicture",
  "tabular",
  "tabular*",
  "tabularx",
  "longtable",
  "array",
  "cases",
  "matrix",
  "pmatrix",
  "bmatrix",
  "vmatrix",
]);

/**
 * Find the matching closing brace `}` for an opening `{` at `openIdx`,
 * respecting escaped `\{` / `\}` and nested braces. Returns -1 if unclosed.
 */
export function findBalancedBrace(text: string, openIdx: number): number {
  if (text[openIdx] !== "{") return -1;
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i++; // skip escaped character
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Strip LaTeX commands/math/wrappers when determining whether a prose line
 * contains Persian text (so `\item سلام \lr{test}` is recognized as RTL).
 */
export function hasPersianProse(lineText: string): boolean {
  // Remove inline comment part
  let cleaned = "";
  for (let i = 0; i < lineText.length; i++) {
    if (lineText[i] === "%" && (i === 0 || lineText[i - 1] !== "\\")) break;
    cleaned += lineText[i];
  }
  // Remove \lr{...}, \label{...}, \ref{...}, \pageref{...}, \cite{...}, \includegraphics[...]{...}, $...$
  cleaned = cleaned
    .replace(/\\(?:lr|Cli|texttt|label|ref|pageref|cite|hyperlink|hyperref|Needspace|vspace|hspace)\*?(?:\[[^\]]*\])?\{[^{}]*\}/g, " ")
    .replace(/\$[^$]*\$/g, " ")
    .replace(/\\[a-zA-Z@]+\*?/g, " ");

  return PERSIAN_ARABIC_RE.test(cleaned);
}

/**
 * Classify every line of a LaTeX document into zone + RTL/LTR direction.
 */
export function analyzeDocumentLines(docText: string): LineBidiInfo[] {
  const lines = docText.split("\n");
  const hasBeginDocument = /\\begin\{document\}/.test(docText);
  const isPersianDoc =
    /\\usepackage(?:\[[^\]]*\])?\{xepersian\}/.test(docText) ||
    PERSIAN_ARABIC_RE.test(docText);

  let inPreamble = hasBeginDocument;
  const ltrEnvStack: string[] = [];
  let inBracketMath = false;
  let inDollarMath = false;
  let lastProseDir: "rtl" | "ltr" = isPersianDoc ? "rtl" : "ltr";

  const result: LineBidiInfo[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();
    const lineNumber = idx + 1;

    if (inPreamble) {
      result.push({ lineNumber, zone: "preamble", dir: "ltr", envName: null });
      if (/\\begin\{document\}/.test(line)) {
        inPreamble = false;
      }
      continue;
    }

    // Comment-only line
    if (trimmed.startsWith("%")) {
      const afterPct = trimmed.replace(/^%+\s*/, "");
      const dir = PERSIAN_ARABIC_RE.test(afterPct) ? "rtl" : "ltr";
      result.push({ lineNumber, zone: "comment", dir, envName: null });
      continue;
    }

    // Check entering LTR environment on this line
    const beginMatches = [...line.matchAll(/\\begin\{([a-zA-Z*]+)\}/g)];
    const endMatches = [...line.matchAll(/\\end\{([a-zA-Z*]+)\}/g)];

    let enteredLtrThisLine = false;
    for (const m of beginMatches) {
      if (LTR_ENVS.has(m[1])) {
        ltrEnvStack.push(m[1]);
        enteredLtrThisLine = true;
      }
    }

    // Check \[ ... \] and $$ ... $$
    const startsBracket = /(?:^|[^\\])\\\[/.test(line);
    const endsBracket = /(?:^|[^\\])\\\]/.test(line);
    if (startsBracket) inBracketMath = true;

    const dollarPairs = (line.match(/(?:^|[^\\])\$\$/g) || []).length;
    const wasInDollar = inDollarMath;
    if (dollarPairs % 2 === 1) {
      inDollarMath = !inDollarMath;
    }

    const insideLtr =
      ltrEnvStack.length > 0 ||
      enteredLtrThisLine ||
      inBracketMath ||
      wasInDollar ||
      dollarPairs > 0;

    if (insideLtr) {
      // Special case: Persian table rows inside tabular/tabularx NOT wrapped in \begin{latin}
      const inPureLatin =
        ltrEnvStack.includes("latin") ||
        ltrEnvStack.includes("lstlisting") ||
        ltrEnvStack.includes("verbatim") ||
        ltrEnvStack.includes("tikzpicture") ||
        ltrEnvStack.some((e) =>
          ["align", "align*", "equation", "equation*", "gather", "gather*", "multline", "multline*"].includes(e)
        ) ||
        inBracketMath ||
        wasInDollar ||
        dollarPairs > 0;

      const envName =
        ltrEnvStack.length > 0
          ? ltrEnvStack[ltrEnvStack.length - 1]
          : inBracketMath || wasInDollar || dollarPairs > 0
            ? "math"
            : null;

      result.push({
        lineNumber,
        zone: "ltr-env",
        dir: inPureLatin ? "ltr" : "ltr",
        envName,
      });
    } else if (trimmed === "") {
      // Blank line inherits last prose direction so pressing Enter in Persian stays RTL
      result.push({
        lineNumber,
        zone: "prose",
        dir: lastProseDir,
        envName: null,
      });
    } else if (
      /^\\(?:begin|end)\{(?:itemize|enumerate|figure|table|center|minipage|titlepage|abstract)\}/.test(
        trimmed
      ) ||
      /^\\(?:MakeHumanTitlePage|MakeProjectTitle|pagenumbering|setcounter|pagestyle|clearpage|newpage|centering|caption|label|includegraphics|Needspace|WordTocEntry|LabFigure|Shots|IncludeDiagram|AddToHook|arrayrulecolor|graphicspath|newcommand|renewcommand|input|include)\b/.test(
        trimmed
      )
    ) {
      // Structural LaTeX command lines: if they have Persian inside \caption{...} or similar, still keep LTR so command syntax stays orderly
      result.push({
        lineNumber,
        zone: "prose",
        dir: "ltr",
        envName: null,
      });
    } else {
      const dir: "rtl" | "ltr" = hasPersianProse(line) ? "rtl" : "ltr";
      if (dir === "rtl") lastProseDir = "rtl";
      result.push({
        lineNumber,
        zone: "prose",
        dir,
        envName: null,
      });
    }

    // Close environments that end on this line
    for (const m of endMatches) {
      if (LTR_ENVS.has(m[1])) {
        const stackIdx = ltrEnvStack.lastIndexOf(m[1]);
        if (stackIdx !== -1) ltrEnvStack.splice(stackIdx, 1);
      }
    }
    if (endsBracket) inBracketMath = false;
  }

  return result;
}

/**
 * Locate inline LTR islands on an RTL line so each one can be rendered with
 * `direction: ltr; unicode-bidi: isolate;` without scrambling Persian prose.
 */
export function findLtrIslands(lineText: string): LtrIsland[] {
  const islands: LtrIsland[] = [];
  let i = 0;

  while (i < lineText.length) {
    const ch = lineText[i];

    // Stop at unescaped comment
    if (ch === "%" && (i === 0 || lineText[i - 1] !== "\\")) {
      break;
    }

    // Inline math $...$
    if (ch === "$" && (i === 0 || lineText[i - 1] !== "\\") && lineText[i + 1] !== "$") {
      let j = i + 1;
      while (j < lineText.length) {
        if (lineText[j] === "$" && lineText[j - 1] !== "\\") {
          islands.push({ from: i, to: j + 1, kind: "math" });
          i = j + 1;
          break;
        }
        j++;
      }
      if (j >= lineText.length) {
        i++;
      }
      continue;
    }

    // Commands starting with backslash
    if (ch === "\\") {
      // Check \lr{...}
      if (lineText.startsWith("\\lr{", i)) {
        const close = findBalancedBrace(lineText, i + 3);
        if (close !== -1) {
          islands.push({ from: i, to: close + 1, kind: "lr" });
          i = close + 1;
          continue;
        }
      }

      // Check \Cli{...} or \texttt{...}
      const codeMatch = lineText.slice(i).match(/^\\(Cli|texttt)\{/);
      if (codeMatch) {
        const openIdx = i + codeMatch[0].length - 1;
        const close = findBalancedBrace(lineText, openIdx);
        if (close !== -1) {
          islands.push({ from: i, to: close + 1, kind: "code" });
          i = close + 1;
          continue;
        }
      }

      // Check reference / label / cite / url commands whose argument is always LTR
      const refMatch = lineText
        .slice(i)
        .match(/^\\(ref|pageref|eqref|label|cite|url|href|hyperlink|hyperref)\*?(?:\[[^\]]*\])?\{/);
      if (refMatch) {
        const openIdx = i + refMatch[0].length - 1;
        const close = findBalancedBrace(lineText, openIdx);
        if (close !== -1) {
          islands.push({ from: i, to: close + 1, kind: "cmd" });
          i = close + 1;
          continue;
        }
      }

      // Standalone LaTeX command name (e.g. \item, \section*, \textbf, \noindent)
      const cmdMatch = lineText.slice(i).match(/^\\[a-zA-Z@]+\*?/);
      if (cmdMatch) {
        islands.push({ from: i, to: i + cmdMatch[0].length, kind: "cmd" });
        i += cmdMatch[0].length;
        continue;
      }
    }

    i++;
  }

  return islands;
}

export const lineBidiStateField = StateField.define<LineBidiInfo[]>({
  create(state) {
    return analyzeDocumentLines(state.doc.toString());
  },
  update(value, tr) {
    if (!tr.docChanged) return value;
    return analyzeDocumentLines(tr.newDoc.toString());
  },
});

function buildBidiDecorations(doc: Text, infos: LineBidiInfo[], isRich: boolean): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();

  for (let i = 0; i < infos.length && i < doc.lines; i++) {
    const info = infos[i];
    const line = doc.line(i + 1);

    const classes = [`cm-zone-${info.zone}`, info.dir === "rtl" ? "cm-rtl-line" : "cm-ltr-line"];
    if (info.envName) classes.push(`cm-env-${info.envName.replace("*", "star")}`);

    builder.add(
      line.from,
      line.from,
      Decoration.line({
        attributes: {
          dir: info.dir,
          class: classes.join(" "),
        },
      })
    );

    if (info.dir === "rtl" && line.length > 0) {
      const islands = findLtrIslands(line.text);
      for (const isl of islands) {
        // In Rich mode, seamlessLr handles \lr{} and richPreview handles $...$,
        // but keeping dir="ltr" isolation on \lr{} and code/cmd marks guarantees clean Bidi everywhere.
        if (isRich && isl.kind === "math") continue;
        builder.add(
          line.from + isl.from,
          line.from + isl.to,
          Decoration.mark({
            attributes: {
              dir: "ltr",
              class: `cm-bidi-island cm-bidi-${isl.kind}`,
            },
          })
        );
      }
    }
  }

  return builder.finish();
}

export function bidiExtension(isRich: boolean): Extension {
  const decoField = StateField.define<DecorationSet>({
    create(state) {
      const infos = state.field(lineBidiStateField);
      return buildBidiDecorations(state.doc, infos, isRich);
    },
    update(value, tr) {
      if (!tr.docChanged) return value;
      const infos = tr.state.field(lineBidiStateField);
      return buildBidiDecorations(tr.newDoc, infos, isRich);
    },
    provide: (f) => EditorView.decorations.from(f),
  });

  return [decoField];
}

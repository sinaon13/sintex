import {
  EditorSelection,
  EditorState,
  Extension,
  Facet,
  RangeSetBuilder,
  StateField,
  Transaction,
  TransactionSpec,
} from "@codemirror/state";
import { Decoration, DecorationSet, EditorView } from "@codemirror/view";
import { findBalancedBrace, lineBidiStateField } from "./bidi";

export interface LrSpan {
  from: number; // start of \lr{
  to: number; // after }
  innerFrom: number; // right after \lr{
  innerTo: number; // right before }
}

const PERSIAN_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const PERSIAN_PUNCT_RE = /^[،؛؟«»]$/;
const LATIN_LETTER_RE = /^[A-Za-z]$/;

export const autoLrFacet = Facet.define<boolean, boolean>({
  combine: (values) => (values.length ? values[values.length - 1] : true),
});

/**
 * Find all balanced `\lr{...}` spans in a line of text.
 */
export function findLrSpans(lineText: string): LrSpan[] {
  const spans: LrSpan[] = [];
  let i = 0;
  while (i < lineText.length) {
    if (lineText[i] === "%" && (i === 0 || lineText[i - 1] !== "\\")) break;
    if (lineText.startsWith("\\lr{", i)) {
      const close = findBalancedBrace(lineText, i + 3);
      if (close !== -1) {
        spans.push({
          from: i,
          to: close + 1,
          innerFrom: i + 4,
          innerTo: close,
        });
        i = close + 1;
        continue;
      }
    }
    i++;
  }
  return spans;
}

/**
 * Check whether offset `relPos` on `lineText` is inside inline math `$...$`,
 * a comment `%...`, or a LaTeX command name `\foo` or command argument like `\ref{...}`.
 */
function isProtectedLatexContext(lineText: string, relPos: number): boolean {
  // Check comment
  for (let i = 0; i < relPos; i++) {
    if (lineText[i] === "%" && (i === 0 || lineText[i - 1] !== "\\")) {
      return true;
    }
  }

  // Check inline math $...$
  let inMath = false;
  for (let i = 0; i < relPos; i++) {
    if (lineText[i] === "$" && (i === 0 || lineText[i - 1] !== "\\")) {
      inMath = !inMath;
    }
  }
  if (inMath) return true;

  // Check if directly typing a LaTeX command name: \sec|
  const before = lineText.slice(0, relPos);
  if (/\\[a-zA-Z@]*$/.test(before)) {
    return true;
  }

  // Check if inside an argument of a non-prose command like \ref{...}, \label{...}, \begin{...}, \textcolor{...}
  const nonProseCmdRe =
    /\\(?:begin|end|ref|pageref|eqref|label|cite|includegraphics|Cli|texttt|textcolor|color|url|href|hyperlink|hyperref|input|include|Needspace|vspace|hspace|LabFigure|Shots|IncludeDiagram)\*?(?:\[[^\]]*\])?\{/g;
  let m: RegExpExecArray | null;
  while ((m = nonProseCmdRe.exec(lineText)) !== null) {
    const openBrace = m.index + m[0].length - 1;
    const closeBrace = findBalancedBrace(lineText, openBrace);
    const end = closeBrace === -1 ? lineText.length : closeBrace;
    if (relPos > openBrace && relPos <= end) {
      return true;
    }
  }

  return false;
}

function hasUnclosedParen(s: string): boolean {
  let depth = 0;
  for (const ch of s) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
  }
  return depth > 0;
}

/**
 * Transaction filter that powers seamless bilingual `\lr{}` editing in Rich mode:
 * 1. Auto-removes empty `\lr{}` when its inner content is deleted.
 * 2. When typing a Latin letter in Persian/RTL prose (with Auto-\lr enabled), wraps it in `\lr{x}`.
 * 3. When typing a Persian character or closing `)` at the end of `\lr{...}`, exits `\lr{...}`
 *    cleanly (moving any trailing space outside `}` so `\lr{Packet Tracer} را` stays clean).
 */
export const seamlessLrTransactionFilter = EditorState.transactionFilter.of(
  (tr: Transaction): TransactionSpec | readonly TransactionSpec[] => {
    if (!tr.docChanged) return tr;

    // Never interfere with undo/redo or programmatic loads
    if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) return tr;

    // 1. Clean up any empty `\lr{}` created by deletion/editing
    if (tr.isUserEvent("delete") || tr.isUserEvent("input")) {
      const head = tr.newSelection.main.head;
      const line = tr.newDoc.lineAt(head);
      const emptyIdx = line.text.indexOf("\\lr{}");
      if (emptyIdx !== -1) {
        const absFrom = line.from + emptyIdx;
        const absTo = absFrom + 5;
        return [
          tr,
          {
            changes: { from: absFrom, to: absTo, insert: "" },
            selection: EditorSelection.cursor(absFrom),
            sequential: true,
          },
        ];
      }
    }

    // 2. Auto-wrap / auto-exit only on single-character direct typing
    if (!tr.isUserEvent("input.type")) return tr;
    if (!tr.startState.facet(autoLrFacet)) return tr;

    let insertedText = "";
    let insertFrom = -1;
    let insertTo = -1;
    let changeCount = 0;
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      changeCount++;
      insertFrom = fromA;
      insertTo = toA;
      insertedText = inserted.toString();
    });

    if (changeCount !== 1 || insertedText.length !== 1) return tr;

    const line = tr.startState.doc.lineAt(insertFrom);
    const infos = tr.startState.field(lineBidiStateField, false);
    const lineInfo = infos?.[line.number - 1];
    if (!lineInfo || lineInfo.zone !== "prose") return tr;

    const relPos = insertFrom - line.from;
    const lrSpans = findLrSpans(line.text);
    const containingSpan = lrSpans.find(
      (s) => relPos >= s.innerFrom && relPos <= s.innerTo
    );

    // Case A: Cursor is inside an existing `\lr{...}`
    if (containingSpan) {
      const isAtEnd = relPos === containingSpan.innerTo && insertFrom === insertTo;
      const innerText = line.text.slice(containingSpan.innerFrom, containingSpan.innerTo);

      // Exit `\lr{...}` when typing Persian char, Persian punctuation, or closing `)` (if unmatched inside)
      const shouldExit =
        isAtEnd &&
        (PERSIAN_CHAR_RE.test(insertedText) ||
          PERSIAN_PUNCT_RE.test(insertedText) ||
          (insertedText === ")" && !hasUnclosedParen(innerText)));

      if (shouldExit) {
        // Move trailing spaces before `}` outside `\lr{...}`
        const trailingSpaces = innerText.match(/ +$/)?.[0] ?? "";
        const trimFrom = line.from + containingSpan.innerTo - trailingSpaces.length;
        const braceEnd = line.from + containingSpan.to;

        return {
          changes: [
            ...(trailingSpaces.length > 0
              ? [{ from: trimFrom, to: line.from + containingSpan.innerTo, insert: "" }]
              : []),
            { from: braceEnd, to: braceEnd, insert: trailingSpaces + insertedText },
          ],
          selection: EditorSelection.cursor(
            braceEnd - trailingSpaces.length + trailingSpaces.length + insertedText.length
          ),
          userEvent: "input.type",
        };
      }

      return tr;
    }

    // Case B: Cursor is outside `\lr{...}` in RTL Persian prose (or line containing Persian)
    if (lineInfo.dir === "rtl" && LATIN_LETTER_RE.test(insertedText)) {
      if (isProtectedLatexContext(line.text, relPos)) {
        return tr;
      }

      // If cursor is right after `\lr{foo}` (e.g. user clicked right edge), merge or wrap cleanly
      const wrapped = `\\lr{${insertedText}}`;
      return {
        changes: { from: insertFrom, to: insertTo, insert: wrapped },
        selection: EditorSelection.cursor(insertFrom + 4 + insertedText.length),
        userEvent: "input.type",
      };
    }

    return tr;
  }
);

interface LrDecoState {
  decorations: DecorationSet;
  atomic: DecorationSet;
}

function buildLrDecorations(state: EditorState): LrDecoState {
  const decoBuilder = new RangeSetBuilder<Decoration>();
  const atomicBuilder = new RangeSetBuilder<Decoration>();
  const infos = state.field(lineBidiStateField, false);

  for (let ln = 1; ln <= state.doc.lines; ln++) {
    const info = infos?.[ln - 1];
    if (info && info.zone === "preamble") continue;

    const line = state.doc.line(ln);
    const spans = findLrSpans(line.text);
    for (const span of spans) {
      const prefixFrom = line.from + span.from;
      const prefixTo = line.from + span.innerFrom;
      const suffixFrom = line.from + span.innerTo;
      const suffixTo = line.from + span.to;

      const hide = Decoration.replace({});
      decoBuilder.add(prefixFrom, prefixTo, hide);
      atomicBuilder.add(prefixFrom, prefixTo, hide);

      if (span.innerTo > span.innerFrom) {
        decoBuilder.add(
          prefixTo,
          suffixFrom,
          Decoration.mark({
            attributes: {
              dir: "ltr",
              class: "cm-lr-inner",
            },
          })
        );
      }

      decoBuilder.add(suffixFrom, suffixTo, hide);
      atomicBuilder.add(suffixFrom, suffixTo, hide);
    }
  }

  return {
    decorations: decoBuilder.finish(),
    atomic: atomicBuilder.finish(),
  };
}

const seamlessLrStateField = StateField.define<LrDecoState>({
  create(state) {
    return buildLrDecorations(state);
  },
  update(value, tr) {
    if (!tr.docChanged) return value;
    return buildLrDecorations(tr.state);
  },
  provide: (f) => [
    EditorView.decorations.from(f, (v) => v.decorations),
    EditorView.atomicRanges.of((view) => view.state.field(f).atomic),
  ],
});

export function seamlessLrExtension(): Extension {
  return [seamlessLrStateField, seamlessLrTransactionFilter];
}

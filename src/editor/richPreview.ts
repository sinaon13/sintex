import { EditorSelection, EditorState, Extension, Prec, RangeSetBuilder, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, Direction, EditorView, keymap, WidgetType } from "@codemirror/view";
import katex from "katex";
import { findBalancedBrace, lineBidiStateField, stripInlineComment } from "./bidi";
import { extractGraphicsPaths } from "./docInfo";
import { isTauri, readBinaryBase64, resolveAssetPath } from "../api/tauriBridge";

export interface RichPreviewOptions {
  getTexFilePath: () => string | null;
  onOpenDocInfo: () => void;
  onSwitchToCode: () => void;
}

const imageDataUrlCache = new Map<string, string | null>();

function mimeFromPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".webp")) return "image/webp";
  return "image/png";
}

class PreambleWidget extends WidgetType {
  constructor(
    readonly lineCount: number,
    readonly onOpenDocInfo: () => void,
    readonly onSwitchToCode: () => void
  ) {
    super();
  }

  eq(other: PreambleWidget): boolean {
    return this.lineCount === other.lineCount;
  }

  toDOM(): HTMLElement {
    const outer = document.createElement("div");
    outer.className = "cm-preamble-fold-wrap";
    outer.setAttribute("dir", "ltr");

    const el = document.createElement("div");
    el.className = "cm-preamble-fold";
    el.setAttribute("dir", "ltr");

    const label = document.createElement("span");
    label.className = "cm-preamble-label";
    label.textContent = `Preamble folded (${this.lineCount} lines)`;

    const actions = document.createElement("span");
    actions.className = "cm-preamble-actions";

    const infoBtn = document.createElement("button");
    infoBtn.type = "button";
    infoBtn.className = "cm-preamble-btn";
    infoBtn.textContent = "Document Info";
    infoBtn.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onOpenDocInfo();
    };

    const codeBtn = document.createElement("button");
    codeBtn.type = "button";
    codeBtn.className = "cm-preamble-btn";
    codeBtn.textContent = "Edit Preamble (Code)";
    codeBtn.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onSwitchToCode();
    };

    actions.append(infoBtn, codeBtn);
    el.append(label, actions);
    outer.appendChild(el);
    return outer;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class KatexWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode: boolean,
    readonly innerOffset: number
  ) {
    super();
  }

  eq(other: KatexWidget): boolean {
    return (
      this.tex === other.tex &&
      this.displayMode === other.displayMode &&
      this.innerOffset === other.innerOffset
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.displayMode ? "div" : "span");
    let renderTarget: HTMLElement;
    if (this.displayMode) {
      el.className = "cm-math-block-wrap";
      el.setAttribute("dir", "ltr");
      const inner = document.createElement("div");
      inner.className = "cm-math-block-widget";
      inner.setAttribute("dir", "ltr");
      el.appendChild(inner);
      renderTarget = inner;
    } else {
      el.className = "cm-math-inline-widget";
      el.setAttribute("dir", "ltr");
      renderTarget = el;
    }

    try {
      katex.render(this.tex, renderTarget, {
        displayMode: this.displayMode,
        throwOnError: false,
        strict: false,
        trust: false,
      });
    } catch {
      renderTarget.textContent = this.tex;
      renderTarget.classList.add("cm-math-fallback");
    }

    el.addEventListener("mousedown", (e) => {
      // Allow Ctrl+Click to bubble for SyncTeX
      if (e instanceof MouseEvent && (e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const base = view.posAtDOM(el);
      view.dispatch({
        selection: { anchor: Math.min(view.state.doc.length, base + this.innerOffset) },
      });
      view.focus();
    });

    return el;
  }

  ignoreEvent(event: Event): boolean {
    if (event instanceof MouseEvent && (event.ctrlKey || event.metaKey)) {
      return false;
    }
    return true;
  }
}

class BulletWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: BulletWidget): boolean {
    return this.text === other.text;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-rich-bullet";
    span.textContent = this.text;
    return span;
  }
}

class ImagePreviewWidget extends WidgetType {
  constructor(
    readonly assetRel: string,
    readonly caption: string,
    readonly texFilePath: string | null,
    readonly extraDirs: string[]
  ) {
    super();
  }

  eq(other: ImagePreviewWidget): boolean {
    return (
      this.assetRel === other.assetRel &&
      this.caption === other.caption &&
      this.texFilePath === other.texFilePath
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const outer = document.createElement("div");
    outer.className = "cm-image-preview-wrap";

    const card = document.createElement("div");
    card.className = "cm-image-preview-card";
    card.setAttribute("dir", "rtl");

    const imgWrap = document.createElement("div");
    imgWrap.className = "cm-image-preview-frame";

    const status = document.createElement("span");
    status.className = "cm-image-preview-meta";
    status.setAttribute("dir", "ltr");
    status.textContent = this.assetRel;
    imgWrap.appendChild(status);

    card.appendChild(imgWrap);

    if (this.caption) {
      const cap = document.createElement("div");
      cap.className = "cm-image-preview-caption";
      cap.textContent = this.caption;
      card.appendChild(cap);
    }

    outer.appendChild(card);

    if (this.texFilePath && isTauri()) {
      const cacheKey = `${this.texFilePath}::${this.assetRel}`;
      const renderImg = (dataUrl: string | null) => {
        if (!dataUrl) return;
        imgWrap.innerHTML = "";
        const img = document.createElement("img");
        img.onload = () => view.requestMeasure();
        img.src = dataUrl;
        img.alt = this.caption || this.assetRel;
        img.className = "cm-image-preview-img";
        imgWrap.appendChild(img);
        view.requestMeasure();
      };

      if (imageDataUrlCache.has(cacheKey)) {
        renderImg(imageDataUrlCache.get(cacheKey) ?? null);
      } else {
        resolveAssetPath(this.texFilePath, this.assetRel, this.extraDirs)
          .then(async (resolved) => {
            if (!resolved) {
              imageDataUrlCache.set(cacheKey, null);
              return;
            }
            const b64 = await readBinaryBase64(resolved);
            const url = `data:${mimeFromPath(resolved)};base64,${b64}`;
            imageDataUrlCache.set(cacheKey, url);
            renderImg(url);
          })
          .catch(() => {
            imageDataUrlCache.set(cacheKey, null);
          });
      }
    }

    return outer;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

interface PendingDeco {
  from: number;
  to: number;
  deco: Decoration;
  isReplace: boolean;
}

interface PendingRange {
  from: number;
  to: number;
  deco: Decoration;
}

interface RichDecoState {
  decorations: DecorationSet;
  atomic: DecorationSet;
  isolates: DecorationSet;
}

function cursorOverlaps(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function cursorOverlapsStrict(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.empty ? range.head > from && range.head < to : range.from < to && range.to > from) {
      return true;
    }
  }
  return false;
}

function maskCommentsPreservingOffsets(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const code = stripInlineComment(line);
      return code.length === line.length ? line : code + " ".repeat(line.length - code.length);
    })
    .join("\n");
}

function buildRichDecorations(state: EditorState, opts: RichPreviewOptions): RichDecoState {
  const doc = state.doc;
  const fullText = doc.toString();
  const maskedText = maskCommentsPreservingOffsets(fullText);
  const pending: PendingDeco[] = [];
  const pendingAtomic: PendingRange[] = [];
  const pendingIsolates: PendingRange[] = [];
  const infos = state.field(lineBidiStateField, false);
  const extraDirs = extractGraphicsPaths(fullText);
  const texPath = opts.getTexFilePath();

  let bodyStartLine = 1;

  // 1. Fold preamble up to \begin{document} (always folded in Rich mode; click "Edit Preamble (Code)" to edit raw preamble)
  const beginDocIdx = maskedText.indexOf("\\begin{document}");
  if (beginDocIdx !== -1) {
    const beginDocLine = doc.lineAt(beginDocIdx);
    bodyStartLine = beginDocLine.number + 1;
    const preambleEnd = beginDocLine.to;
    if (beginDocLine.number > 2) {
      pending.push({
        from: 0,
        to: preambleEnd,
        deco: Decoration.replace({
          widget: new PreambleWidget(
            beginDocLine.number,
            opts.onOpenDocInfo,
            opts.onSwitchToCode
          ),
          block: true,
        }),
        isReplace: true,
      });
      pendingAtomic.push({
        from: 0,
        to: Math.min(doc.length, preambleEnd + 1),
        deco: Decoration.replace({}),
      });
    }
  }

  // Track lines already replaced by multi-line display math blocks
  const replacedMathRanges: Array<{ from: number; to: number }> = [];

  // 2. Display math blocks: \[...\] and \begin{align*|equation*|gather*}...\end{...}
  // Match on comment-stripped text (with identical offsets) so commented `% \[` lines are ignored
  const displayMathRe =
    /(?:^|[^\\])\\\[([\s\S]*?)\\\]|\\begin\{(align\*?|equation\*?|gather\*?|multline\*?)\}([\s\S]*?)\\end\{\2\}/gm;
  let dm: RegExpExecArray | null;
  while ((dm = displayMathRe.exec(maskedText)) !== null) {
    const rawStart = dm[0].startsWith("\\") ? dm.index : dm.index + 1;
    const rawEnd = dm.index + dm[0].length;
    if (beginDocIdx !== -1 && rawStart < beginDocIdx) continue;

    const startLine = doc.lineAt(rawStart);
    const endLine = doc.lineAt(rawEnd);
    const startInfo = infos?.[startLine.number - 1];
    if (startInfo?.envName === "lstlisting" || startInfo?.envName === "verbatim") continue;

    const beforeOnStartLine = startLine.text.slice(0, rawStart - startLine.from).trim();
    const afterOnEndLine = endLine.text.slice(rawEnd - endLine.from).trim();
    const isBlock = beforeOnStartLine === "" && afterOnEndLine === "";

    const replaceFrom = isBlock ? startLine.from : rawStart;
    const replaceTo = isBlock ? endLine.to : rawEnd;

    if (!cursorOverlaps(state, replaceFrom, replaceTo)) {
      const texBody =
        dm[1] !== undefined
          ? dm[1].trim()
          : `\\begin{${dm[2]}}${dm[3]}\\end{${dm[2]}}`;
      if (texBody.length > 0) {
        const leadingPad = rawStart - replaceFrom;
        const innerOffset =
          leadingPad + (dm[1] !== undefined ? 2 : `\\begin{${dm[2]}}`.length + 1);
        pending.push({
          from: replaceFrom,
          to: replaceTo,
          deco: Decoration.replace({
            widget: new KatexWidget(texBody, isBlock, innerOffset),
            block: isBlock,
          }),
          isReplace: true,
        });
        replacedMathRanges.push({ from: replaceFrom, to: replaceTo });
      }
    }
  }

  const isInsideReplacedMath = (from: number, to: number) =>
    replacedMathRanges.some((r) => from >= r.from && to <= r.to);

  // 3. Per-line rich styling for body lines
  let listMode: "itemize" | "enumerate" | null = null;
  let enumCounter = 0;

  for (let ln = bodyStartLine; ln <= doc.lines; ln++) {
    const line = doc.line(ln);
    const text = line.text;
    const trimmed = text.trim();
    const info = infos?.[ln - 1];

    if (isInsideReplacedMath(line.from, line.to)) continue;

    // Style LTR code/table containers subtly
    if (info?.zone === "ltr-env") {
      if (info.envName === "lstlisting" || info.envName === "verbatim") {
        pending.push({
          from: line.from,
          to: line.from,
          deco: Decoration.line({ class: "cm-rich-codeblock-line" }),
          isReplace: false,
        });
      } else if (
        info.envName === "tabular" ||
        info.envName === "tabularx" ||
        info.envName === "longtable"
      ) {
        pending.push({
          from: line.from,
          to: line.from,
          deco: Decoration.line({ class: "cm-rich-table-line" }),
          isReplace: false,
        });
      }
      continue;
    }

    if (trimmed.startsWith("%")) {
      pending.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: "cm-rich-comment-line" }),
        isReplace: false,
      });
      continue;
    }

    // Track itemize / enumerate environments
    if (/^\\begin\{itemize\}/.test(trimmed)) {
      listMode = "itemize";
      pending.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: "cm-rich-env-dim" }),
        isReplace: false,
      });
      continue;
    }
    if (/^\\begin\{enumerate\}/.test(trimmed)) {
      listMode = "enumerate";
      enumCounter = 0;
      pending.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: "cm-rich-env-dim" }),
        isReplace: false,
      });
      continue;
    }
    if (/^\\end\{(?:itemize|enumerate)\}/.test(trimmed)) {
      listMode = null;
      enumCounter = 0;
      pending.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: "cm-rich-env-dim" }),
        isReplace: false,
      });
      continue;
    }

    // Dim structural boilerplate commands in Rich mode
    if (
      /^\\(?:MakeHumanTitlePage|MakeProjectTitle|pagenumbering|setcounter|pagestyle|clearpage|newpage|Needspace|end\{document\})/.test(
        trimmed
      )
    ) {
      pending.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: "cm-rich-env-dim" }),
        isReplace: false,
      });
      continue;
    }

    // Headings: \section*{...}, \section{...}, \subsection*{...}, \subsubsection*{...}, \Question{...}
    const headingMatch = text.match(
      /^(\s*)\\(section|subsection|subsubsection|Question)(\*?)\{/
    );
    if (headingMatch) {
      const cmdType = headingMatch[2];
      const openBrace = headingMatch[0].length - 1;
      const closeBrace = findBalancedBrace(text, openBrace);
      const levelClass =
        cmdType === "section" || cmdType === "Question"
          ? "cm-rich-h1"
          : cmdType === "subsection"
            ? "cm-rich-h2"
            : "cm-rich-h3";

      pending.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: levelClass }),
        isReplace: false,
      });

      // Keep heading prefix, closing brace, and trailing \label{...} persistently hidden in Rich mode
      if (closeBrace !== -1) {
        const prefixEnd = line.from + openBrace + 1;
        const suffixStart = line.from + closeBrace;
        const prefixDeco =
          cmdType === "Question"
            ? Decoration.replace({ widget: new BulletWidget("سوال ") })
            : Decoration.replace({});
        pending.push({
          from: line.from,
          to: prefixEnd,
          deco: prefixDeco,
          isReplace: true,
        });
        pendingAtomic.push({
          from: line.from,
          to: prefixEnd,
          deco: Decoration.replace({}),
        });

        pending.push({
          from: suffixStart,
          to: suffixStart + 1,
          deco: Decoration.replace({}),
          isReplace: true,
        });
        pendingAtomic.push({
          from: suffixStart,
          to: suffixStart + 1,
          deco: Decoration.replace({}),
        });

        // Persistently hide trailing \label{...} on heading lines
        const restAfter = text.slice(closeBrace + 1);
        const labelMatch = restAfter.match(/^\\label\{[^{}]*\}/);
        if (labelMatch) {
          const labelEnd = suffixStart + 1 + labelMatch[0].length;
          pending.push({
            from: suffixStart + 1,
            to: labelEnd,
            deco: Decoration.replace({}),
            isReplace: true,
          });
          pendingAtomic.push({
            from: suffixStart + 1,
            to: labelEnd,
            deco: Decoration.replace({}),
          });
        }
      }
    }

    // List item prefix `\item ` (persistently hidden as bullet in Rich mode)
    const itemMatch = text.match(/^(\s*)\\item(?:\[([^\]]*)\])?\s*/);
    if (itemMatch) {
      if (listMode === "enumerate") enumCounter++;
      const bulletLabel = itemMatch[2]
        ? `${itemMatch[2]} `
        : listMode === "enumerate"
          ? `${enumCounter.toLocaleString("fa-IR")}. `
          : "• ";
      pending.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: "cm-rich-list-item" }),
        isReplace: false,
      });
      const itemFrom = line.from + itemMatch[1].length;
      const itemTo = line.from + itemMatch[0].length;
      pending.push({
        from: itemFrom,
        to: itemTo,
        deco: Decoration.replace({ widget: new BulletWidget(bulletLabel) }),
        isReplace: true,
      });
      pendingAtomic.push({
        from: itemFrom,
        to: itemTo,
        deco: Decoration.replace({}),
      });
    }

    // Inline formatting on this line: \textbf{}, \textit{}, \emph{}, \Cli{}, \texttt{}, $...$
    let pos = 0;
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === "%" && (pos === 0 || text[pos - 1] !== "\\")) break;

      // Inline math $...$ (skip display math $$ pairs cleanly)
      if (ch === "$" && (pos === 0 || text[pos - 1] !== "\\")) {
        if (text[pos + 1] === "$") {
          pos += 2;
          continue;
        }
        let end = pos + 1;
        while (end < text.length) {
          if (text[end] === "$" && text[end - 1] !== "\\") break;
          end++;
        }
        if (end < text.length && end > pos + 1) {
          const absFrom = line.from + pos;
          const absTo = line.from + end + 1;
          const expr = text.slice(pos + 1, end);
          if (!cursorOverlapsStrict(state, absFrom, absTo)) {
            pending.push({
              from: absFrom,
              to: absTo,
              deco: Decoration.replace({
                widget: new KatexWidget(expr, false, 1),
              }),
              isReplace: true,
            });
          } else {
            const mathEditMark = Decoration.mark({
              bidiIsolate: Direction.LTR,
              attributes: { dir: "ltr", class: "cm-math-editing" },
            });
            pending.push({
              from: absFrom,
              to: absTo,
              deco: mathEditMark,
              isReplace: false,
            });
            pendingIsolates.push({
              from: absFrom,
              to: absTo,
              deco: mathEditMark,
            });
          }
          pos = end + 1;
          continue;
        }
      }

      // Inline styled commands
      if (ch === "\\") {
        const inlineMatch = text
          .slice(pos)
          .match(/^\\(textbf|textit|emph|Cli|texttt)\{/);
        if (inlineMatch) {
          const cmd = inlineMatch[1];
          const openIdx = pos + inlineMatch[0].length - 1;
          const closeIdx = findBalancedBrace(text, openIdx);
          if (closeIdx !== -1) {
            const absStart = line.from + pos;
            const absInnerStart = line.from + openIdx + 1;
            const absInnerEnd = line.from + closeIdx;
            const absEnd = line.from + closeIdx + 1;

            const isCode = cmd === "Cli" || cmd === "texttt";
            const cls =
              cmd === "textbf"
                ? "cm-rich-bold"
                : cmd === "textit" || cmd === "emph"
                  ? "cm-rich-italic"
                  : "cm-rich-inline-code";

            if (absInnerEnd > absInnerStart) {
              const styleMark = isCode
                ? Decoration.mark({
                    bidiIsolate: Direction.LTR,
                    class: cls,
                    attributes: { dir: "ltr" },
                  })
                : Decoration.mark({ class: cls });
              pending.push({
                from: absInnerStart,
                to: absInnerEnd,
                deco: styleMark,
                isReplace: false,
              });
              if (isCode) {
                pendingIsolates.push({
                  from: absInnerStart,
                  to: absInnerEnd,
                  deco: styleMark,
                });
              }
            }

            if (!cursorOverlapsStrict(state, absStart, absEnd)) {
              pending.push({
                from: absStart,
                to: absInnerStart,
                deco: Decoration.replace({}),
                isReplace: true,
              });
              pending.push({
                from: absInnerEnd,
                to: absEnd,
                deco: Decoration.replace({}),
                isReplace: true,
              });
            }

            // Skip scanning inside \Cli/\texttt so shell variables like $PATH aren't parsed as math
            pos = isCode ? closeIdx + 1 : openIdx + 1;
            continue;
          }
        }
      }

      pos++;
    }

    // Inline Image Previews below image-insertion lines
    const imgMacro =
      text.match(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/) ||
      text.match(/\\LabFigure\{[^}]*\}\{([^}]+)\}\{([^}]*)\}/) ||
      text.match(/\\IncludeDiagram(?:\[[^\]]*\])?\{([^}]+)\}\{[^}]*\}\{([^}]*)\}/);

    if (imgMacro) {
      const assetRel = imgMacro[1].trim();
      const caption = imgMacro[2]?.trim() ?? "";
      if (assetRel && !assetRel.startsWith("\\")) {
        pending.push({
          from: line.to,
          to: line.to,
          deco: Decoration.widget({
            widget: new ImagePreviewWidget(assetRel, caption, texPath, extraDirs),
            block: true,
            side: 1,
          }),
          isReplace: false,
        });
      }
    }
  }

  // Sort deterministically & drop overlapping replace spans so CodeMirror never throws
  pending.sort(
    (a, b) =>
      a.from - b.from ||
      a.deco.startSide - b.deco.startSide ||
      a.to - b.to
  );

  const builder = new RangeSetBuilder<Decoration>();
  let lastReplaceEnd = -1;

  for (const item of pending) {
    if (item.isReplace) {
      if (item.from < lastReplaceEnd) continue;
      lastReplaceEnd = item.to;
    } else if (item.from < lastReplaceEnd && item.to <= lastReplaceEnd && item.from !== item.to) {
      continue;
    }
    builder.add(item.from, item.to, item.deco);
  }

  pendingAtomic.sort((a, b) => a.from - b.from || a.to - b.to);
  const atomicBuilder = new RangeSetBuilder<Decoration>();
  let lastAtomicEnd = -1;
  for (const item of pendingAtomic) {
    if (item.to <= item.from || item.from < lastAtomicEnd) continue;
    lastAtomicEnd = item.to;
    atomicBuilder.add(item.from, item.to, item.deco);
  }

  pendingIsolates.sort((a, b) => a.from - b.from || a.to - b.to);
  const isoBuilder = new RangeSetBuilder<Decoration>();
  let lastIsoEnd = -1;
  for (const item of pendingIsolates) {
    if (item.to <= item.from || item.from < lastIsoEnd) continue;
    lastIsoEnd = item.to;
    isoBuilder.add(item.from, item.to, item.deco);
  }

  return {
    decorations: builder.finish(),
    atomic: atomicBuilder.finish(),
    isolates: isoBuilder.finish(),
  };
}

/**
 * Word-like Enter key behavior in Rich mode:
 * - On a heading line (\section*{...}, \subsection*{...}, \Question{...}):
 *   jumps past closing `}` / `\label{...}` and starts a fresh paragraph line instead
 *   of breaking the heading command across two lines.
 * - On a list item (`\item ...`):
 *   - non-empty item: creates the next `\item ` automatically;
 *   - empty item: removes the empty `\item ` and exits the list cleanly.
 */
export function handleRichEnter(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (!sel.empty) return false;

  const line = view.state.doc.lineAt(sel.head);
  const text = line.text;

  // 1. Heading line: exit heading cleanly onto a new line
  const headingMatch = text.match(/^(\s*)\\(?:section|subsection|subsubsection|Question)\*?\{/);
  if (headingMatch) {
    const openBrace = headingMatch[0].length - 1;
    const closeBrace = findBalancedBrace(text, openBrace);
    if (closeBrace !== -1) {
      const rel = sel.head - line.from;
      if (rel >= openBrace + 1 && rel <= closeBrace + 1) {
        view.dispatch({
          changes: { from: line.to, to: line.to, insert: "\n" },
          selection: EditorSelection.cursor(line.to + 1),
          userEvent: "input",
        });
        return true;
      }
    }
  }

  // 2. List item line
  const itemMatch = text.match(/^(\s*)\\item(?:\[[^\]]*\])?\s*(.*)$/);
  if (itemMatch) {
    const indent = itemMatch[1];
    const body = itemMatch[2].trim();

    if (body.length === 0) {
      // Empty \item: remove it and jump past \end{itemize|enumerate} if next line closes the list
      const nextLine =
        line.number < view.state.doc.lines ? view.state.doc.line(line.number + 1) : null;
      if (nextLine && /^\s*\\end\{(?:itemize|enumerate)\}\s*$/.test(nextLine.text)) {
        // Delete the empty \item line (including its newline) and insert a fresh line after \end{...}
        const delFrom = line.from;
        const delTo = Math.min(view.state.doc.length, line.to + 1);
        const endLineEnd = nextLine.to;
        const removedLen = delTo - delFrom;
        view.dispatch({
          changes: [
            { from: delFrom, to: delTo, insert: "" },
            { from: endLineEnd, to: endLineEnd, insert: "\n" },
          ],
          selection: EditorSelection.cursor(endLineEnd - removedLen + 1),
          userEvent: "input",
        });
      } else {
        view.dispatch({
          changes: { from: line.from, to: line.to, insert: "" },
          selection: EditorSelection.cursor(line.from),
          userEvent: "input",
        });
      }
      return true;
    }

    // Non-empty \item: insert a new \item on the next line
    const insert = `\n${indent}\\item `;
    view.dispatch({
      changes: { from: sel.head, to: sel.head, insert },
      selection: EditorSelection.cursor(sel.head + insert.length),
      userEvent: "input",
    });
    return true;
  }

  return false;
}

export function richPreviewExtension(opts: RichPreviewOptions): Extension {
  const field = StateField.define<RichDecoState>({
    create(state) {
      return buildRichDecorations(state, opts);
    },
    update(value, tr) {
      if (!tr.docChanged && !tr.selection) return value;
      return buildRichDecorations(tr.state, opts);
    },
    provide: (f) => [
      EditorView.decorations.from(f, (v) => v.decorations),
      EditorView.atomicRanges.of((view) => view.state.field(f).atomic),
      EditorView.bidiIsolatedRanges.from(f, (v) => v.isolates),
    ],
  });
  return [field, Prec.high(keymap.of([{ key: "Enter", run: handleRichEnter }]))];
}

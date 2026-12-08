import { EditorState, Extension, RangeSetBuilder, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import katex from "katex";
import { findBalancedBrace, lineBidiStateField } from "./bidi";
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
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class KatexWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode: boolean,
    readonly clickTargetPos: number
  ) {
    super();
  }

  eq(other: KatexWidget): boolean {
    return (
      this.tex === other.tex &&
      this.displayMode === other.displayMode &&
      this.clickTargetPos === other.clickTargetPos
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.displayMode ? "div" : "span");
    el.className = this.displayMode ? "cm-math-block-widget" : "cm-math-inline-widget";
    el.setAttribute("dir", "ltr");

    try {
      katex.render(this.tex, el, {
        displayMode: this.displayMode,
        throwOnError: false,
        strict: false,
        trust: false,
      });
    } catch {
      el.textContent = this.tex;
      el.classList.add("cm-math-fallback");
    }

    el.addEventListener("mousedown", (e) => {
      // Allow Ctrl+Click to bubble for SyncTeX
      if (e instanceof MouseEvent && (e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      view.dispatch({
        selection: { anchor: this.clickTargetPos },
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

  toDOM(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-image-preview-card";
    wrap.setAttribute("dir", "rtl");

    const imgWrap = document.createElement("div");
    imgWrap.className = "cm-image-preview-frame";

    const status = document.createElement("span");
    status.className = "cm-image-preview-meta";
    status.setAttribute("dir", "ltr");
    status.textContent = this.assetRel;
    imgWrap.appendChild(status);

    wrap.appendChild(imgWrap);

    if (this.caption) {
      const cap = document.createElement("div");
      cap.className = "cm-image-preview-caption";
      cap.textContent = this.caption;
      wrap.appendChild(cap);
    }

    if (this.texFilePath && isTauri()) {
      const cacheKey = `${this.texFilePath}::${this.assetRel}`;
      const renderImg = (dataUrl: string | null) => {
        if (!dataUrl) return;
        imgWrap.innerHTML = "";
        const img = document.createElement("img");
        img.src = dataUrl;
        img.alt = this.caption || this.assetRel;
        img.className = "cm-image-preview-img";
        imgWrap.appendChild(img);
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

    return wrap;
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

function cursorOverlaps(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function buildRichDecorations(state: EditorState, opts: RichPreviewOptions): DecorationSet {
  const doc = state.doc;
  const fullText = doc.toString();
  const pending: PendingDeco[] = [];
  const infos = state.field(lineBidiStateField, false);
  const extraDirs = extractGraphicsPaths(fullText);
  const texPath = opts.getTexFilePath();

  let bodyStartLine = 1;

  // 1. Fold preamble up to \begin{document} (always folded in Rich mode; click "Edit Preamble (Code)" to edit raw preamble)
  const beginDocIdx = fullText.indexOf("\\begin{document}");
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
    }
  }

  // Track lines already replaced by multi-line display math blocks
  const replacedMathRanges: Array<{ from: number; to: number }> = [];

  // 2. Display math blocks: \[...\] and \begin{align*|equation*|gather*}...\end{...}
  const displayMathRe =
    /(?:^|[^\\])\\\[([\s\S]*?)\\\]|\\begin\{(align\*?|equation\*?|gather\*?|multline\*?)\}([\s\S]*?)\\end\{\2\}/gm;
  let dm: RegExpExecArray | null;
  while ((dm = displayMathRe.exec(fullText)) !== null) {
    const rawStart = dm[0].startsWith("\\") ? dm.index : dm.index + 1;
    const rawEnd = dm.index + dm[0].length;
    if (beginDocIdx !== -1 && rawStart < beginDocIdx) continue;

    if (!cursorOverlaps(state, rawStart, rawEnd)) {
      const texBody =
        dm[1] !== undefined
          ? dm[1].trim()
          : `\\begin{${dm[2]}}${dm[3]}\\end{${dm[2]}}`;
      if (texBody.length > 0) {
        const isMultiLine = doc.lineAt(rawStart).number !== doc.lineAt(rawEnd).number;
        pending.push({
          from: rawStart,
          to: rawEnd,
          deco: Decoration.replace({
            widget: new KatexWidget(texBody, true, rawStart + 2),
            block: isMultiLine,
          }),
          isReplace: true,
        });
        replacedMathRanges.push({ from: rawStart, to: rawEnd });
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

      if (closeBrace !== -1 && !cursorOverlaps(state, line.from, line.to)) {
        const prefixEnd = line.from + openBrace + 1;
        const suffixStart = line.from + closeBrace;
        if (cmdType === "Question") {
          pending.push({
            from: line.from,
            to: prefixEnd,
            deco: Decoration.replace({ widget: new BulletWidget("سوال ") }),
            isReplace: true,
          });
        } else {
          pending.push({
            from: line.from,
            to: prefixEnd,
            deco: Decoration.replace({}),
            isReplace: true,
          });
        }
        pending.push({
          from: suffixStart,
          to: suffixStart + 1,
          deco: Decoration.replace({}),
          isReplace: true,
        });
        // Also hide trailing \label{...} on heading lines when cursor is elsewhere
        const restAfter = text.slice(closeBrace + 1);
        const labelMatch = restAfter.match(/^\\label\{[^{}]*\}/);
        if (labelMatch) {
          pending.push({
            from: suffixStart + 1,
            to: suffixStart + 1 + labelMatch[0].length,
            deco: Decoration.replace({}),
            isReplace: true,
          });
        }
      }
    }

    // List item prefix `\item `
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
      if (!cursorOverlaps(state, itemFrom, itemTo)) {
        pending.push({
          from: itemFrom,
          to: itemTo,
          deco: Decoration.replace({ widget: new BulletWidget(bulletLabel) }),
          isReplace: true,
        });
      }
    }

    // Inline formatting on this line: \textbf{}, \textit{}, \emph{}, \Cli{}, \texttt{}, $...$
    let pos = 0;
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === "%" && (pos === 0 || text[pos - 1] !== "\\")) break;

      // Inline math $...$
      if (ch === "$" && (pos === 0 || text[pos - 1] !== "\\") && text[pos + 1] !== "$") {
        let end = pos + 1;
        while (end < text.length) {
          if (text[end] === "$" && text[end - 1] !== "\\") break;
          end++;
        }
        if (end < text.length && end > pos + 1) {
          const absFrom = line.from + pos;
          const absTo = line.from + end + 1;
          const expr = text.slice(pos + 1, end);
          if (!cursorOverlaps(state, absFrom, absTo)) {
            pending.push({
              from: absFrom,
              to: absTo,
              deco: Decoration.replace({
                widget: new KatexWidget(expr, false, absFrom + 1),
              }),
              isReplace: true,
            });
          } else {
            pending.push({
              from: absFrom,
              to: absTo,
              deco: Decoration.mark({
                attributes: { dir: "ltr", class: "cm-math-editing" },
              }),
              isReplace: false,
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

            const cls =
              cmd === "textbf"
                ? "cm-rich-bold"
                : cmd === "textit" || cmd === "emph"
                  ? "cm-rich-italic"
                  : "cm-rich-inline-code";

            if (absInnerEnd > absInnerStart) {
              pending.push({
                from: absInnerStart,
                to: absInnerEnd,
                deco: Decoration.mark({
                  class: cls,
                  attributes:
                    cmd === "Cli" || cmd === "texttt" ? { dir: "ltr" } : undefined,
                }),
                isReplace: false,
              });
            }

            if (!cursorOverlaps(state, absStart, absEnd)) {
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

            pos = openIdx + 1; // keep scanning inside for nested \lr or $...$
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

  return builder.finish();
}

export function richPreviewExtension(opts: RichPreviewOptions): Extension {
  const field = StateField.define<DecorationSet>({
    create(state) {
      return buildRichDecorations(state, opts);
    },
    update(value, tr) {
      if (!tr.docChanged && !tr.selection) return value;
      return buildRichDecorations(tr.state, opts);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return [field];
}

import type { Diagnostic } from "../api/tauriBridge";
import { icons } from "./icons";

export interface ErrorBarHandle {
  element: HTMLElement;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  update: (diagnostics: Diagnostic[], rawLog: string) => void;
}

const MIN_HEIGHT = 110;
const DEFAULT_HEIGHT = 200;

export function createErrorBar(
  onJumpToDiagnostic: (file: string | null, line: number) => void
): ErrorBarHandle {
  const panel = document.createElement("section");
  panel.className = "error-bar";
  panel.hidden = true;
  panel.style.height = `${DEFAULT_HEIGHT}px`;

  panel.innerHTML = `
    <div class="error-bar-resize-handle" data-role="resize-handle" title="Drag up or down to resize log panel">
      <span class="error-bar-grip"></span>
    </div>
    <div class="error-bar-head">
      <div class="error-bar-tabs">
        <button type="button" class="eb-tab active" data-tab="list">Diagnostics</button>
        <button type="button" class="eb-tab" data-tab="log">Raw XeLaTeX Log</button>
      </div>
      <div class="error-bar-actions">
        <button type="button" class="icon-btn-sm" data-act="expand" title="Expand / Restore log height">${icons.chevronUp}</button>
        <button type="button" class="icon-btn-sm" data-act="close" title="Close">${icons.close}</button>
      </div>
    </div>
    <div class="error-bar-list" data-role="list"></div>
    <pre class="error-bar-log" data-role="log" hidden></pre>
  `;

  const resizeHandle = panel.querySelector<HTMLElement>('[data-role="resize-handle"]')!;
  const expandBtn = panel.querySelector<HTMLButtonElement>('[data-act="expand"]')!;
  const listEl = panel.querySelector<HTMLElement>('[data-role="list"]')!;
  const logEl = panel.querySelector<HTMLElement>('[data-role="log"]')!;
  const tabs = panel.querySelectorAll<HTMLButtonElement>(".eb-tab");

  let savedHeight = DEFAULT_HEIGHT;
  let expanded = false;

  const getMaxHeight = () => {
    const parentH = panel.parentElement?.clientHeight || window.innerHeight;
    return Math.max(260, Math.floor(parentH * 0.78));
  };

  const applyHeight = (h: number) => {
    const clamped = Math.max(MIN_HEIGHT, Math.min(getMaxHeight(), Math.round(h)));
    panel.style.height = `${clamped}px`;
    return clamped;
  };

  const updateExpandIcon = () => {
    expandBtn.innerHTML = expanded ? icons.chevronDown : icons.chevronUp;
    expandBtn.title = expanded ? "Restore log height" : "Expand log panel";
  };

  // Drag handle to pull the error bar up/down smoothly
  let dragging = false;
  let startY = 0;
  let startHeight = DEFAULT_HEIGHT;

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    resizeHandle.classList.remove("is-dragging");
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  };

  resizeHandle.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    startY = e.clientY;
    startHeight = panel.getBoundingClientRect().height || savedHeight;
    resizeHandle.classList.add("is-dragging");
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const deltaY = startY - e.clientY;
    const next = applyHeight(startHeight + deltaY);
    savedHeight = next;
    expanded = next >= getMaxHeight() * 0.85;
    updateExpandIcon();
  });

  window.addEventListener("mouseup", endDrag);
  window.addEventListener("blur", endDrag);

  expandBtn.addEventListener("click", () => {
    if (expanded) {
      expanded = false;
      applyHeight(Math.min(savedHeight, DEFAULT_HEIGHT));
    } else {
      savedHeight = panel.getBoundingClientRect().height || DEFAULT_HEIGHT;
      expanded = true;
      applyHeight(Math.floor(getMaxHeight() * 0.85));
    }
    updateExpandIcon();
  });

  tabs.forEach((t) => {
    t.addEventListener("click", () => {
      tabs.forEach((x) => x.classList.toggle("active", x === t));
      const isLog = t.dataset.tab === "log";
      listEl.hidden = isLog;
      logEl.hidden = !isLog;
    });
  });

  panel.querySelector('[data-act="close"]')?.addEventListener("click", () => {
    panel.hidden = true;
  });

  return {
    element: panel,
    setOpen(open) {
      panel.hidden = !open;
    },
    toggle() {
      panel.hidden = !panel.hidden;
    },
    update(diagnostics, rawLog) {
      logEl.textContent = rawLog || "No compiler output yet.";
      listEl.innerHTML = "";

      if (diagnostics.length === 0) {
        const ok = document.createElement("div");
        ok.className = "eb-empty";
        ok.textContent = "No errors or warnings reported.";
        listEl.appendChild(ok);
        return;
      }

      for (const d of diagnostics) {
        const jumpable = d.line !== null;
        const row = jumpable
          ? document.createElement("button")
          : document.createElement("div");
        if (row instanceof HTMLButtonElement) {
          row.type = "button";
        }
        row.className = jumpable
          ? `eb-item eb-${d.severity}`
          : `eb-item eb-${d.severity} eb-static`;

        const badge = document.createElement("span");
        badge.className = "eb-sev";
        badge.textContent = d.severity === "error" ? "ERR" : "WARN";

        const loc = document.createElement("span");
        loc.className = "eb-loc";
        const shortFile = d.file ? d.file.split(/[\\/]/).pop() : "";
        loc.textContent = d.line !== null ? `${shortFile ? shortFile + ":" : "L"}${d.line}` : "";

        const msg = document.createElement("span");
        msg.className = "eb-msg";
        msg.textContent = d.message;

        row.append(badge, loc, msg);
        if (jumpable && d.line !== null) {
          const targetLine = d.line;
          row.addEventListener("click", () => onJumpToDiagnostic(d.file, targetLine));
        }
        listEl.appendChild(row);
      }
    },
  };
}

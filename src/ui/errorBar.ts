import type { Diagnostic } from "../api/tauriBridge";
import { icons } from "./icons";

export interface ErrorBarHandle {
  element: HTMLElement;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  update: (diagnostics: Diagnostic[], rawLog: string) => void;
}

export function createErrorBar(
  onJumpToDiagnostic: (file: string | null, line: number) => void
): ErrorBarHandle {
  const panel = document.createElement("section");
  panel.className = "error-bar";
  panel.hidden = true;

  panel.innerHTML = `
    <div class="error-bar-head">
      <div class="error-bar-tabs">
        <button type="button" class="eb-tab active" data-tab="list">Diagnostics</button>
        <button type="button" class="eb-tab" data-tab="log">Raw XeLaTeX Log</button>
      </div>
      <button type="button" class="icon-btn-sm" data-act="close" title="Close">${icons.close}</button>
    </div>
    <div class="error-bar-list" data-role="list"></div>
    <pre class="error-bar-log" data-role="log" hidden></pre>
  `;

  const listEl = panel.querySelector<HTMLElement>('[data-role="list"]')!;
  const logEl = panel.querySelector<HTMLElement>('[data-role="log"]')!;
  const tabs = panel.querySelectorAll<HTMLButtonElement>(".eb-tab");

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

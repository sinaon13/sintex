import { extractDocInfo } from "../editor/docInfo";
import { icons } from "./icons";

export interface DocInfoCardHandle {
  element: HTMLElement;
  setOpen: (open: boolean) => void;
  isOpen: () => boolean;
  refresh: (docText: string) => void;
  reset: () => void;
}

function hasBalancedBraces(value: string): boolean {
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\\" && i + 1 < value.length) {
      i++;
      continue;
    }
    if (value[i] === "{") {
      depth++;
    } else if (value[i] === "}") {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

export function createDocInfoCard(
  onUpdateField: (key: string, newValue: string) => void
): DocInfoCardHandle {
  const card = document.createElement("section");
  card.className = "docinfo-card";
  card.hidden = true;

  card.innerHTML = `
    <div class="docinfo-header">
      <span class="docinfo-title">مشخصات صفحه عنوان (Document Info)</span>
      <button type="button" class="icon-btn-sm" data-act="close" title="Close">${icons.close}</button>
    </div>
    <div class="docinfo-grid" data-role="grid"></div>
  `;

  const grid = card.querySelector<HTMLElement>('[data-role="grid"]')!;
  card.querySelector('[data-act="close"]')?.addEventListener("click", () => {
    card.hidden = true;
  });

  let activeInputKey: string | null = null;

  const refresh = (docText: string) => {
    const fields = extractDocInfo(docText);
    if (fields.length === 0) {
      grid.innerHTML = `<div class="docinfo-empty">No template metadata macros (\\CourseName, \\ProjectTitle, \\ReportAuthor, …) found in preamble.</div>`;
      return;
    }

    // Avoid rebuilding inputs while the user is actively typing inside one
    const existingKeys = [...grid.querySelectorAll<HTMLInputElement>("input")].map(
      (i) => i.dataset.key
    );
    const nextKeys = fields.map((f) => f.key);
    if (
      existingKeys.length === nextKeys.length &&
      existingKeys.every((k, idx) => k === nextKeys[idx])
    ) {
      for (const f of fields) {
        if (f.key === activeInputKey) continue;
        const input = grid.querySelector<HTMLInputElement>(`input[data-key="${f.key}"]`);
        if (input && input.value !== f.value) {
          input.value = f.value;
          input.classList.remove("is-invalid");
          input.title = "";
        }
      }
      return;
    }

    grid.innerHTML = "";
    for (const f of fields) {
      const wrap = document.createElement("label");
      wrap.className = "docinfo-field";

      const lbl = document.createElement("span");
      lbl.className = "docinfo-label";
      lbl.textContent = f.label;

      const input = document.createElement("input");
      input.type = "text";
      input.className = "docinfo-input";
      input.dataset.key = f.key;
      input.dir = f.rtl ? "rtl" : "ltr";
      input.value = f.value;

      input.addEventListener("focus", () => {
        activeInputKey = f.key;
      });
      input.addEventListener("blur", () => {
        if (activeInputKey === f.key) activeInputKey = null;
      });
      input.addEventListener("input", () => {
        if (!hasBalancedBraces(input.value)) {
          input.classList.add("is-invalid");
          input.title = "Unbalanced curly braces { } — fix to apply changes";
          return;
        }
        input.classList.remove("is-invalid");
        input.title = "";
        onUpdateField(f.key, input.value);
      });

      wrap.append(lbl, input);
      grid.appendChild(wrap);
    }
  };

  return {
    element: card,
    setOpen(open) {
      card.hidden = !open;
    },
    isOpen() {
      return !card.hidden;
    },
    refresh,
    reset() {
      activeInputKey = null;
      grid.querySelectorAll<HTMLInputElement>("input.is-invalid").forEach((el) => {
        el.classList.remove("is-invalid");
        el.title = "";
      });
    },
  };
}

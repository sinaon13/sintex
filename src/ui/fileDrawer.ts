import type { ProjectFile } from "../api/tauriBridge";
import { icons } from "./icons";

export interface FileDrawerCallbacks {
  onSelectTex: (path: string) => void;
  onSetRootTex: (path: string) => void;
  onInsertImageRel: (relPath: string) => void;
  onClose: () => void;
}

export interface FileDrawerHandle {
  element: HTMLElement;
  setOpen: (open: boolean) => void;
  isOpen: () => boolean;
  update: (files: ProjectFile[], activePath: string | null, rootPath: string | null) => void;
}

function samePath(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();
}

export function createFileDrawer(cb: FileDrawerCallbacks): FileDrawerHandle {
  const drawer = document.createElement("aside");
  drawer.className = "file-drawer";
  drawer.hidden = true;

  drawer.innerHTML = `
    <div class="drawer-header">
      <span class="drawer-title">Project Files</span>
      <button type="button" class="icon-btn-sm" data-act="close" title="Hide drawer">${icons.close}</button>
    </div>
    <div class="drawer-body" data-role="body"></div>
  `;

  drawer.querySelector('[data-act="close"]')?.addEventListener("click", cb.onClose);
  const body = drawer.querySelector<HTMLElement>('[data-role="body"]')!;

  return {
    element: drawer,
    setOpen(open) {
      drawer.hidden = !open;
    },
    isOpen() {
      return !drawer.hidden;
    },
    update(files, activePath, rootPath) {
      body.innerHTML = "";
      const texFiles = files.filter((f) => f.kind === "tex");
      const imgFiles = files.filter((f) => f.kind === "image");

      if (texFiles.length === 0 && imgFiles.length === 0) {
        const empty = document.createElement("div");
        empty.className = "drawer-empty";
        empty.textContent = "Open a .tex file to browse its folder.";
        body.appendChild(empty);
        return;
      }

      if (texFiles.length > 0) {
        const sec = document.createElement("div");
        sec.className = "drawer-section-title";
        sec.textContent = "LaTeX Files";
        body.appendChild(sec);

        for (const f of texFiles) {
          const row = document.createElement("div");
          row.className = "drawer-item";
          if (samePath(f.path, activePath)) row.classList.add("is-active");

          const nameBtn = document.createElement("button");
          nameBtn.type = "button";
          nameBtn.className = "drawer-item-name";
          nameBtn.textContent = f.rel_path;
          nameBtn.title = f.path;
          nameBtn.onclick = () => cb.onSelectTex(f.path);

          const isRoot = samePath(f.path, rootPath);
          const rootBtn = document.createElement("button");
          rootBtn.type = "button";
          rootBtn.className = isRoot ? "drawer-root-tag is-root" : "drawer-root-tag";
          rootBtn.textContent = isRoot ? "Root" : "Set root";
          rootBtn.title = isRoot
            ? "Main file compiled on Ctrl+S"
            : "Compile this file as the project root";
          rootBtn.onclick = (e) => {
            e.stopPropagation();
            cb.onSetRootTex(f.path);
          };

          row.append(nameBtn, rootBtn);
          body.appendChild(row);
        }
      }

      if (imgFiles.length > 0) {
        const sec = document.createElement("div");
        sec.className = "drawer-section-title";
        sec.textContent = "Images (click to insert)";
        body.appendChild(sec);

        for (const f of imgFiles) {
          const row = document.createElement("div");
          row.className = "drawer-item";

          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "drawer-item-name";
          btn.textContent = f.rel_path;
          btn.title = `Insert \\includegraphics for ${f.rel_path}`;
          btn.onclick = () => cb.onInsertImageRel(f.rel_path);

          row.appendChild(btn);
          body.appendChild(row);
        }
      }
    },
  };
}

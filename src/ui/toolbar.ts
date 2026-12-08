import type { EditorMode } from "../editor/createEditor";

export type CompileStatusState =
  | { kind: "idle" }
  | { kind: "building" }
  | { kind: "ok"; elapsedMs: number; passes: number; warnings: number }
  | { kind: "error"; errors: number; warnings: number };

export interface ToolbarCallbacks {
  onToggleDrawer: () => void;
  onOpenFile: () => void;
  onNewTemplate: (tpl: "human" | "formal" | "blank") => void;
  onSaveAndCompile: (forceTwoPass?: boolean) => void;
  onModeChange: (mode: EditorMode) => void;
  onHeading: (level: 1 | 2 | 3) => void;
  onBold: () => void;
  onItalic: () => void;
  onList: (ordered: boolean) => void;
  onWrapLr: () => void;
  onInlineMath: () => void;
  onDisplayMath: () => void;
  onInsertTable: (style: "persian" | "latin") => void;
  onInsertImage: () => void;
  onInsertZwnj: () => void;
  onToggleAutoLr: () => void;
  onToggleShowZwnj: () => void;
  onToggleDocInfo: () => void;
  onSwapPanes: () => void;
  onToggleTheme: () => void;
  onToggleErrors: () => void;
}

export interface ToolbarHandle {
  element: HTMLElement;
  setFileName: (name: string, dirty: boolean) => void;
  setMode: (mode: EditorMode) => void;
  setAutoLr: (enabled: boolean) => void;
  setShowZwnj: (visible: boolean) => void;
  setTheme: (theme: "light" | "dark") => void;
  setDrawerBadge: (count: number) => void;
  setCompileStatus: (status: CompileStatusState) => void;
}

export function createToolbar(cb: ToolbarCallbacks): ToolbarHandle {
  const bar = document.createElement("header");
  bar.className = "toolbar";

  bar.innerHTML = `
    <div class="tb-group tb-left">
      <button type="button" class="tb-btn tb-icon-btn" data-act="drawer" title="Project files drawer (Ctrl+B)">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/></svg>
        <span class="tb-badge" data-role="drawer-badge" hidden></span>
      </button>

      <div class="tb-dropdown" data-dropdown="file">
        <button type="button" class="tb-btn tb-menu-trigger" data-trigger="file">
          <span class="brand-dot"></span>
          <span>File</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
        <div class="tb-menu" data-menu="file" hidden>
          <button type="button" data-act="open">Open .tex file… <kbd>Ctrl+O</kbd></button>
          <div class="tb-menu-sep"></div>
          <div class="tb-menu-label">New from Template</div>
          <button type="button" data-act="new-human">Colored / Human Report (Sharif)</button>
          <button type="button" data-act="new-formal">Formal Academic Report</button>
          <button type="button" data-act="new-blank">Blank XePersian Document</button>
          <div class="tb-menu-sep"></div>
          <button type="button" data-act="save">Save &amp; Compile <kbd>Ctrl+S</kbd></button>
          <button type="button" data-act="build-2x">Full 2-Pass Build <kbd>Ctrl+Shift+S</kbd></button>
        </div>
      </div>

      <button type="button" class="tb-btn tb-docinfo-btn" data-act="docinfo" title="Edit title-page info (Course, Title, Author, ID)">
        Info
      </button>

      <span class="tb-filename" data-role="filename" title="Active document">Untitled.tex</span>
    </div>

    <div class="tb-group tb-center">
      <div class="mode-switch" title="Switch between Rich Word-lite and Raw Code (Ctrl+E)">
        <button type="button" class="mode-opt active" data-mode="rich">Rich</button>
        <button type="button" class="mode-opt" data-mode="code">Code</button>
      </div>

      <span class="tb-sep"></span>

      <div class="tb-format-bar">
        <button type="button" class="tb-btn tb-fmt" data-act="h1" title="Section Heading (سوال / بخش)">H1</button>
        <button type="button" class="tb-btn tb-fmt" data-act="h2" title="Subsection Heading">H2</button>
        <button type="button" class="tb-btn tb-fmt" data-act="bold" title="Bold (\\textbf)"><b>B</b></button>
        <button type="button" class="tb-btn tb-fmt" data-act="italic" title="Italic (\\textit)"><i>I</i></button>
        <button type="button" class="tb-btn tb-fmt" data-act="ul" title="Bullet List (itemize)">•≡</button>
        <button type="button" class="tb-btn tb-fmt" data-act="ol" title="Numbered List (enumerate)">1.</button>
        <button type="button" class="tb-btn tb-fmt tb-lr-btn" data-act="lr" title="Wrap selection in \\lr{...}">EN</button>
        <button type="button" class="tb-btn tb-fmt" data-act="math-inline" title="Inline Math ($...$)">$x$</button>
        <button type="button" class="tb-btn tb-fmt" data-act="math-display" title="Display Math (\\[...\\])">∑</button>

        <div class="tb-dropdown" data-dropdown="table">
          <button type="button" class="tb-btn tb-fmt" data-trigger="table" title="Insert styled template table">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="9" y1="10" x2="9" y2="20"/><line x1="15" y1="10" x2="15" y2="20"/></svg>
          </button>
          <div class="tb-menu" data-menu="table" hidden>
            <button type="button" data-act="table-fa">Persian Table (RTL, bordered)</button>
            <button type="button" data-act="table-en">English Table (latin, bordered)</button>
          </div>
        </div>

        <button type="button" class="tb-btn tb-fmt" data-act="image" title="Insert Image / Figure">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><polyline points="21 15 16 10 5 20"/></svg>
        </button>
      </div>

      <span class="tb-sep"></span>

      <button type="button" class="tb-pill active" data-act="toggle-autolr" title="Auto-wrap English words in \\lr{} while typing in Rich mode">
        Auto-EN
      </button>
      <button type="button" class="tb-pill" data-act="toggle-zwnj" title="Show subtle dots on نیم‌فاصله (ZWNJ). Right-click or Shift+Space to insert.">
        ‌نیم‌فاصله
      </button>
    </div>

    <div class="tb-group tb-right">
      <button type="button" class="tb-btn tb-icon-btn" data-act="swap" title="Swap Editor & PDF panes">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 2 21 6 17 10"/><line x1="3" y1="6" x2="21" y2="6"/><polyline points="7 22 3 18 7 14"/><line x1="21" y1="18" x2="3" y2="18"/></svg>
      </button>
      <button type="button" class="tb-btn tb-icon-btn" data-act="theme" data-role="theme-btn" title="Toggle Light / Dark theme">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
      </button>
      <button type="button" class="tb-status-pill" data-act="errors" data-role="status-pill" hidden></button>
      <button type="button" class="tb-compile-btn" data-act="compile" title="Save & Compile with XeLaTeX (Ctrl+S)">
        <span class="compile-dot" data-role="compile-dot"></span>
        <span data-role="compile-text">Compile</span>
      </button>
    </div>
  `;

  // Dropdown management
  const closeAllMenus = () => {
    bar.querySelectorAll<HTMLElement>(".tb-menu").forEach((m) => (m.hidden = true));
  };

  bar.querySelectorAll<HTMLElement>("[data-trigger]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const key = btn.dataset.trigger;
      const menu = bar.querySelector<HTMLElement>(`[data-menu="${key}"]`);
      if (!menu) return;
      const wasHidden = menu.hidden;
      closeAllMenus();
      if (wasHidden) {
        const rect = btn.getBoundingClientRect();
        menu.style.top = `${Math.round(rect.bottom + 4)}px`;
        menu.style.left = `${Math.round(Math.min(rect.left, window.innerWidth - 240))}px`;
        menu.hidden = false;
      }
    });
  });

  document.addEventListener("click", closeAllMenus);

  // Wire buttons
  const onClick = (act: string, fn: () => void) => {
    bar.querySelector(`[data-act="${act}"]`)?.addEventListener("click", () => {
      closeAllMenus();
      fn();
    });
  };

  onClick("drawer", cb.onToggleDrawer);
  onClick("open", cb.onOpenFile);
  onClick("new-human", () => cb.onNewTemplate("human"));
  onClick("new-formal", () => cb.onNewTemplate("formal"));
  onClick("new-blank", () => cb.onNewTemplate("blank"));
  onClick("save", () => cb.onSaveAndCompile(false));
  onClick("build-2x", () => cb.onSaveAndCompile(true));
  onClick("compile", () => cb.onSaveAndCompile(false));
  onClick("docinfo", cb.onToggleDocInfo);
  onClick("h1", () => cb.onHeading(1));
  onClick("h2", () => cb.onHeading(2));
  onClick("bold", cb.onBold);
  onClick("italic", cb.onItalic);
  onClick("ul", () => cb.onList(false));
  onClick("ol", () => cb.onList(true));
  onClick("lr", cb.onWrapLr);
  onClick("math-inline", cb.onInlineMath);
  onClick("math-display", cb.onDisplayMath);
  onClick("table-fa", () => cb.onInsertTable("persian"));
  onClick("table-en", () => cb.onInsertTable("latin"));
  onClick("image", cb.onInsertImage);
  onClick("toggle-autolr", cb.onToggleAutoLr);
  onClick("toggle-zwnj", cb.onToggleShowZwnj);
  onClick("swap", cb.onSwapPanes);
  onClick("theme", cb.onToggleTheme);
  onClick("errors", cb.onToggleErrors);

  // Right-clicking ZWNJ pill inserts a ZWNJ directly
  bar.querySelector('[data-act="toggle-zwnj"]')?.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    cb.onInsertZwnj();
  });

  bar.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const m = btn.dataset.mode as EditorMode;
      cb.onModeChange(m);
    });
  });

  const filenameEl = bar.querySelector<HTMLElement>('[data-role="filename"]')!;
  const drawerBadgeEl = bar.querySelector<HTMLElement>('[data-role="drawer-badge"]')!;
  const autoLrBtn = bar.querySelector<HTMLElement>('[data-act="toggle-autolr"]')!;
  const zwnjBtn = bar.querySelector<HTMLElement>('[data-act="toggle-zwnj"]')!;
  const themeBtn = bar.querySelector<HTMLElement>('[data-role="theme-btn"]')!;
  const statusPill = bar.querySelector<HTMLElement>('[data-role="status-pill"]')!;
  const compileBtn = bar.querySelector<HTMLButtonElement>('[data-act="compile"]')!;
  const compileText = bar.querySelector<HTMLElement>('[data-role="compile-text"]')!;

  return {
    element: bar,
    setFileName(name, dirty) {
      filenameEl.textContent = dirty ? `${name} •` : name;
      filenameEl.classList.toggle("is-dirty", dirty);
    },
    setMode(mode) {
      bar.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => {
        b.classList.toggle("active", b.dataset.mode === mode);
      });
    },
    setAutoLr(enabled) {
      autoLrBtn.classList.toggle("active", enabled);
    },
    setShowZwnj(visible) {
      zwnjBtn.classList.toggle("active", visible);
    },
    setTheme(theme) {
      themeBtn.innerHTML =
        theme === "dark"
          ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`
          : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
    },
    setDrawerBadge(count) {
      if (count > 1) {
        drawerBadgeEl.hidden = false;
        drawerBadgeEl.textContent = String(count);
      } else {
        drawerBadgeEl.hidden = true;
      }
    },
    setCompileStatus(status) {
      compileBtn.classList.remove("is-building", "is-ok", "is-error");
      if (status.kind === "idle") {
        compileText.textContent = "Compile";
        statusPill.hidden = true;
      } else if (status.kind === "building") {
        compileBtn.classList.add("is-building");
        compileText.textContent = "Building…";
      } else if (status.kind === "ok") {
        compileBtn.classList.add("is-ok");
        const sec = (status.elapsedMs / 1000).toFixed(1);
        compileText.textContent =
          status.passes > 1 ? `Built (${sec}s · 2×)` : `Built (${sec}s)`;
        if (status.warnings > 0) {
          statusPill.hidden = false;
          statusPill.className = "tb-status-pill is-warn";
          statusPill.textContent = `${status.warnings} warn`;
        } else {
          statusPill.hidden = true;
        }
      } else {
        compileBtn.classList.add("is-error");
        compileText.textContent = "Failed";
        statusPill.hidden = false;
        statusPill.className = "tb-status-pill is-err";
        statusPill.textContent = `${status.errors} error${status.errors === 1 ? "" : "s"}`;
      }
    },
  };
}

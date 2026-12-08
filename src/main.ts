import "@fontsource-variable/vazirmatn";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "katex/dist/katex.min.css";
import "./styles/theme.css";
import "./styles/app.css";

import {
  checkTexEnvironment,
  compileTex,
  copyImageToProject,
  createFromTemplate,
  isTauri,
  listProjectFiles,
  pickImageFile,
  pickOpenTexFile,
  pickSaveTexFile,
  readBinaryBase64,
  readTextFile,
  synctexForward,
  synctexReverse,
  writeTextFile,
  type ProjectFile,
} from "./api/tauriBridge";
import { createSinTeXEditor, type EditorMode } from "./editor/createEditor";
import { extractDocInfo } from "./editor/docInfo";
import {
  applyHeading,
  insertDisplayMath,
  insertFigureSnippet,
  insertInlineMath,
  insertList,
  insertTemplateTable,
  toggleWrapCommand,
} from "./editor/latexActions";
import { insertZwnj } from "./editor/zwnj";
import { createPdfViewer } from "./pdf/pdfViewer";
import { createDocInfoCard } from "./ui/docInfoCard";
import { createErrorBar } from "./ui/errorBar";
import { createFileDrawer } from "./ui/fileDrawer";
import { initSplitPane } from "./ui/splitPane";
import { createToolbar } from "./ui/toolbar";

const WELCOME_DOC = `% !TEX program = xelatex
% !TEX encoding = UTF-8 Unicode
\\documentclass[11pt,a4paper]{article}
\\usepackage[a4paper,margin=2.3cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{xcolor}
\\usepackage{xepersian}
\\settextfont[Scale=1.0]{Sahel}
\\setlatintextfont[Scale=0.95]{Times New Roman}

\\newcommand{\\CourseName}{نام درس}
\\newcommand{\\ProjectTitle}{تمرین اول}
\\newcommand{\\ReportAuthor}{سینا اصولی‌نژاد}
\\newcommand{\\StudentID}{402170884}
\\newcommand{\\InstructorName}{نام استاد}
\\newcommand{\\AcademicTerm}{نیم‌سال اول ۱۴۰۵--۱۴۰۶}

\\begin{document}

\\section*{خوش آمدید به \\lr{SinTeX}}

این ویرایشگر برای نوشتن و ویرایش گزارش‌های دو‌زبانه فارسی و انگلیسی در \\lr{XeLaTeX} ساخته شده است. در حالت \\lr{Rich}، عبارات انگلیسی مثل \\lr{Packet Tracer} یا (\\lr{FIFO}) بدون نمایش کروشه‌های اضافه ویرایش می‌شوند و با تایپ کلمه انگلیسی جدید، تگ \\lr{lr} خودکار ساخته می‌شود.

\\subsection*{امکانات کلیدی}
\\begin{itemize}
  \\item جابه‌جایی سریع بین حالت \\lr{Rich} و \\lr{Code} با کلید \\lr{Ctrl+E}
  \\item ذخیره و کامپایل خودکار با \\lr{Ctrl+S} (با تشخیص هوشمند اجرای دوم برای شماره صفحات)
  \\item پرش دوطرفه بین متن و خروجی \\lr{PDF} با \\lr{Ctrl+Click}
  \\item درج نیم‌فاصله با \\lr{Shift+Space}
\\end{itemize}

یک رابطه ریاضی نمونه (روی آن کلیک کنید تا کد \\lr{LaTeX} باز شود):
\\[
L(\\mathbf{w}) = \\frac{1}{2n} \\|\\mathbf{y} - X\\mathbf{w}\\|^2
\\]

برای شروع، از منوی \\lr{File} یک فایل \\lr{.tex} باز کنید یا یک گزارش جدید از قالب بسازید.

\\end{document}
`;

interface AppState {
  activeFilePath: string | null;
  rootTexPath: string | null;
  projectRootDir: string | null;
  pdfPath: string | null;
  projectFiles: ProjectFile[];
  dirty: boolean;
  mode: EditorMode;
  autoLr: boolean;
  showZwnj: boolean;
  theme: "light" | "dark";
}

function baseName(p: string | null): string {
  if (!p) return "Untitled.tex";
  return p.split(/[\\/]/).pop() || p;
}

function samePath(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();
}

function ensureTexExtension(p: string): string {
  return /\.tex$/i.test(p) ? p : `${p}.tex`;
}

function bootstrap(): void {
  const appRoot = document.getElementById("app")!;
  const savedTheme =
    (localStorage.getItem("sintex-theme") as "light" | "dark" | null) || "light";
  document.documentElement.dataset.theme = savedTheme;

  const state: AppState = {
    activeFilePath: null,
    rootTexPath: null,
    projectRootDir: null,
    pdfPath: null,
    projectFiles: [],
    dirty: false,
    mode: "rich",
    autoLr: true,
    showZwnj: false,
    theme: savedTheme,
  };

  let compileSeq = 0;

  const shell = document.createElement("div");
  shell.className = "app-shell";

  const envBanner = document.createElement("div");
  envBanner.className = "env-banner";
  envBanner.hidden = true;

  const workspace = document.createElement("div");
  workspace.className = "workspace-body";

  const splitContainer = document.createElement("div");
  splitContainer.className = "split-container";

  const editorPane = document.createElement("div");
  editorPane.className = "editor-pane";

  const editorHost = document.createElement("div");
  editorHost.className = "editor-host";

  const splitHandle = document.createElement("div");
  splitHandle.className = "split-handle";

  const pdfPane = document.createElement("div");
  pdfPane.className = "pdf-pane";

  // Forward declarations wired via closures
  let editorHandle!: ReturnType<typeof createSinTeXEditor>;
  let toolbarHandle!: ReturnType<typeof createToolbar>;
  let pdfHandle!: ReturnType<typeof createPdfViewer>;
  let drawerHandle!: ReturnType<typeof createFileDrawer>;
  let docInfoHandle!: ReturnType<typeof createDocInfoCard>;
  let errorBarHandle!: ReturnType<typeof createErrorBar>;
  let splitHandleApi!: ReturnType<typeof initSplitPane>;

  const showError = (file: string | null, err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    errorBarHandle.update(
      [{ severity: "error", file, line: null, message: msg }],
      msg
    );
    errorBarHandle.setOpen(true);
  };

  const syncTitle = () => {
    const name = baseName(state.activeFilePath);
    toolbarHandle.setFileName(name, state.dirty);
    document.title = `${state.dirty ? "• " : ""}${name} — SinTeX`;
  };

  const ensureSavedBeforeSwitch = async (): Promise<boolean> => {
    if (!state.dirty) return true;
    if (state.activeFilePath && isTauri()) {
      try {
        await writeTextFile(state.activeFilePath, editorHandle.getDocument());
        state.dirty = false;
        syncTitle();
        return true;
      } catch (err) {
        showError(state.activeFilePath, err);
        return false;
      }
    }
    return window.confirm(
      "You have unsaved changes in the current document. Discard them and continue?"
    );
  };

  const refreshProjectFolder = async (texOrDirPath: string) => {
    if (!isTauri()) return;
    try {
      const listing = await listProjectFiles(texOrDirPath);
      state.projectRootDir = listing.root_dir;
      state.projectFiles = listing.files;
      if (
        !state.rootTexPath ||
        !listing.files.some((f) => samePath(f.path, state.rootTexPath))
      ) {
        state.rootTexPath = listing.suggested_root ?? texOrDirPath;
      }
      const texCount = listing.files.filter((f) => f.kind === "tex").length;
      toolbarHandle.setDrawerBadge(texCount);
      drawerHandle.update(state.projectFiles, state.activeFilePath, state.rootTexPath);
    } catch (err) {
      console.error("Failed to list project files:", err);
    }
  };

  const loadExistingPdfIfPresent = async (rootPath: string) => {
    if (!isTauri()) return;
    const candidate = rootPath.replace(/\.tex$/i, ".pdf");
    try {
      const b64 = await readBinaryBase64(candidate);
      state.pdfPath = candidate;
      await pdfHandle.loadBase64Pdf(b64);
    } catch {
      state.pdfPath = null;
      pdfHandle.clear("Press Ctrl+S to compile this document with XeLaTeX.");
    }
  };

  const openTexPath = async (path: string, keepRoot = false): Promise<boolean> => {
    if (keepRoot && samePath(path, state.activeFilePath)) return true;
    if (!(await ensureSavedBeforeSwitch())) return false;

    let content: string;
    try {
      content = await readTextFile(path);
    } catch (err) {
      showError(path, err);
      return false;
    }

    const prevRoot = state.rootTexPath;
    state.activeFilePath = path;
    if (!keepRoot) {
      state.rootTexPath = null;
      state.projectRootDir = null;
      errorBarHandle.update([], "");
      errorBarHandle.setOpen(false);
      toolbarHandle.setCompileStatus({ kind: "idle" });
    }
    state.dirty = false;
    docInfoHandle.reset();
    editorHandle.setDocument(content);
    docInfoHandle.refresh(content);
    syncTitle();

    await refreshProjectFolder(keepRoot && state.rootTexPath ? state.rootTexPath : path);
    if (state.rootTexPath && (!keepRoot || !samePath(state.rootTexPath, prevRoot))) {
      await loadExistingPdfIfPresent(state.rootTexPath);
    }
    return true;
  };

  const handleOpenFile = async () => {
    try {
      const picked = await pickOpenTexFile();
      if (picked) await openTexPath(picked, false);
    } catch (err) {
      showError(null, err);
    }
  };

  const saveAndCompile = async (forceTwoPass = false) => {
    if (!isTauri()) {
      toolbarHandle.setCompileStatus({ kind: "error", errors: 1, warnings: 0 });
      errorBarHandle.update(
        [
          {
            severity: "error",
            file: null,
            line: null,
            message: "XeLaTeX compilation requires running the SinTeX desktop app.",
          },
        ],
        ""
      );
      errorBarHandle.setOpen(true);
      return;
    }

    const wasUntitled = !state.activeFilePath;
    if (wasUntitled) {
      try {
        const picked = await pickSaveTexFile("report.tex");
        if (!picked) return;
        state.activeFilePath = ensureTexExtension(picked);
        state.rootTexPath = state.activeFilePath;
      } catch (err) {
        showError(null, err);
        return;
      }
    }

    const activePath = state.activeFilePath!;
    try {
      await writeTextFile(activePath, editorHandle.getDocument());
      state.dirty = false;
      syncTitle();
    } catch (err) {
      showError(activePath, err);
      return;
    }

    if (wasUntitled) {
      await refreshProjectFolder(activePath);
    }

    const compileTarget = state.rootTexPath ?? activePath;
    const mySeq = ++compileSeq;
    toolbarHandle.setCompileStatus({ kind: "building" });

    try {
      const res = await compileTex(compileTarget, forceTwoPass);
      if (res.cancelled || mySeq !== compileSeq) return;

      const errors = res.diagnostics.filter((d) => d.severity === "error").length;
      const warnings = res.diagnostics.filter((d) => d.severity === "warning").length;
      errorBarHandle.update(res.diagnostics, res.raw_log);

      if (res.pdf_path && (res.success || !state.pdfPath)) {
        try {
          const b64 = await readBinaryBase64(res.pdf_path);
          if (mySeq !== compileSeq) return;
          state.pdfPath = res.pdf_path;
          await pdfHandle.loadBase64Pdf(b64);
        } catch (pdfErr) {
          console.warn("Failed to load compiled PDF:", pdfErr);
        }
      }

      if (mySeq !== compileSeq) return;

      if (res.success) {
        toolbarHandle.setCompileStatus({
          kind: "ok",
          elapsedMs: res.elapsed_ms,
          passes: res.passes,
          warnings,
        });
        if (errors === 0) errorBarHandle.setOpen(false);
      } else {
        toolbarHandle.setCompileStatus({
          kind: "error",
          errors: Math.max(1, errors),
          warnings,
        });
        errorBarHandle.setOpen(true);
      }
    } catch (err) {
      if (mySeq !== compileSeq) return;
      toolbarHandle.setCompileStatus({ kind: "error", errors: 1, warnings: 0 });
      showError(compileTarget, err);
    }
  };

  const handleForwardSync = async (line: number, column: number) => {
    if (!isTauri() || !state.activeFilePath || !state.pdfPath) return;
    try {
      const res = await synctexForward(state.activeFilePath, line, column, state.pdfPath);
      if (res.found && res.boxes.length > 0) {
        pdfHandle.highlightSyncBoxes(res.page, res.boxes);
      }
    } catch (err) {
      console.warn("Forward SyncTeX failed:", err);
    }
  };

  const handleReverseSync = async (page: number, xPt: number, yPt: number) => {
    if (!isTauri() || !state.pdfPath) return;
    try {
      const res = await synctexReverse(state.pdfPath, page, xPt, yPt);
      if (!res.found) return;
      if (res.file && !samePath(res.file, state.activeFilePath)) {
        const opened = await openTexPath(res.file, true);
        if (!opened) return;
      }
      editorHandle.jumpToLine(res.line, true);
    } catch (err) {
      console.warn("Reverse SyncTeX failed:", err);
    }
  };

  // Instantiate UI components
  toolbarHandle = createToolbar({
    onToggleDrawer() {
      drawerHandle.setOpen(!drawerHandle.isOpen());
    },
    onOpenFile() {
      void handleOpenFile();
    },
    async onNewTemplate(tpl) {
      if (!isTauri()) return;
      try {
        if (!(await ensureSavedBeforeSwitch())) return;
        const defaultName =
          tpl === "human" ? "report.tex" : tpl === "formal" ? "report_formal.tex" : "document.tex";
        const dest = await pickSaveTexFile(defaultName);
        if (!dest) return;
        const finalPath = ensureTexExtension(dest);
        const content = await createFromTemplate(tpl, finalPath);
        state.activeFilePath = finalPath;
        state.rootTexPath = finalPath;
        state.projectRootDir = null;
        state.pdfPath = null;
        state.dirty = false;
        errorBarHandle.update([], "");
        errorBarHandle.setOpen(false);
        toolbarHandle.setCompileStatus({ kind: "idle" });
        docInfoHandle.reset();
        editorHandle.setDocument(content);
        docInfoHandle.refresh(content);
        syncTitle();
        await refreshProjectFolder(finalPath);
        await saveAndCompile(true);
      } catch (err) {
        showError(null, err);
      }
    },
    onSaveAndCompile(forceTwoPass) {
      void saveAndCompile(Boolean(forceTwoPass));
    },
    onModeChange(mode) {
      state.mode = mode;
      editorHandle.setMode(mode);
      toolbarHandle.setMode(mode);
    },
    onHeading: (lvl) => applyHeading(editorHandle.view, lvl),
    onBold: () => toggleWrapCommand(editorHandle.view, "textbf"),
    onItalic: () => toggleWrapCommand(editorHandle.view, "textit"),
    onList: (ordered) => insertList(editorHandle.view, ordered),
    onWrapLr: () => toggleWrapCommand(editorHandle.view, "lr"),
    onInlineMath: () => insertInlineMath(editorHandle.view),
    onDisplayMath: () => insertDisplayMath(editorHandle.view),
    onInsertTable: (style) => insertTemplateTable(editorHandle.view, style),
    async onInsertImage() {
      try {
        const picked = await pickImageFile();
        if (!picked) return;
        const targetTex = state.rootTexPath ?? state.activeFilePath;
        if (targetTex && isTauri()) {
          const rel = await copyImageToProject(picked, targetTex);
          insertFigureSnippet(editorHandle.view, rel);
          await refreshProjectFolder(targetTex);
        } else {
          insertFigureSnippet(editorHandle.view, baseName(picked));
        }
      } catch (err) {
        showError(state.rootTexPath ?? state.activeFilePath, err);
      }
    },
    onInsertZwnj: () => {
      insertZwnj(editorHandle.view);
    },
    onToggleAutoLr() {
      state.autoLr = !state.autoLr;
      editorHandle.setAutoLr(state.autoLr);
      toolbarHandle.setAutoLr(state.autoLr);
    },
    onToggleShowZwnj() {
      state.showZwnj = !state.showZwnj;
      editorHandle.setShowZwnj(state.showZwnj);
      toolbarHandle.setShowZwnj(state.showZwnj);
    },
    onToggleDocInfo() {
      const next = !docInfoHandle.isOpen();
      docInfoHandle.setOpen(next);
      if (next) docInfoHandle.refresh(editorHandle.getDocument());
    },
    onSwapPanes() {
      splitHandleApi.setSwapped(!splitHandleApi.isSwapped());
    },
    onToggleTheme() {
      state.theme = state.theme === "light" ? "dark" : "light";
      document.documentElement.dataset.theme = state.theme;
      localStorage.setItem("sintex-theme", state.theme);
      toolbarHandle.setTheme(state.theme);
      editorHandle.setDarkTheme(state.theme === "dark");
    },
    onToggleErrors() {
      errorBarHandle.toggle();
    },
  });

  toolbarHandle.setTheme(state.theme);

  drawerHandle = createFileDrawer({
    async onSelectTex(path) {
      if (samePath(path, state.activeFilePath)) return;
      try {
        await openTexPath(path, true);
      } catch (err) {
        showError(path, err);
      }
    },
    onSetRootTex(path) {
      state.rootTexPath = path;
      drawerHandle.update(state.projectFiles, state.activeFilePath, state.rootTexPath);
      void loadExistingPdfIfPresent(path);
    },
    onInsertImageRel(relPath) {
      insertFigureSnippet(editorHandle.view, relPath);
    },
    onClose() {
      drawerHandle.setOpen(false);
    },
  });

  docInfoHandle = createDocInfoCard((key, newValue) => {
    const docText = editorHandle.getDocument();
    const fields = extractDocInfo(docText);
    const target = fields.find((f) => f.key === key);
    if (!target) return;
    editorHandle.view.dispatch({
      changes: { from: target.valueFrom, to: target.valueTo, insert: newValue },
      userEvent: "input",
    });
  });

  errorBarHandle = createErrorBar(async (file, line) => {
    try {
      if (!file || samePath(file, state.activeFilePath)) {
        editorHandle.jumpToLine(line, true);
        return;
      }
      if (!/\.tex$/i.test(file) || !isTauri()) {
        return;
      }
      const normalizedRel = file.replace(/^\.[\\/]/, "");
      const projectMatch = state.projectFiles.find(
        (f) =>
          f.kind === "tex" &&
          (samePath(f.path, file) || samePath(f.rel_path, normalizedRel))
      );
      if (!projectMatch) {
        return;
      }
      const opened = await openTexPath(projectMatch.path, true);
      if (!opened) return;
      editorHandle.jumpToLine(line, true);
    } catch (err) {
      console.warn("Failed to jump to diagnostic:", err);
    }
  });

  editorHandle = createSinTeXEditor({
    parent: editorHost,
    initialDoc: WELCOME_DOC,
    initialMode: state.mode,
    initialDarkTheme: state.theme === "dark",
    autoLr: state.autoLr,
    showZwnj: state.showZwnj,
    getTexFilePath: () => state.rootTexPath ?? state.activeFilePath,
    onDocChange(doc) {
      state.dirty = true;
      syncTitle();
      if (docInfoHandle.isOpen()) {
        docInfoHandle.refresh(doc);
      }
    },
    onCtrlClickLine(line, col) {
      void handleForwardSync(line, col);
    },
    onOpenDocInfo() {
      docInfoHandle.setOpen(true);
      docInfoHandle.refresh(editorHandle.getDocument());
    },
    onSwitchToCode() {
      state.mode = "code";
      editorHandle.setMode("code");
      toolbarHandle.setMode("code");
      editorHandle.view.focus();
    },
  });

  pdfHandle = createPdfViewer({
    container: pdfPane,
    onReverseSync(page, xPt, yPt) {
      void handleReverseSync(page, xPt, yPt);
    },
  });

  // Assemble DOM
  editorPane.append(docInfoHandle.element, editorHost, errorBarHandle.element);
  splitContainer.append(editorPane, splitHandle, pdfPane);
  workspace.append(drawerHandle.element, splitContainer);
  shell.append(toolbarHandle.element, envBanner, workspace);
  appRoot.appendChild(shell);

  splitHandleApi = initSplitPane(splitContainer, editorPane, splitHandle, pdfPane);
  docInfoHandle.refresh(WELCOME_DOC);
  syncTitle();

  // Warn before closing window with unsaved changes
  window.addEventListener("beforeunload", (e) => {
    if (state.dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  // Global keyboard shortcuts (layout-independent via e.code so Persian keyboard works)
  window.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;

    if (e.code === "KeyS") {
      e.preventDefault();
      void saveAndCompile(e.shiftKey);
    } else if (e.code === "KeyO") {
      e.preventDefault();
      void handleOpenFile();
    } else if (e.code === "KeyE") {
      e.preventDefault();
      state.mode = state.mode === "rich" ? "code" : "rich";
      editorHandle.setMode(state.mode);
      toolbarHandle.setMode(state.mode);
    } else if (e.code === "KeyB") {
      e.preventDefault();
      drawerHandle.setOpen(!drawerHandle.isOpen());
    } else if (e.code === "KeyJ") {
      e.preventDefault();
      const head = editorHandle.view.state.selection.main.head;
      const line = editorHandle.view.state.doc.lineAt(head);
      void handleForwardSync(line.number, head - line.from);
    }
  });

  // Check XeLaTeX / MiKTeX environment on startup
  void checkTexEnvironment()
    .then((env) => {
      if (!env.ok && isTauri()) {
        envBanner.hidden = false;
        envBanner.textContent = env.message;
      }
    })
    .catch((err) => {
      console.warn("Failed to check TeX environment:", err);
    });
}

bootstrap();

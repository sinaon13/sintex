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

function bootstrap(): void {
  const appRoot = document.getElementById("app")!;
  const savedTheme =
    (localStorage.getItem("sintex-theme") as "light" | "dark" | null) || "light";
  document.documentElement.dataset.theme = savedTheme;

  const state: AppState = {
    activeFilePath: null,
    rootTexPath: null,
    pdfPath: null,
    projectFiles: [],
    dirty: false,
    mode: "rich",
    autoLr: true,
    showZwnj: false,
    theme: savedTheme,
  };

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

  const syncTitle = () => {
    const name = baseName(state.activeFilePath);
    toolbarHandle.setFileName(name, state.dirty);
    document.title = `${state.dirty ? "• " : ""}${name} — SinTeX`;
  };

  const refreshProjectFolder = async (texPath: string) => {
    if (!isTauri()) return;
    try {
      const listing = await listProjectFiles(texPath);
      state.projectFiles = listing.files;
      if (!state.rootTexPath || !listing.files.some((f) => samePath(f.path, state.rootTexPath))) {
        state.rootTexPath = listing.suggested_root ?? texPath;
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

  const openTexPath = async (path: string, keepRoot = false) => {
    const content = await readTextFile(path);
    state.activeFilePath = path;
    if (!keepRoot) {
      state.rootTexPath = null;
    }
    state.dirty = false;
    editorHandle.setDocument(content);
    docInfoHandle.refresh(content);
    syncTitle();
    await refreshProjectFolder(path);
    if (state.rootTexPath) {
      await loadExistingPdfIfPresent(state.rootTexPath);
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

    if (!state.activeFilePath) {
      const picked = await pickSaveTexFile("report.tex");
      if (!picked) return;
      state.activeFilePath = picked.endsWith(".tex") ? picked : `${picked}.tex`;
      state.rootTexPath = state.activeFilePath;
    }

    try {
      await writeTextFile(state.activeFilePath, editorHandle.getDocument());
      state.dirty = false;
      syncTitle();
    } catch (err) {
      errorBarHandle.update(
        [{ severity: "error", file: state.activeFilePath, line: null, message: String(err) }],
        String(err)
      );
      errorBarHandle.setOpen(true);
      return;
    }

    const compileTarget = state.rootTexPath ?? state.activeFilePath;
    toolbarHandle.setCompileStatus({ kind: "building" });

    try {
      const res = await compileTex(compileTarget, forceTwoPass);
      if (res.cancelled) return;

      const errors = res.diagnostics.filter((d) => d.severity === "error").length;
      const warnings = res.diagnostics.filter((d) => d.severity === "warning").length;
      errorBarHandle.update(res.diagnostics, res.raw_log);

      if (res.pdf_path) {
        state.pdfPath = res.pdf_path;
        const b64 = await readBinaryBase64(res.pdf_path);
        await pdfHandle.loadBase64Pdf(b64);
      }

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
      toolbarHandle.setCompileStatus({ kind: "error", errors: 1, warnings: 0 });
      errorBarHandle.update(
        [{ severity: "error", file: compileTarget, line: null, message: String(err) }],
        String(err)
      );
      errorBarHandle.setOpen(true);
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
        // Save current buffer before switching to \input{} file if dirty
        if (state.dirty && state.activeFilePath) {
          await writeTextFile(state.activeFilePath, editorHandle.getDocument());
          state.dirty = false;
        }
        await openTexPath(res.file, true);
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
    async onOpenFile() {
      const picked = await pickOpenTexFile();
      if (picked) await openTexPath(picked, false);
    },
    async onNewTemplate(tpl) {
      if (!isTauri()) return;
      const defaultName =
        tpl === "human" ? "report.tex" : tpl === "formal" ? "report_formal.tex" : "document.tex";
      const dest = await pickSaveTexFile(defaultName);
      if (!dest) return;
      const finalPath = dest.endsWith(".tex") ? dest : `${dest}.tex`;
      const content = await createFromTemplate(tpl, finalPath);
      state.activeFilePath = finalPath;
      state.rootTexPath = finalPath;
      state.dirty = false;
      editorHandle.setDocument(content);
      docInfoHandle.refresh(content);
      syncTitle();
      await refreshProjectFolder(finalPath);
      await saveAndCompile(true);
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
      const picked = await pickImageFile();
      if (!picked) return;
      if (state.activeFilePath && isTauri()) {
        const rel = await copyImageToProject(picked, state.activeFilePath);
        insertFigureSnippet(editorHandle.view, rel);
        await refreshProjectFolder(state.activeFilePath);
      } else {
        insertFigureSnippet(editorHandle.view, baseName(picked));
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
    },
    onToggleErrors() {
      errorBarHandle.toggle();
    },
  });

  toolbarHandle.setTheme(state.theme);

  drawerHandle = createFileDrawer({
    async onSelectTex(path) {
      if (samePath(path, state.activeFilePath)) return;
      if (state.dirty && state.activeFilePath) {
        await writeTextFile(state.activeFilePath, editorHandle.getDocument());
        state.dirty = false;
      }
      await openTexPath(path, true);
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
    if (file && !samePath(file, state.activeFilePath) && isTauri()) {
      try {
        await openTexPath(file, true);
      } catch {
        // Ignore if error refers to a system .sty file
      }
    }
    editorHandle.jumpToLine(line, true);
  });

  editorHandle = createSinTeXEditor({
    parent: editorHost,
    initialDoc: WELCOME_DOC,
    initialMode: state.mode,
    autoLr: state.autoLr,
    showZwnj: state.showZwnj,
    getTexFilePath: () => state.activeFilePath,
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

  // Global keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;

    const k = e.key.toLowerCase();
    if (k === "s") {
      e.preventDefault();
      void saveAndCompile(e.shiftKey);
    } else if (k === "o") {
      e.preventDefault();
      void pickOpenTexFile().then((p) => {
        if (p) void openTexPath(p, false);
      });
    } else if (k === "e") {
      e.preventDefault();
      state.mode = state.mode === "rich" ? "code" : "rich";
      editorHandle.setMode(state.mode);
      toolbarHandle.setMode(state.mode);
    } else if (k === "b") {
      e.preventDefault();
      drawerHandle.setOpen(!drawerHandle.isOpen());
    } else if (k === "j") {
      e.preventDefault();
      const head = editorHandle.view.state.selection.main.head;
      const line = editorHandle.view.state.doc.lineAt(head);
      void handleForwardSync(line.number, head - line.from);
    }
  });

  // Check XeLaTeX / MiKTeX environment on startup
  void checkTexEnvironment().then((env) => {
    if (!env.ok && isTauri()) {
      envBanner.hidden = false;
      envBanner.textContent = env.message;
    }
  });
}

bootstrap();

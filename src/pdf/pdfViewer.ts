import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { SyncBox } from "../api/tauriBridge";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfViewerOptions {
  container: HTMLElement;
  onReverseSync: (page: number, xPt: number, yPt: number) => void;
}

export interface PdfViewerHandle {
  loadBase64Pdf: (base64: string) => Promise<void>;
  clear: (message?: string) => void;
  setZoom: (scale: number) => Promise<void>;
  fitWidth: () => Promise<void>;
  highlightSyncBoxes: (page: number, boxes: SyncBox[]) => void;
  getPageCount: () => number;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function createPdfViewer(opts: PdfViewerOptions): PdfViewerHandle {
  const root = document.createElement("div");
  root.className = "pdf-pane-inner";

  // Top slim PDF controls bar
  const bar = document.createElement("div");
  bar.className = "pdf-controls";

  const pageInfo = document.createElement("span");
  pageInfo.className = "pdf-page-info";
  pageInfo.textContent = "No PDF";

  const zoomGroup = document.createElement("div");
  zoomGroup.className = "pdf-zoom-group";

  const zoomOutBtn = document.createElement("button");
  zoomOutBtn.type = "button";
  zoomOutBtn.className = "icon-btn-sm";
  zoomOutBtn.title = "Zoom Out";
  zoomOutBtn.textContent = "−";

  const zoomLabel = document.createElement("span");
  zoomLabel.className = "pdf-zoom-label";
  zoomLabel.textContent = "100%";

  const zoomInBtn = document.createElement("button");
  zoomInBtn.type = "button";
  zoomInBtn.className = "icon-btn-sm";
  zoomInBtn.title = "Zoom In";
  zoomInBtn.textContent = "+";

  const fitBtn = document.createElement("button");
  fitBtn.type = "button";
  fitBtn.className = "pill-btn-sm";
  fitBtn.title = "Fit page width";
  fitBtn.textContent = "Fit";

  const syncHint = document.createElement("span");
  syncHint.className = "pdf-sync-hint";
  syncHint.textContent = "Ctrl+Click to jump to source";

  zoomGroup.append(zoomOutBtn, zoomLabel, zoomInBtn, fitBtn);
  bar.append(pageInfo, syncHint, zoomGroup);

  const scroller = document.createElement("div");
  scroller.className = "pdf-scroller";

  const pagesHost = document.createElement("div");
  pagesHost.className = "pdf-pages-host";
  scroller.appendChild(pagesHost);

  const emptyState = document.createElement("div");
  emptyState.className = "pdf-empty-state";
  emptyState.innerHTML = `
    <div class="pdf-empty-title">SinTeX Preview</div>
    <div class="pdf-empty-sub">Press <kbd>Ctrl+S</kbd> to compile with XeLaTeX and preview your PDF here.</div>
  `;
  scroller.appendChild(emptyState);

  root.append(bar, scroller);
  opts.container.innerHTML = "";
  opts.container.appendChild(root);

  let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
  let currentScale = 1.15;
  let autoFit = true;
  let renderToken = 0;
  const pageWrappers = new Map<number, HTMLElement>();

  const updatePageCounter = () => {
    if (!pdfDoc) {
      pageInfo.textContent = "No PDF";
      return;
    }
    const scrollMid = scroller.scrollTop + scroller.clientHeight * 0.35;
    let activePage = 1;
    for (const [pNum, el] of pageWrappers) {
      if (el.offsetTop <= scrollMid) {
        activePage = pNum;
      }
    }
    pageInfo.textContent = `Page ${activePage} / ${pdfDoc.numPages}`;
  };

  scroller.addEventListener("scroll", updatePageCounter, { passive: true });

  scroller.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        autoFit = false;
        const delta = e.deltaY < 0 ? 0.12 : -0.12;
        void setZoom(Math.min(3.0, Math.max(0.5, currentScale + delta)));
      }
    },
    { passive: false }
  );

  async function computeFitScale(doc: pdfjsLib.PDFDocumentProxy): Promise<number> {
    const firstPage = await doc.getPage(1);
    const vp = firstPage.getViewport({ scale: 1 });
    const avail = Math.max(320, scroller.clientWidth - 40);
    return Math.min(2.2, Math.max(0.55, avail / vp.width));
  }

  async function renderAllPages(preserveScroll = true): Promise<void> {
    if (!pdfDoc) return;
    const myToken = ++renderToken;
    const savedScrollTop = scroller.scrollTop;
    const savedScrollHeight = scroller.scrollHeight;

    if (autoFit) {
      currentScale = await computeFitScale(pdfDoc);
    }
    zoomLabel.textContent = `${Math.round(currentScale * 100)}%`;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const frag = document.createDocumentFragment();
    const newWrappers = new Map<number, HTMLElement>();

    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
      if (myToken !== renderToken) return;
      const page = await pdfDoc.getPage(pageNum);
      if (myToken !== renderToken) return;

      const viewport = page.getViewport({ scale: currentScale });

      const wrapper = document.createElement("div");
      wrapper.className = "pdf-page-wrapper";
      wrapper.dataset.page = String(pageNum);
      wrapper.style.width = `${viewport.width}px`;
      wrapper.style.height = `${viewport.height}px`;

      const canvas = document.createElement("canvas");
      canvas.className = "pdf-page-canvas";
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;

      const overlay = document.createElement("div");
      overlay.className = "pdf-sync-overlay";

      wrapper.append(canvas, overlay);

      // Ctrl+Click reverse SyncTeX
      wrapper.addEventListener("mousedown", (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.button !== 0) return;
        e.preventDefault();
        const rect = wrapper.getBoundingClientRect();
        const clickX = e.clientX - rect.left;
        const clickY = e.clientY - rect.top;
        // Convert viewport pixels -> 72-DPI SyncTeX points (origin top-left)
        const xPt = clickX / currentScale;
        const yPt = clickY / currentScale;
        opts.onReverseSync(pageNum, xPt, yPt);
      });

      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        await page.render({ canvasContext: ctx, viewport }).promise;
      }

      newWrappers.set(pageNum, wrapper);
      frag.appendChild(wrapper);
    }

    if (myToken !== renderToken) return;

    emptyState.style.display = "none";
    pagesHost.innerHTML = "";
    pagesHost.appendChild(frag);
    pageWrappers.clear();
    for (const [k, v] of newWrappers) pageWrappers.set(k, v);

    if (preserveScroll && savedScrollHeight > 0) {
      scroller.scrollTop = savedScrollTop;
    }
    updatePageCounter();
  }

  async function loadBase64Pdf(base64: string): Promise<void> {
    const bytes = base64ToUint8Array(base64);
    const loadingTask = pdfjsLib.getDocument({ data: bytes });
    const nextDoc = await loadingTask.promise;
    const oldDoc = pdfDoc;
    pdfDoc = nextDoc;
    await renderAllPages(oldDoc !== null);
    if (oldDoc) {
      void oldDoc.destroy();
    }
  }

  function clear(message?: string): void {
    renderToken++;
    if (pdfDoc) {
      void pdfDoc.destroy();
      pdfDoc = null;
    }
    pagesHost.innerHTML = "";
    pageWrappers.clear();
    emptyState.style.display = "flex";
    if (message) {
      const sub = emptyState.querySelector(".pdf-empty-sub");
      if (sub) sub.textContent = message;
    }
    updatePageCounter();
  }

  async function setZoom(scale: number): Promise<void> {
    currentScale = scale;
    await renderAllPages(true);
  }

  async function fitWidth(): Promise<void> {
    autoFit = true;
    await renderAllPages(true);
  }

  function highlightSyncBoxes(page: number, boxes: SyncBox[]): void {
    const wrapper = pageWrappers.get(page);
    if (!wrapper) return;
    const overlay = wrapper.querySelector(".pdf-sync-overlay");
    if (!overlay) return;

    overlay.innerHTML = "";

    let minTop = Infinity;
    for (const box of boxes) {
      const div = document.createElement("div");
      div.className = "pdf-sync-highlight";
      const left = box.x * currentScale;
      const top = box.y * currentScale;
      const width = Math.max(24, box.width * currentScale);
      const height = Math.max(14, box.height * currentScale);
      div.style.left = `${left}px`;
      div.style.top = `${top}px`;
      div.style.width = `${width}px`;
      div.style.height = `${height}px`;
      overlay.appendChild(div);
      if (top < minTop) minTop = top;
    }

    // Scroll smoothly to target box
    const targetY =
      wrapper.offsetTop +
      (Number.isFinite(minTop) ? minTop : 0) -
      scroller.clientHeight * 0.35;
    scroller.scrollTo({
      top: Math.max(0, targetY),
      behavior: "smooth",
    });

    window.setTimeout(() => {
      overlay.innerHTML = "";
    }, 2200);
  }

  zoomOutBtn.onclick = () => {
    autoFit = false;
    void setZoom(Math.max(0.5, currentScale - 0.15));
  };
  zoomInBtn.onclick = () => {
    autoFit = false;
    void setZoom(Math.min(3.0, currentScale + 0.15));
  };
  fitBtn.onclick = () => {
    void fitWidth();
  };

  return {
    loadBase64Pdf,
    clear,
    setZoom,
    fitWidth,
    highlightSyncBoxes,
    getPageCount: () => pdfDoc?.numPages ?? 0,
  };
}

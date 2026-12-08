import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { SyncBox } from "../api/tauriBridge";
import { icons } from "../ui/icons";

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

interface PageEntry {
  wrapper: HTMLElement;
  viewport: pdfjsLib.PageViewport;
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
  zoomOutBtn.innerHTML = icons.zoomOut;

  const zoomLabel = document.createElement("span");
  zoomLabel.className = "pdf-zoom-label";
  zoomLabel.textContent = "100%";

  const zoomInBtn = document.createElement("button");
  zoomInBtn.type = "button";
  zoomInBtn.className = "icon-btn-sm";
  zoomInBtn.title = "Zoom In";
  zoomInBtn.innerHTML = icons.zoomIn;

  const fitBtn = document.createElement("button");
  fitBtn.type = "button";
  fitBtn.className = "pill-btn-sm";
  fitBtn.title = "Fit page width";
  fitBtn.innerHTML = `${icons.fitWidth}<span>Fit</span>`;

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
  let loadToken = 0;
  let activeRenderTask: pdfjsLib.RenderTask | null = null;
  let highlightTimer: number | null = null;
  let wheelZoomTimer: number | null = null;
  let resizeTimer: number | null = null;
  let lastScrollerWidth = scroller.clientWidth;
  const pageWrappers = new Map<number, PageEntry>();

  const cancelActiveRender = () => {
    if (activeRenderTask) {
      try {
        activeRenderTask.cancel();
      } catch {
        // Ignore cancellation errors
      }
      activeRenderTask = null;
    }
  };

  const clearHighlights = () => {
    if (highlightTimer !== null) {
      window.clearTimeout(highlightTimer);
      highlightTimer = null;
    }
    for (const { wrapper } of pageWrappers.values()) {
      const overlay = wrapper.querySelector(".pdf-sync-overlay");
      if (overlay) overlay.innerHTML = "";
    }
  };

  const cancelWheelZoom = () => {
    if (wheelZoomTimer !== null) {
      window.clearTimeout(wheelZoomTimer);
      wheelZoomTimer = null;
    }
  };

  const updatePageCounter = () => {
    if (!pdfDoc) {
      pageInfo.textContent = "No PDF";
      return;
    }
    const scrollMid = scroller.scrollTop + scroller.clientHeight * 0.35;
    let activePage = 1;
    for (const [pNum, entry] of pageWrappers) {
      if (entry.wrapper.offsetTop <= scrollMid) {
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
        currentScale = Math.min(3.0, Math.max(0.5, currentScale + delta));
        zoomLabel.textContent = `${Math.round(currentScale * 100)}%`;
        cancelWheelZoom();
        wheelZoomTimer = window.setTimeout(() => {
          wheelZoomTimer = null;
          void renderAllPages(true);
        }, 80);
      }
    },
    { passive: false }
  );

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      const width = scroller.clientWidth;
      if (width <= 0 || Math.abs(width - lastScrollerWidth) <= 2) return;
      lastScrollerWidth = width;
      if (!autoFit || !pdfDoc) return;
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        if (autoFit && pdfDoc) {
          void renderAllPages(true);
        }
      }, 120);
    });
    ro.observe(scroller);
  }

  async function computeFitScale(doc: pdfjsLib.PDFDocumentProxy): Promise<number> {
    const firstPage = await doc.getPage(1);
    const vp = firstPage.getViewport({ scale: 1 });
    const avail = Math.max(320, scroller.clientWidth - 40);
    return Math.min(2.2, Math.max(0.55, avail / vp.width));
  }

  async function renderAllPages(preserveScroll = true): Promise<void> {
    const doc = pdfDoc;
    if (!doc) return;
    cancelActiveRender();
    const myToken = ++renderToken;
    const savedScrollFraction =
      scroller.scrollHeight > 0 ? scroller.scrollTop / scroller.scrollHeight : 0;

    if (autoFit) {
      const fit = await computeFitScale(doc);
      if (myToken !== renderToken || pdfDoc !== doc) return;
      currentScale = fit;
    }
    zoomLabel.textContent = `${Math.round(currentScale * 100)}%`;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const frag = document.createDocumentFragment();
    const newWrappers = new Map<number, PageEntry>();

    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      if (myToken !== renderToken || pdfDoc !== doc) return;
      const page = await doc.getPage(pageNum);
      if (myToken !== renderToken || pdfDoc !== doc) return;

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
        const [pdfX, pdfY] = viewport.convertToPdfPoint(clickX, clickY);
        const xPt = pdfX - viewport.viewBox[0];
        const yPt = viewport.viewBox[3] - pdfY;
        opts.onReverseSync(pageNum, xPt, yPt);
      });

      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const task = page.render({ canvasContext: ctx, viewport });
        activeRenderTask = task;
        try {
          await task.promise;
        } catch (err: unknown) {
          if ((err as { name?: string })?.name === "RenderingCancelledException") {
            return;
          }
          throw err;
        } finally {
          if (activeRenderTask === task) activeRenderTask = null;
        }
      }

      if (myToken !== renderToken || pdfDoc !== doc) return;

      newWrappers.set(pageNum, { wrapper, viewport });
      frag.appendChild(wrapper);
    }

    if (myToken !== renderToken || pdfDoc !== doc) return;

    clearHighlights();
    emptyState.style.display = "none";
    pagesHost.innerHTML = "";
    pagesHost.appendChild(frag);
    pageWrappers.clear();
    for (const [k, v] of newWrappers) pageWrappers.set(k, v);

    if (preserveScroll && savedScrollFraction > 0) {
      scroller.scrollTop = Math.round(savedScrollFraction * scroller.scrollHeight);
    }
    lastScrollerWidth = scroller.clientWidth;
    updatePageCounter();
  }

  async function loadBase64Pdf(base64: string): Promise<void> {
    const myLoad = ++loadToken;
    const bytes = base64ToUint8Array(base64);
    const loadingTask = pdfjsLib.getDocument({ data: bytes });
    const nextDoc = await loadingTask.promise;

    if (myLoad !== loadToken) {
      void nextDoc.destroy();
      return;
    }

    cancelActiveRender();
    const oldDoc = pdfDoc;
    pdfDoc = nextDoc;
    try {
      await renderAllPages(oldDoc !== null);
    } finally {
      if (oldDoc) {
        void oldDoc.destroy();
      }
    }
  }

  function clear(message?: string): void {
    loadToken++;
    renderToken++;
    cancelWheelZoom();
    cancelActiveRender();
    clearHighlights();
    if (resizeTimer !== null) {
      window.clearTimeout(resizeTimer);
      resizeTimer = null;
    }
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
    cancelWheelZoom();
    currentScale = scale;
    await renderAllPages(true);
  }

  async function fitWidth(): Promise<void> {
    cancelWheelZoom();
    autoFit = true;
    await renderAllPages(true);
  }

  function highlightSyncBoxes(page: number, boxes: SyncBox[]): void {
    clearHighlights();
    const entry = pageWrappers.get(page);
    if (!entry) return;
    const { wrapper, viewport } = entry;
    const overlay = wrapper.querySelector(".pdf-sync-overlay");
    if (!overlay) return;

    const [vx0, , , vy1] = viewport.viewBox;
    let minTop = Infinity;

    for (const box of boxes) {
      const pdfRect: [number, number, number, number] = [
        vx0 + box.x,
        vy1 - (box.y + box.height),
        vx0 + box.x + box.width,
        vy1 - box.y,
      ];
      const [rx0, ry0, rx1, ry1] = viewport.convertToViewportRectangle(pdfRect);
      const left = Math.min(rx0, rx1);
      const top = Math.min(ry0, ry1);
      const width = Math.max(24, Math.abs(rx1 - rx0));
      const height = Math.max(14, Math.abs(ry1 - ry0));

      const div = document.createElement("div");
      div.className = "pdf-sync-highlight";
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

    highlightTimer = window.setTimeout(() => {
      overlay.innerHTML = "";
      highlightTimer = null;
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

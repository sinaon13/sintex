export interface SplitPaneHandle {
  setSwapped: (swapped: boolean) => void;
  isSwapped: () => boolean;
}

export function initSplitPane(
  container: HTMLElement,
  editorPane: HTMLElement,
  handle: HTMLElement,
  pdfPane: HTMLElement
): SplitPaneHandle {
  let swapped = false;
  let ratio = 0.52;

  const applyRatio = () => {
    const pct = Math.min(80, Math.max(20, ratio * 100));
    editorPane.style.flexBasis = `${pct}%`;
    pdfPane.style.flexBasis = `${100 - pct}%`;
  };

  applyRatio();

  let dragging = false;

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove("is-dragging");
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  };

  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dragging = true;
    handle.classList.add("is-dragging");
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;
    const rel = (e.clientX - rect.left) / rect.width;
    ratio = swapped ? 1 - rel : rel;
    applyRatio();
  });

  window.addEventListener("mouseup", endDrag);
  window.addEventListener("blur", endDrag);

  return {
    setSwapped(next) {
      swapped = next;
      container.classList.toggle("is-swapped", swapped);
      applyRatio();
    },
    isSwapped() {
      return swapped;
    },
  };
}

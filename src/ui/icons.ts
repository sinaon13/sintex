const BASE =
  'viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

const SM =
  'viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

function svg(body: string, attrs = BASE): string {
  return `<svg ${attrs}>${body}</svg>`;
}

export const icons = {
  sidebar: svg('<rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M6 2.5v11"/>'),
  chevronDown: svg('<path d="M4.5 6.25 8 9.75l3.5-3.5"/>', SM),
  chevronUp: svg('<path d="M4.5 9.75 8 6.25l3.5 3.5"/>', SM),
  info: svg(
    '<rect x="3" y="2" width="10" height="12" rx="1.75"/><path d="M5.75 5.75h4.5M5.75 8.5h4.5M5.75 11.25h2.75"/>'
  ),
  h1: svg(
    '<path d="M2.25 4v8M7.25 4v8M2.25 8h5M10.75 6.25 12.25 5v7M10.75 12h3"/>'
  ),
  h2: svg(
    '<path d="M2 4v8M7 4v8M2 8h5M9.75 6.5a1.75 1.75 0 0 1 3.5 0c0 1.4-1.45 2.15-3.5 5.5h3.75"/>'
  ),
  h3: svg(
    '<path d="M2 4v8M7 4v8M2 8h5M10 5.5h3.25l-1.75 2.25c1.25 0 2 .65 2 1.85 0 1.25-.9 2.15-2.25 2.15-.75 0-1.35-.25-1.75-.7"/>'
  ),
  bold: svg(
    '<path d="M4.5 3.25h4a2.35 2.35 0 0 1 0 4.7H4.5zm0 4.7h4.6a2.4 2.4 0 0 1 0 4.8H4.5z"/>'
  ),
  italic: svg('<path d="M6.5 3.25h5M4.5 12.75h5M9.25 3.25l-2.5 9.5"/>'),
  listBullet: svg(
    '<circle cx="3" cy="4" r="1" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="3" cy="12" r="1" fill="currentColor" stroke="none"/><path d="M6.5 4h7M6.5 8h7M6.5 12h7"/>'
  ),
  listOrdered: svg(
    '<path d="M2.5 3.25 3.75 2.5v3.75M2.5 6.25h2.5M2.25 10.6a1.35 1.35 0 0 1 2.7 0c0 .9-1.2 1.45-2.7 2.65h2.8M7.25 4h6.25M7.25 8h6.25M7.25 12h6.25"/>'
  ),
  ltrWrap: svg(
    '<path d="M2.25 4.5h3.75M2.25 8h3.25M2.25 11.5h3.75M2.25 4.5v7M8.75 11.5v-7l4.75 7v-7"/>'
  ),
  mathInline: svg(
    '<path d="M2 9.25 3.5 12 5.75 4.25h8M8.75 7.5l3.25 4M12 7.5l-3.25 4"/>'
  ),
  mathDisplay: svg('<path d="M12.5 3.75v-1H3.75L8.25 8l-4.5 5.25h8.75v-1"/>'),
  table: svg(
    '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M6 6.5v7M10 6.5v7"/>'
  ),
  image: svg(
    '<rect x="2" y="2.5" width="12" height="11" rx="1.75"/><circle cx="5.75" cy="6" r="1"/><path d="M2.5 11.5 5.75 8.5l2.5 2.25 2-1.75 3.25 2.5"/>'
  ),
  swapPanes: svg(
    '<path d="M11 3.5 13.5 6 11 8.5M2.5 6h11M5 12.5 2.5 10 5 7.5M13.5 10h-11"/>'
  ),
  sun: svg(
    '<circle cx="8" cy="8" r="2.75"/><path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M12.4 3.6l-1.05 1.05M4.65 11.35 3.6 12.4"/>'
  ),
  moon: svg('<path d="M13 9.75A5.5 5.5 0 0 1 6.25 3a5.5 5.5 0 1 0 6.75 6.75Z"/>'),
  compile: svg('<path d="M5 3.25 12.5 8 5 12.75Z"/>'),
  zoomIn: svg('<path d="M8 3.75v8.5M3.75 8h8.5"/>'),
  zoomOut: svg('<path d="M3.75 8h8.5"/>'),
  fitWidth: svg(
    '<path d="M2.25 3.5v9M13.75 3.5v9M6.25 6 4.25 8l2 2M9.75 6l2 2-2 2M4.5 8h7"/>'
  ),
  close: svg('<path d="M4 4l8 8M12 4l-8 8"/>', SM),
} as const;

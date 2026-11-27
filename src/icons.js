const paths = {
  cards: '<rect x="5" y="5" width="15" height="15" rx="2"/><path d="M2 16V5a3 3 0 0 1 3-3h11m-7 9h7m-7 4h4"/>',
  library: '<path d="m16 6 3-1 3 13-3 1-3-13ZM3 5h3v14H3zm6-2h4v16H9z"/>',
  progress: '<path d="M3 3v17h18M8 15v-3m5 3V8m5 7V5"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M5 15v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  sound: '<path d="M3 9v6h4l5 4V5L7 9H3Zm13 0a4.2 4.2 0 0 1 0 6m2.7-8a7.3 7.3 0 0 1 0 10"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4m8-4v4M4 10h16m-11 5h2m3 0h1"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  refresh: '<path d="M19 11a7 7 0 1 0-2 6m2-10v4h-4"/>',
  wifi: '<path d="M3 9a15 15 0 0 1 18 0M6 12a10 10 0 0 1 12 0m-9 3a5 5 0 0 1 6 0"/><circle cx="12" cy="18" r=".8" fill="currentColor" stroke="none"/>',
  offline: '<path d="M8.5 6.8A15 15 0 0 1 21 9M3 9l1.4-1m6 2.3c2.6-.4 5.4.2 7.6 1.7m-12 0 1.1-.6M9 15a5 5 0 0 1 6 0M3 3l18 18"/><circle cx="12" cy="18" r=".8" fill="currentColor" stroke="none"/>',
  spark: '<path d="M12 2v5m0 10v5M2 12h5m10 0h5M5 5l4 4m6 6 4 4M5 19l4-4m6-6 4-4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  share: '<path d="M12 15V3m-4 4 4-4 4 4M7 10H5v10h14V10h-2"/>',
};

export function icon(name, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}

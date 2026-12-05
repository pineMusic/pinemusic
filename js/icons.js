const stroke = (inner) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

const solid = (inner) =>
  `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${inner}</svg>`;

export const icons = {
  play: solid('<path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11-6.86a1 1 0 0 0 0-1.7l-11-6.86A1 1 0 0 0 8 5.14Z"/>'),
  pause: solid('<rect x="6" y="4.5" width="4" height="15" rx="1.4"/><rect x="14" y="4.5" width="4" height="15" rx="1.4"/>'),
  prev: solid('<path d="M18 5.2v13.6a1 1 0 0 1-1.53.85l-9.3-6.8a1 1 0 0 1 0-1.7l9.3-6.8A1 1 0 0 1 18 5.2Z"/><rect x="4" y="5" width="2.4" height="14" rx="1"/>'),
  next: solid('<path d="M6 5.2v13.6a1 1 0 0 0 1.53.85l9.3-6.8a1 1 0 0 0 0-1.7l-9.3-6.8A1 1 0 0 0 6 5.2Z"/><rect x="17.6" y="5" width="2.4" height="14" rx="1"/>'),
  shuffle: stroke('<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="m15 15 6 6"/><path d="M4 4l5 5"/>'),
  repeat: stroke('<path d="m17 2 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>'),
  repeatOne: stroke('<path d="m17 2 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/><path d="M12 10v4"/><path d="M11 11l1-1"/>'),
  volume: stroke('<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>'),
  mute: stroke('<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m16 9 5 6"/><path d="m21 9-5 6"/>'),
  tree: solid('<path d="M12 2 6.6 9.2h2.6L5 15.1h4.4L6.6 21h4.2v1.6h2.4V21h4.2l-2.8-5.9H19L14.8 9.2h2.6L12 2Z"/>'),
  search: stroke('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
  home: stroke('<path d="m3 10.5 9-7.5 9 7.5"/><path d="M5.5 9.5V20h13V9.5"/>'),
  library: stroke('<path d="M4 4h3v16H4z"/><path d="M10 4h3v16h-3z"/><path d="m16.5 4.8 3 .8-3.2 15-3-.8z"/>'),
  plus: stroke('<path d="M12 5v14"/><path d="M5 12h14"/>'),
  trash: stroke('<path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v5"/><path d="M14 11v5"/>'),
  close: stroke('<path d="M6 6l12 12"/><path d="M18 6 6 18"/>'),
  arrowLeft: stroke('<path d="M15 5l-7 7 7 7"/>'),
  arrowRight: stroke('<path d="m9 5 7 7-7 7"/>'),
  arrowUp: stroke('<path d="m5 15 7-7 7 7"/>'),
  arrowDown: stroke('<path d="m5 9 7 7 7-7"/>'),
  check: stroke('<path d="m4 12.5 5 5L20 6.5"/>'),
  menu: stroke('<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/>'),
  logout: stroke('<path d="M14 4h5v16h-5"/><path d="M10 8l-4 4 4 4"/><path d="M6 12h9"/>'),
  external: stroke('<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>'),
  disc: stroke('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.2"/>'),
  spark: solid('<path d="M12 2.5 14.2 9l6.5 2.2-6.5 2.2L12 20l-2.2-6.6L3.3 11.2 9.8 9 12 2.5Z"/>'),
};

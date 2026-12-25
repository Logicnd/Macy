const PATHS = {
  tv: '<rect x="2" y="4" width="20" height="14" rx="1"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="18" x2="12" y2="21"/>',
  power: '<path d="M12 2v10"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>',
  mute: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>',
  play: '<polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4" width="4" height="16" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" fill="currentColor" stroke="none"/>',
  stop: '<rect x="6" y="6" width="12" height="12" fill="currentColor" stroke="none"/>',
  next: '<polygon points="5 4 15 12 5 20 5 4" fill="currentColor" stroke="none"/><line x1="19" y1="5" x2="19" y2="19" stroke-width="2.5"/>',
  prev: '<polygon points="19 20 9 12 19 4 19 20" fill="currentColor" stroke="none"/><line x1="5" y1="5" x2="5" y2="19" stroke-width="2.5"/>',
  cast: '<path d="M2 16.1A5 5 0 0 1 5.9 20"/><path d="M2 12.05A9 9 0 0 1 9.95 20"/><path d="M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6"/><circle cx="2" cy="20" r="1" fill="currentColor" stroke="none"/>',
  folder: '<path d="M3 7v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-7l-2-2H5a2 2 0 0 0-2 2z"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2"/>',
  mic: '<rect x="9" y="2" width="6" height="11" rx="2"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/>',
  send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="4.9" y1="4.9" x2="7.1" y2="7.1"/><line x1="16.9" y1="16.9" x2="19.1" y2="19.1"/><line x1="19.1" y1="4.9" x2="16.9" y2="7.1"/><line x1="7.1" y1="16.9" x2="4.9" y2="19.1"/>',
  cloud: '<path d="M18 18H7a4 4 0 0 1-.8-7.9A5.5 5.5 0 0 1 16.9 9a4.5 4.5 0 0 1 1.1 9z"/>',
  rain: '<path d="M18 14H7a4 4 0 0 1-.8-7.9A5.5 5.5 0 0 1 16.9 5a4.5 4.5 0 0 1 1.1 9z"/><line x1="8" y1="17" x2="7" y2="21"/><line x1="12" y1="17" x2="11" y2="21"/><line x1="16" y1="17" x2="15" y2="21"/>',
  snow: '<path d="M18 14H7a4 4 0 0 1-.8-7.9A5.5 5.5 0 0 1 16.9 5a4.5 4.5 0 0 1 1.1 9z"/><circle cx="8" cy="19" r="1"/><circle cx="12" cy="18" r="1"/><circle cx="16" cy="19" r="1"/>',
  storm: '<path d="M18 13H7a4 4 0 0 1-.8-7.9A5.5 5.5 0 0 1 16.9 4a4.5 4.5 0 0 1 1.1 9z"/><polyline points="13 13 10 18 14 18 11 22"/>',
  cpu: '<rect x="6" y="6" width="12" height="12"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="2" x2="9" y2="6"/><line x1="15" y1="2" x2="15" y2="6"/><line x1="9" y1="18" x2="9" y2="22"/><line x1="15" y1="18" x2="15" y2="22"/><line x1="2" y1="9" x2="6" y2="9"/><line x1="2" y1="15" x2="6" y2="15"/><line x1="18" y1="9" x2="22" y2="9"/><line x1="18" y1="15" x2="22" y2="15"/>',
  network: '<rect x="9" y="2" width="6" height="5"/><rect x="2" y="17" width="6" height="5"/><rect x="16" y="17" width="6" height="5"/><line x1="12" y1="7" x2="12" y2="12"/><line x1="5" y1="12" x2="19" y2="12"/><line x1="5" y1="12" x2="5" y2="17"/><line x1="19" y1="12" x2="19" y2="17"/>',
  clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 16 14"/>',
  scene: '<polygon points="12 2 15 9 22 9 16.5 13.5 18.5 21 12 16.8 5.5 21 7.5 13.5 2 9 9 9 12 2"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="1"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  screen: '<rect x="3" y="4" width="18" height="14"/><line x1="7" y1="20" x2="17" y2="20"/>',
  check: '<polyline points="4 12 9 17 20 6"/>',
  alert: '<path d="M12 3L2 20h20L12 3z"/><line x1="12" y1="9" x2="12" y2="14"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  video: '<rect x="2" y="5" width="14" height="14"/><polygon points="22 7 16 12 22 17 22 7"/>',
  audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  image: '<rect x="3" y="4" width="18" height="16"/><circle cx="8.5" cy="9" r="1.5"/><polyline points="21 16 15 10 5 20"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><path d="M20.5 15a9 9 0 1 1-2.1-9.4L23 10"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M9 6V3h6v3"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  minus: '<line x1="5" y1="12" x2="19" y2="12"/>',
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  remote: '<rect x="7" y="2" width="10" height="20" rx="1"/><circle cx="12" cy="8" r="2"/><line x1="10" y1="14" x2="14" y2="14"/><line x1="10" y1="18" x2="14" y2="18"/>',
  keyboard: '<rect x="2" y="5" width="20" height="14"/><line x1="6" y1="9" x2="6.01" y2="9"/><line x1="10" y1="9" x2="10.01" y2="9"/><line x1="14" y1="9" x2="14.01" y2="9"/><line x1="18" y1="9" x2="18.01" y2="9"/><line x1="7" y1="15" x2="17" y2="15"/>',
  camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  arrowUp: '<polyline points="18 15 12 9 6 15"/>',
  arrowDown: '<polyline points="6 9 12 15 18 9"/>',
  arrowLeft: '<polyline points="15 18 9 12 15 6"/>',
  arrowRight: '<polyline points="9 18 15 12 9 6"/>',
  back: '<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>',
  apps: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
  hdmi: '<polygon points="3 8 21 8 21 15 18 18 6 18 3 15 3 8"/><line x1="7" y1="12" x2="17" y2="12"/>',
  youtube: '<rect x="2" y="5" width="20" height="14" rx="2"/><polygon points="10 9 16 12 10 15 10 9" fill="currentColor" stroke="none"/>',
  netflix: '<path d="M6 20V4h3l6 11.5V4h3v16h-3L9 8.5V20H6z" fill="currentColor" stroke="none"/>',
  spotify: '<circle cx="12" cy="12" r="9"/><path d="M7.5 9.8c3.2-1 6.7-.8 9.5.6"/><path d="M8.3 13c2.6-.7 5.5-.5 7.8.6"/><path d="M9.2 16c1.9-.5 4-.3 5.8.5"/>',
  smarttube: '<rect x="3" y="6" width="18" height="12" rx="1"/><polygon points="10 9.5 15.5 12 10 14.5 10 9.5" fill="currentColor" stroke="none"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="9" y1="3" x2="12" y2="6"/><line x1="15" y1="3" x2="12" y2="6"/>',
  prime: '<polygon points="5 6 14 11 5 16 5 6" fill="currentColor" stroke="none"/><path d="M4 18.5c4.5 2.2 10.5 2.2 15.5-.5"/><polyline points="17 17.5 20 17.8 18.5 20.3"/>',
  macy: '<rect x="3" y="4" width="18" height="13" rx="1"/><rect x="6" y="7" width="12" height="7" fill="currentColor" fill-opacity="0.2" stroke="none"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="17" x2="12" y2="20"/><rect x="10.5" y="9" width="3" height="3" fill="currentColor" stroke="none"/>',
  twitch: '<path d="M4 3h16v11l-4 4h-4l-3 3v-3H4V3z"/><line x1="10" y1="8" x2="10" y2="12"/><line x1="14" y1="8" x2="14" y2="12"/>',
  f1tv: '<polyline points="3 16 8 8 15 8"/><line x1="6" y1="12" x2="12" y2="12"/><line x1="18" y1="8" x2="15" y2="16"/><line x1="21" y1="8" x2="18" y2="16"/>',
  redbull: '<circle cx="8" cy="14" r="3"/><circle cx="16" cy="14" r="3"/><polyline points="4 10 9 11 12 9 15 11 20 10"/><line x1="12" y1="5" x2="12" y2="8"/>',
  gauge: '<path d="M4 17a8 8 0 1 1 16 0"/><line x1="12" y1="17" x2="16.5" y2="10.5"/><circle cx="12" cy="17" r="1.5" fill="currentColor" stroke="none"/><line x1="4" y1="20" x2="20" y2="20"/>',
  activity: '<polyline points="2 12 6 12 9 5 14 19 17 12 22 12"/>',
  chevron: '<polyline points="6 9 12 15 18 9"/>',
};

export function icon(name, size = 18, extraClass = '') {
  const body = PATHS[name] || PATHS.tv;
  const cls = extraClass ? ` class="${extraClass}"` : '';
  return `<svg${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">${body}</svg>`;
}

export function hydrateIcons(root = document) {
  const nodes = root.querySelectorAll('[data-icon]');
  for (const el of nodes) {
    const name = el.getAttribute('data-icon');
    const size = Number(el.getAttribute('data-icon-size')) || 18;
    el.innerHTML = icon(name, size);
  }
}

import { api } from './api.js';

function getFocusables() {
  return Array.from(
    document.querySelectorAll('[data-focusable]:not([disabled]):not(.hidden)')
  ).filter((el) => el.offsetParent !== null);
}

function findNextSpatial(current, direction) {
  const items = getFocusables();
  if (items.length === 0) return null;
  if (!current || !items.includes(current)) return items[0];

  const curRect = current.getBoundingClientRect();
  const cx = curRect.left + curRect.width / 2;
  const cy = curRect.top + curRect.height / 2;

  let best = null;
  let bestScore = Infinity;

  for (const el of items) {
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const tx = r.left + r.width / 2;
    const ty = r.top + r.height / 2;
    const dx = tx - cx;
    const dy = ty - cy;

    let valid = false;
    let primary = 0;
    let secondary = 0;

    if (direction === 'ArrowRight' && dx > 8) {
      valid = true;
      primary = dx;
      secondary = Math.abs(dy);
    } else if (direction === 'ArrowLeft' && dx < -8) {
      valid = true;
      primary = -dx;
      secondary = Math.abs(dy);
    } else if (direction === 'ArrowDown' && dy > 8) {
      valid = true;
      primary = dy;
      secondary = Math.abs(dx);
    } else if (direction === 'ArrowUp' && dy < -8) {
      valid = true;
      primary = -dy;
      secondary = Math.abs(dx);
    }

    if (!valid) continue;
    const score = primary + secondary * 2.2;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best;
}

export function initTvNav({ enableIdleScreensaver = true, isPlaying = () => false } = {}) {
  document.addEventListener('keydown', (e) => {
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';

    if (!isTyping && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      const next = findNextSpatial(document.activeElement, e.key);
      if (next) {
        e.preventDefault();
        next.focus();
      }
      return;
    }

    if (!isTyping && (e.key === 'MediaPlayPause' || e.key === ' ')) {
      if (tag !== 'button' && tag !== 'a') {
        e.preventDefault();
        api('/api/tv/state')
          .then((st) => api(st.transportState === 'PLAYING' ? '/api/tv/pause' : '/api/tv/play', { method: 'POST' }))
          .catch(() => {});
      }
    }
  });

  if (!enableIdleScreensaver) return;

  let idleSec = 300;
  let enabled = true;
  let lastActivity = Date.now();

  const bump = () => {
    lastActivity = Date.now();
  };
  for (const evt of ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll']) {
    window.addEventListener(evt, bump, { passive: true });
  }

  api('/api/screensaver/photos')
    .then((data) => {
      if (data?.config) {
        enabled = data.config.enabled !== false;
        idleSec = Number(data.config.idleSec) || 300;
      }
    })
    .catch(() => {});

  setInterval(() => {
    if (!enabled || isPlaying()) return;
    if ((Date.now() - lastActivity) / 1000 >= idleSec) {
      window.location.href = '/screensaver/';
    }
  }, 10000);
}

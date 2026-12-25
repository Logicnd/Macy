const TOKEN_KEY = 'macy_pair_token';

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

export async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers['X-Macy-Token'] = token;

  let body = options.body;
  if (body && typeof body === 'object' && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }

  const res = await fetch(path, {
    ...options,
    headers,
    body,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || data.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function subscribeEvents(handlers = {}) {
  const token = getToken();
  const url = token ? `/api/events?token=${encodeURIComponent(token)}` : '/api/events';
  const source = new EventSource(url);
  for (const [event, fn] of Object.entries(handlers)) {
    source.addEventListener(event, (e) => {
      try {
        fn(JSON.parse(e.data));
      } catch {
        fn(e.data);
      }
    });
  }
  return source;
}

export function withTokenUrl(path) {
  const token = getToken();
  if (!token) return path;
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}token=${encodeURIComponent(token)}`;
}

export function formatTime(sec) {
  const safe = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

let toastTimer = null;
export function showToast(message, durationMs = 4000) {
  let el = document.getElementById('macy-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'macy-toast';
    el.className = 'toast-bar';
    document.body.appendChild(el);
  }
  el.textContent = String(message || '');
  el.classList.add('visible');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('visible');
  }, durationMs);
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function initCollapsibles(storagePrefix = 'macy_fold_') {
  const nodes = document.querySelectorAll('details[data-fold-id]');
  for (const el of nodes) {
    const key = storagePrefix + el.getAttribute('data-fold-id');
    try {
      const saved = localStorage.getItem(key);
      if (saved === '1') el.open = true;
      else if (saved === '0') el.open = false;
    } catch {
      // ignore storage errors
    }
    el.addEventListener('toggle', () => {
      try {
        localStorage.setItem(key, el.open ? '1' : '0');
      } catch {
        // ignore storage errors
      }
    });
  }
}

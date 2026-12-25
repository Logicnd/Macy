import { hydrateIcons, icon } from '/shared/icons.js';
import { api, formatTime, showToast, escapeHtml } from '/shared/api.js';
import { ensureUnlocked } from '/shared/auth-gate.js';
import { initTvNav } from '/shared/tv-nav.js';

hydrateIcons();

let activeType = 'all';

function formatBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(1)} MB`;
  return `${(b / 1073741824).toFixed(2)} GB`;
}

async function loadLibrary() {
  const q = document.getElementById('search-input').value.trim();
  const grid = document.getElementById('lib-grid');
  try {
    const params = new URLSearchParams({ type: activeType });
    if (q) params.set('q', q);
    const data = await api(`/api/library?${params.toString()}`);

    document.getElementById('lib-count-tag').textContent = `${data.total} ITEM${data.total === 1 ? '' : 'S'}`;
    document.getElementById('lib-dirs').textContent =
      data.mediaDirs?.length > 0 ? data.mediaDirs.join(', ') : 'Set MEDIA_DIRS in .env';

    if (!data.items || data.items.length === 0) {
      grid.innerHTML =
        data.mediaDirs?.length > 0
          ? '<div class="notice">No matching media files found. Try Scan Folders or clear search.</div>'
          : '<div class="notice notice-warn">No media folders configured. Add MEDIA_DIRS=/path/to/videos in your .env file, restart, and click Scan Folders.</div>';
      return;
    }

    grid.innerHTML = data.items
      .map((item) => {
        const iconName = item.mediaType === 'audio' ? 'audio' : item.mediaType === 'image' ? 'image' : 'video';
        const thumbHtml =
          item.mediaType === 'video' || item.mediaType === 'image'
            ? `<img src="${escapeHtml(item.thumbUrl)}" alt="${escapeHtml(item.title)}" loading="lazy" onerror="this.parentElement.innerHTML='${icon(iconName, 40).replace(/'/g, '&#39;')}'">`
            : icon(iconName, 40);
        const resumeBadge =
          item.resumeSec > 0 ? `<span class="tag tag-mock">RESUME ${formatTime(item.resumeSec)}</span>` : '';
        const subBadge = item.hasSubtitle ? '<span class="tag tag-info">SUB</span>' : '';
        return `
          <article class="media-card">
            <div class="media-thumb">${thumbHtml}</div>
            <div class="media-info">
              <div class="media-title">${escapeHtml(item.title)}</div>
              <div class="media-meta">
                <span>${escapeHtml(item.mediaType.toUpperCase())}</span>
                <span>${formatBytes(item.sizeBytes)}</span>
                ${subBadge}
                ${resumeBadge}
              </div>
              <div class="btn-row" style="margin-top: auto;">
                <button type="button" class="btn btn-sm btn-primary" data-cast="${escapeHtml(item.id)}" data-focusable>${icon('cast', 13)}Cast</button>
                ${item.mediaType !== 'image' ? `<button type="button" class="btn btn-sm" data-transcode="${escapeHtml(item.id)}" data-focusable title="Force H.264/AAC live transcode">Transcode</button>` : ''}
                <button type="button" class="btn btn-sm" data-queue="${escapeHtml(item.id)}" data-focusable>${icon('plus', 13)}Queue</button>
                <a class="btn btn-sm" href="${escapeHtml(item.streamUrl)}" target="_blank" rel="noopener" data-focusable>Open</a>
              </div>
            </div>
          </article>`;
      })
      .join('');

    grid.querySelectorAll('[data-cast]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const r = await api('/api/cast/library', {
            method: 'POST',
            body: { id: btn.getAttribute('data-cast'), resume: true },
          });
          showToast(`Casting "${r.item?.title}" to TV.`);
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    grid.querySelectorAll('[data-transcode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const r = await api('/api/cast/library', {
            method: 'POST',
            body: { id: btn.getAttribute('data-transcode'), resume: true, transcode: true },
          });
          showToast(`Transcoding "${r.item?.title}" -> H.264/AAC.`);
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    grid.querySelectorAll('[data-queue]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api('/api/queue', {
            method: 'POST',
            body: { id: btn.getAttribute('data-queue') },
          });
          showToast('Added to cast queue.');
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  } catch (err) {
    grid.innerHTML = `<div class="notice notice-error">${escapeHtml(err.message)}</div>`;
  }
}

document.querySelectorAll('[data-type]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeType = btn.getAttribute('data-type');
    document.querySelectorAll('[data-type]').forEach((b) => b.classList.remove('btn-primary'));
    btn.classList.add('btn-primary');
    loadLibrary();
  });
});

let searchTimer = null;
document.getElementById('search-input').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadLibrary, 200);
});

document.getElementById('scan-btn').addEventListener('click', async () => {
  const btn = document.getElementById('scan-btn');
  btn.disabled = true;
  try {
    const r = await api('/api/library/scan', { method: 'POST', body: {} });
    showToast(`Indexed ${r.count} file(s) from ${r.scannedDirs.length} folder(s).`);
    loadLibrary();
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('url-cast-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = document.getElementById('url-input').value.trim();
  const title = document.getElementById('url-title').value.trim();
  const mediaType = document.getElementById('url-type').value;
  if (!url) return;
  try {
    const r = await api('/api/cast/url', { method: 'POST', body: { url, title, mediaType } });
    showToast(`Casting URL: ${r.item?.title || url}`);
    document.getElementById('url-input').value = '';
    document.getElementById('url-title').value = '';
  } catch (err) {
    showToast(err.message);
  }
});

api('/api/health').then((h) => {
  document.getElementById('version-tag').textContent = h.version;
}).catch(() => {});

ensureUnlocked().then(() => {
  loadLibrary();
  initTvNav({ enableIdleScreensaver: false });
});

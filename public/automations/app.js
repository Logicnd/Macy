import { hydrateIcons, icon } from '/shared/icons.js';
import { api, showToast, escapeHtml } from '/shared/api.js';
import { ensureUnlocked } from '/shared/auth-gate.js';
import { initTvNav } from '/shared/tv-nav.js';

hydrateIcons();

async function loadAll() {
  const data = await api('/api/automations');

  const scenesGrid = document.getElementById('scenes-grid');
  scenesGrid.innerHTML = (data.scenes || [])
    .map(
      (s) => `
      <div class="stat-box" style="display:flex;flex-direction:column;gap:8px;">
        <div style="font-size:1.1rem;font-weight:700;">${escapeHtml(s.name)}</div>
        <div class="muted" style="font-size:0.88rem;">${escapeHtml(s.description)}</div>
        <ul style="margin:0;padding-left:18px;font-size:0.82rem;" class="dim">
          ${(s.steps || []).map((st) => `<li>${escapeHtml(st.label)}</li>`).join('')}
        </ul>
        <button type="button" class="btn btn-primary btn-sm" style="margin-top:auto;" data-run-scene="${escapeHtml(s.id)}" data-focusable>${icon('play', 13)}Run Scene</button>
      </div>`
    )
    .join('');

  scenesGrid.querySelectorAll('[data-run-scene]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-run-scene');
      const box = document.getElementById('scene-result');
      try {
        const res = await api(`/api/automations/scenes/${id}/run`, { method: 'POST' });
        box.innerHTML = `<strong>${escapeHtml(res.scene.name)}</strong>: ${res.results
          .map((r) => `${escapeHtml(r.step)} (${escapeHtml(r.detail)})`)
          .join(' | ')}`;
        box.className = 'notice notice-ok';
        showToast(`Scene "${res.scene.name}" ran.`);
      } catch (err) {
        box.textContent = err.message;
        box.className = 'notice notice-error';
      }
    });
  });

  const schList = document.getElementById('schedules-list');
  if (!data.schedules || data.schedules.length === 0) {
    schList.innerHTML = '<div class="dim">No schedules yet. Add one above.</div>';
  } else {
    schList.innerHTML = `
      <table class="table">
        <thead><tr><th>Name</th><th>Time</th><th>Action</th><th>Status</th><th></th></tr></thead>
        <tbody>
          ${data.schedules
            .map(
              (s) => `
              <tr>
                <td><strong>${escapeHtml(s.name)}</strong></td>
                <td class="mono">${escapeHtml(s.time)}</td>
                <td class="mono">${escapeHtml(s.actionType)}: ${escapeHtml(s.target)}</td>
                <td>
                  <button type="button" class="btn btn-sm ${s.enabled ? 'btn-good' : ''}" data-toggle="${escapeHtml(s.id)}" data-enabled="${s.enabled}" data-focusable>
                    ${s.enabled ? 'ON' : 'OFF'}
                  </button>
                </td>
                <td><button type="button" class="btn btn-sm btn-danger" data-del="${escapeHtml(s.id)}" data-focusable>${icon('trash', 13)}</button></td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;

    schList.querySelectorAll('[data-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-toggle');
        const next = btn.getAttribute('data-enabled') !== 'true';
        await api(`/api/automations/schedules/${id}`, { method: 'PATCH', body: { enabled: next } });
        loadAll();
      });
    });
    schList.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/automations/schedules/${btn.getAttribute('data-del')}`, { method: 'DELETE' });
        showToast('Schedule deleted.');
        loadAll();
      });
    });
  }

  const ss = data.screensaver || {};
  document.getElementById('ss-enabled').checked = ss.enabled !== false;
  document.getElementById('ss-idle').value = String(ss.idleSec || 300);
  document.getElementById('ss-slide').value = String(ss.slideIntervalSec || 15);
  document.getElementById('ss-clock').checked = ss.showClock !== false;
  document.getElementById('ss-weather').checked = ss.showWeather !== false;
}

document.getElementById('schedule-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/automations/schedules', {
      method: 'POST',
      body: {
        name: document.getElementById('sch-name').value.trim(),
        time: document.getElementById('sch-time').value,
        actionType: document.getElementById('sch-type').value,
        target: document.getElementById('sch-target').value.trim(),
      },
    });
    document.getElementById('sch-name').value = '';
    showToast('Schedule added.');
    loadAll();
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('ss-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/automations/screensaver', {
      method: 'PUT',
      body: {
        enabled: document.getElementById('ss-enabled').checked,
        idleSec: Number(document.getElementById('ss-idle').value),
        slideIntervalSec: Number(document.getElementById('ss-slide').value),
        showClock: document.getElementById('ss-clock').checked,
        showWeather: document.getElementById('ss-weather').checked,
      },
    });
    showToast('Screensaver settings saved.');
  } catch (err) {
    showToast(err.message);
  }
});

api('/api/health').then((h) => {
  document.getElementById('version-tag').textContent = h.version;
}).catch(() => {});

ensureUnlocked().then(() => {
  loadAll().catch((err) => showToast(err.message));
  initTvNav({ enableIdleScreensaver: false });
});

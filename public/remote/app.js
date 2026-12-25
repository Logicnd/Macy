import { hydrateIcons } from '/shared/icons.js';
import { api, setToken, getToken, subscribeEvents, showToast, initCollapsibles } from '/shared/api.js';

hydrateIcons();
initCollapsibles('macy_rem_');

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/remote/sw.js').catch(() => {});
}

let tvState = null;
let remTrafficState = null;
let remLagPreset = 'mild';

const REM_PRESET_DESC = {
  mild: 'Mild (5 Mbps, +50ms latency)',
  heavy: 'Heavy (1 Mbps, +200ms latency)',
  clog: 'Clog (256 kbps, +500ms latency, 5% loss simulation on MACY streams)',
};

function formatCountdown(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function renderRemoteTraffic(traffic) {
  if (!traffic) return;
  remTrafficState = traffic;
  if (traffic.preset) remLagPreset = traffic.preset;
  const enabled = Boolean(traffic.enabled);
  const presetLabel = traffic.presetDetail?.label || remLagPreset.toUpperCase();

  const topTag = document.getElementById('rem-lag-tag');
  if (topTag) {
    topTag.textContent = enabled ? `LAG: ${presetLabel.toUpperCase()}` : 'LAG: OFF';
    topTag.className = `tag ${enabled ? 'tag-alert' : ''}`;
  }

  const bar = document.getElementById('r-lag-bar');
  if (bar) bar.classList.toggle('lag-active', enabled);

  const btn = document.getElementById('r-lag-toggle');
  const lbl = document.getElementById('r-lag-label');
  if (btn && lbl) {
    btn.classList.toggle('btn-lag-on', enabled);
    btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    lbl.textContent = enabled ? 'Lag Switch: ON' : 'Lag Switch: OFF';
  }

  document.querySelectorAll('[data-r-lag-preset]').forEach((el) => {
    el.classList.toggle('active', el.getAttribute('data-r-lag-preset') === remLagPreset);
  });

  const timerEl = document.getElementById('r-lag-timer');
  if (timerEl) {
    if (enabled && traffic.expiresAt) {
      const remSec = Math.max(0, Math.ceil((Date.parse(traffic.expiresAt) - Date.now()) / 1000));
      timerEl.textContent = `${formatCountdown(remSec)} left`;
    } else {
      timerEl.textContent = '10:00 cap';
    }
  }

  const noteEl = document.getElementById('r-lag-note');
  if (noteEl && traffic.routerQos) {
    const ping = typeof traffic.probe?.latest?.pingMs === 'number' ? ` | RTT ${traffic.probe.latest.pingMs}ms` : '';
    const br = typeof traffic.currentBitrateKbps === 'number' ? ` | ${traffic.currentBitrateKbps} kbps` : '';
    const qos = traffic.routerQos.active ? 'MACY streams + Router QoS LIVE' : 'MACY-served streams only (Router QoS fallback)';
    noteEl.textContent = `${traffic.target?.ip || '192.168.1.244'}: ${qos}${ping}${br}`;
  }
}

function renderState(state) {
  tvState = state;
  const tag = document.getElementById('rem-status');
  tag.textContent = state.online ? (state.mock ? 'MOCK ONLINE' : 'ONLINE') : 'OFFLINE';
  tag.className = `tag ${state.online ? (state.mock ? 'tag-mock' : 'tag-online') : 'tag-alert'}`;
  document.getElementById('rem-transport').textContent = state.transportState || 'STOPPED';
  document.getElementById('rem-title').textContent = state.currentMedia?.title || 'Nothing playing';
  document.getElementById('rem-vol-label').textContent = state.muted ? 'MUTE' : `${state.volume || 0}%`;
  const slider = document.getElementById('r-vol-slider');
  if (document.activeElement !== slider) slider.value = String(state.volume || 0);
  if (state.transports) {
    const atv = state.transports.atvRemote;
    const atvEl = document.getElementById('rem-atv');
    if (atvEl && atv) {
      atvEl.textContent = atv.connected ? 'R: ON' : 'R: OFF';
      atvEl.className = `tag ${atv.connected ? 'tag-online' : ''}`;
    }
    const cast = state.transports.castV2;
    const castEl = document.getElementById('rem-cast');
    if (castEl && cast) {
      castEl.textContent = cast.connected ? 'C: ON' : 'C: OFF';
      castEl.className = `tag ${cast.connected ? 'tag-online' : ''}`;
    }
  }
}

async function checkAuth() {
  try {
    const status = await api('/api/auth/status');
    const pairPanel = document.getElementById('pair-panel');
    const appPanel = document.getElementById('remote-app');
    if (status.authorized) {
      pairPanel.classList.add('hidden');
      appPanel.classList.remove('hidden');
      const [state, traffic] = await Promise.all([
        api('/api/tv/state'),
        api('/api/traffic/status').catch(() => null),
      ]);
      renderState(state);
      if (traffic) renderRemoteTraffic(traffic);
    } else {
      pairPanel.classList.remove('hidden');
      appPanel.classList.add('hidden');
    }
  } catch (err) {
    showToast(err.message);
  }
}

document.getElementById('pair-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = document.getElementById('pin-input').value.trim();
  const errBox = document.getElementById('pair-error');
  errBox.classList.add('hidden');
  try {
    const res = await api('/api/auth/pair', { method: 'POST', body: { pin } });
    if (res.token) {
      setToken(res.token);
      showToast('Unlocked.');
      startEvents();
      checkAuth();
    }
  } catch (err) {
    errBox.textContent = err.message || 'Invalid PIN.';
    errBox.classList.remove('hidden');
  }
});

async function unpairAndLockRemote() {
  try {
    if (getToken()) await api('/api/auth/revoke', { method: 'POST' });
  } catch {
    // ignore
  }
  setToken('');
  checkAuth();
}

document.getElementById('r-unpair').addEventListener('click', unpairAndLockRemote);

document.addEventListener('keydown', (e) => {
  const tag = (document.activeElement?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if (e.shiftKey && e.key.toLowerCase() === 'l') {
    e.preventDefault();
    unpairAndLockRemote();
  }
});

document.querySelectorAll('[data-r-lag-preset]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    remLagPreset = btn.getAttribute('data-r-lag-preset');
    document.querySelectorAll('[data-r-lag-preset]').forEach((el) => {
      el.classList.toggle('active', el.getAttribute('data-r-lag-preset') === remLagPreset);
    });
    if (remTrafficState?.enabled) {
      try {
        const st = await api('/api/traffic/lag', {
          method: 'POST',
          body: { enabled: true, preset: remLagPreset },
        });
        renderRemoteTraffic(st);
        showToast(`Preset: ${REM_PRESET_DESC[remLagPreset] || remLagPreset}`);
      } catch (err) {
        showToast(err.message);
      }
    }
  });
});

document.getElementById('r-lag-toggle').addEventListener('click', async () => {
  const currentlyOn = Boolean(remTrafficState?.enabled);
  if (!currentlyOn) {
    const targetIp = remTrafficState?.target?.ip || '192.168.1.244';
    const targetMac = remTrafficState?.target?.mac || '4c:6b:b8:e6:2c:75';
    const ok = confirm(
      `Enable Lag Switch for Macy TV ONLY (${targetIp} / ${targetMac})?\n` +
        `Preset: ${REM_PRESET_DESC[remLagPreset] || remLagPreset}\n` +
        `Auto-turns OFF after 10 minutes.`
    );
    if (!ok) return;
  }
  try {
    const st = await api('/api/traffic/lag', {
      method: 'POST',
      body: { enabled: !currentlyOn, preset: remLagPreset },
    });
    renderRemoteTraffic(st);
    showToast(st.enabled ? `Lag Switch ON (${st.presetDetail?.label})` : 'Lag Switch OFF');
  } catch (err) {
    showToast(err.message);
  }
});

setInterval(() => {
  if (remTrafficState?.enabled && remTrafficState.expiresAt) {
    const timerEl = document.getElementById('r-lag-timer');
    if (timerEl) {
      const remSec = Math.max(0, Math.ceil((Date.parse(remTrafficState.expiresAt) - Date.now()) / 1000));
      timerEl.textContent = `${formatCountdown(remSec)} left`;
    }
  }
}, 1000);

document.getElementById('r-play').addEventListener('click', () => api('/api/tv/play', { method: 'POST' }).catch((e) => showToast(e.message)));
document.getElementById('r-pause').addEventListener('click', () => api('/api/tv/pause', { method: 'POST' }).catch((e) => showToast(e.message)));
document.getElementById('r-stop').addEventListener('click', () => api('/api/tv/stop', { method: 'POST' }).catch((e) => showToast(e.message)));
document.getElementById('r-prev').addEventListener('click', () => api('/api/queue/prev', { method: 'POST' }).catch((e) => showToast(e.message)));
document.getElementById('r-next').addEventListener('click', () => api('/api/queue/next', { method: 'POST' }).catch((e) => showToast(e.message)));
document.getElementById('r-mute').addEventListener('click', () => api('/api/tv/mute', { method: 'POST', body: {} }).catch((e) => showToast(e.message)));
document.getElementById('r-vol-up').addEventListener('click', () => {
  api('/api/tv/volume-step', { method: 'POST', body: { direction: 'up' } })
    .then((r) => { if (!r.ok) showToast(r.message || 'Volume failed.'); })
    .catch((e) => showToast(e.message));
});
document.getElementById('r-vol-down').addEventListener('click', () => {
  api('/api/tv/volume-step', { method: 'POST', body: { direction: 'down' } })
    .then((r) => { if (!r.ok) showToast(r.message || 'Volume failed.'); })
    .catch((e) => showToast(e.message));
});
document.getElementById('r-vol-slider').addEventListener('change', (e) => {
  api('/api/tv/volume', { method: 'POST', body: { level: Number(e.target.value) } }).catch((err) => showToast(err.message));
});
document.getElementById('r-wake').addEventListener('click', async () => {
  try {
    const r = await api('/api/tv/wake', { method: 'POST' });
    showToast(r.message || 'Wake sent.');
  } catch (err) {
    showToast(err.message);
  }
});
document.getElementById('r-power-off').addEventListener('click', async () => {
  try {
    const r = await api('/api/tv/power-off', { method: 'POST' });
    showToast(r.message || 'Unsupported over DLNA.');
  } catch (err) {
    showToast(err.message);
  }
});

document.querySelectorAll('[data-scene]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    try {
      const r = await api(`/api/automations/scenes/${btn.getAttribute('data-scene')}/run`, { method: 'POST' });
      showToast(`Scene "${r.scene?.name}" executed.`);
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('r-cmd-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('r-cmd-input');
  const box = document.getElementById('r-cmd-reply');
  const text = input.value.trim();
  if (!text) return;
  try {
    const r = await api('/api/command', { method: 'POST', body: { text } });
    box.textContent = r.reply || 'Done.';
    box.className = `notice ${r.fallback ? 'notice-warn' : r.ok ? 'notice-ok' : 'notice-error'}`;
    input.value = '';
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-url-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('r-url-input');
  const url = input.value.trim();
  if (!url) return;
  try {
    await api('/api/cast/url', { method: 'POST', body: { url } });
    showToast('Casting URL.');
    input.value = '';
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-cast-connect').addEventListener('click', async () => {
  try {
    const r = await api('/api/tv/cast/connect', { method: 'POST' });
    showToast(r.message || r.status);
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-atv-start').addEventListener('click', async () => {
  try {
    const r = await api('/api/tv/atv/pair-start', { method: 'POST' });
    showToast(r.message || 'Check Macy TV screen.');
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-atv-pair-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = document.getElementById('r-atv-code').value.trim().toUpperCase();
  try {
    const r = await api('/api/tv/atv/pair-code', { method: 'POST', body: { code } });
    showToast(r.message || '');
    if (r.ok) document.getElementById('r-atv-code').value = '';
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-adb-connect').addEventListener('click', async () => {
  try {
    const r = await api('/api/tv/adb/connect', { method: 'POST' });
    showToast(r.message || r.status);
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-adb-pair-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const port = Number(document.getElementById('r-pair-port').value);
  const code = document.getElementById('r-pair-code').value.trim();
  try {
    const r = await api('/api/tv/adb/pair', { method: 'POST', body: { port, code } });
    showToast(r.message || r.status);
    if (r.ok) document.getElementById('r-pair-code').value = '';
  } catch (err) {
    showToast(err.message);
  }
});

document.querySelectorAll('[data-r-key]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    try {
      const r = await api('/api/tv/key', { method: 'POST', body: { key: btn.getAttribute('data-r-key') } });
      if (!r.ok) showToast(r.message || 'ADB key failed.');
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.querySelectorAll('[data-r-input]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    try {
      const r = await api('/api/tv/input', { method: 'POST', body: { input: btn.getAttribute('data-r-input') } });
      showToast(r.message || 'Input switched.');
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.querySelectorAll('[data-r-app]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const app = btn.getAttribute('data-r-app');
    try {
      const body = app === 'macy' ? { url: window.location.origin + '/' } : { app };
      const r = await api('/api/tv/app', { method: 'POST', body });
      showToast(r.message || 'App launched.');
    } catch (err) {
      showToast(err.message);
    }
  });
});

document.getElementById('r-type-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('r-type-input');
  const text = input.value.trim();
  if (!text) return;
  try {
    const r = await api('/api/tv/type', { method: 'POST', body: { text, submit: true } });
    showToast(r.message || 'Sent.');
    if (r.ok) input.value = '';
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-yt-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('r-yt-input');
  const query = input.value.trim();
  if (!query) return;
  try {
    const r = await api('/api/tv/youtube', { method: 'POST', body: { query } });
    showToast(r.message || 'Sent.');
    if (r.ok) input.value = '';
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-bright-slider').addEventListener('input', (e) => {
  document.getElementById('r-bright-label').textContent = `${e.target.value}%`;
});
document.getElementById('r-bright-slider').addEventListener('change', async (e) => {
  try {
    const r = await api('/api/tv/brightness', { method: 'POST', body: { level: Number(e.target.value) } });
    showToast(r.message || 'Brightness updated.');
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-kill-app').addEventListener('click', async () => {
  try {
    const r = await api('/api/tv/kill-app', { method: 'POST', body: {} });
    showToast(r.message || 'Done.');
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-soft-sleep').addEventListener('click', async () => {
  try {
    const r = await api('/api/tv/soft-sleep', { method: 'POST' });
    showToast(r.message || 'Soft sleep sent.');
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('r-reboot').addEventListener('click', async () => {
  if (!confirm('Reboot Macy TV now?')) return;
  try {
    const r = await api('/api/tv/reboot', { method: 'POST' });
    showToast(r.message || 'Reboot sent.');
  } catch (err) {
    showToast(err.message);
  }
});

let eventSource = null;
function startEvents() {
  if (eventSource) {
    eventSource.close();
  }
  eventSource = subscribeEvents({
    tv_state: renderState,
    traffic_state: renderRemoteTraffic,
  });
}

checkAuth().then(() => {
  if (getToken()) startEvents();
});

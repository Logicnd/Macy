import { hydrateIcons, icon } from '/shared/icons.js';
import { api, subscribeEvents, formatTime, showToast, escapeHtml, withTokenUrl, initCollapsibles } from '/shared/api.js';
import { ensureUnlocked, lockSession } from '/shared/auth-gate.js';
import { initTvNav } from '/shared/tv-nav.js';
import { isTtsEnabled, setTtsEnabled, speakBrowser, createWakeWordListener } from '/shared/voice.js';

hydrateIcons();

let currentTvState = null;
let currentTrafficState = null;
let selectedLagPreset = 'mild';

function formatCountdown(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatPhaseSummary(sum) {
  if (!sum || !sum.count) return 'No samples yet';
  const ping = sum.avgPingMs !== null ? `${sum.avgPingMs}ms` : '--';
  const jit = sum.avgJitterMs !== null ? `${sum.avgJitterMs}ms` : '--';
  const br = sum.avgBitrateKbps !== null ? `${sum.avgBitrateKbps} kbps` : '0 kbps';
  return `RTT ${ping} | Jit ${jit} | ${br}`;
}

function buildPolylinePoints(values, width = 600, height = 128, padY = 8) {
  if (!values || values.length === 0) return '';
  const valid = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (valid.length === 0) return '';
  const maxVal = Math.max(10, ...valid);
  const usableH = height - padY * 2;
  const stepX = values.length > 1 ? width / (values.length - 1) : width;
  const pts = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const x = Math.round(i * stepX * 10) / 10;
    const y = Math.round((height - padY - (Math.min(v, maxVal) / maxVal) * usableH) * 10) / 10;
    pts.push(`${x},${y}`);
  }
  return pts.join(' ');
}

function renderTrafficState(traffic) {
  if (!traffic) return;
  currentTrafficState = traffic;
  if (traffic.preset) {
    selectedLagPreset = traffic.preset;
  }

  const enabled = Boolean(traffic.enabled);
  const presetLabel = traffic.presetDetail?.label || selectedLagPreset.toUpperCase();
  const topTag = document.getElementById('lag-status-tag');
  if (topTag) {
    topTag.textContent = enabled ? `LAG: ON (${presetLabel.toUpperCase()})` : 'LAG: OFF';
    topTag.className = `tag ${enabled ? 'tag-alert' : ''}`;
  }

  const badge = document.getElementById('lag-panel-badge');
  if (badge) {
    badge.textContent = enabled ? `ON - ${presetLabel.toUpperCase()}` : 'OFF';
    badge.className = `tag ${enabled ? 'tag-alert' : ''}`;
  }

  const bar = document.getElementById('lag-bar');
  if (bar) bar.classList.toggle('lag-active', enabled);

  const btn = document.getElementById('btn-lag-toggle');
  const btnLabel = document.getElementById('lag-btn-label');
  if (btn && btnLabel) {
    btn.classList.toggle('btn-lag-on', enabled);
    btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    btnLabel.textContent = enabled ? 'Lag Switch: ON' : 'Lag Switch: OFF';
  }

  document.querySelectorAll('[data-lag-preset]').forEach((el) => {
    const p = el.getAttribute('data-lag-preset');
    el.classList.toggle('active', p === selectedLagPreset);
  });

  const targetTag = document.getElementById('lag-target-tag');
  if (targetTag && traffic.target) {
    targetTag.textContent = `${traffic.target.ip} / ${traffic.target.mac}`;
  }

  const timerEl = document.getElementById('lag-timer-label');
  if (timerEl) {
    if (enabled && traffic.expiresAt) {
      const remSec = Math.max(0, Math.ceil((Date.parse(traffic.expiresAt) - Date.now()) / 1000));
      timerEl.textContent = `Auto-off in ${formatCountdown(remSec)}`;
    } else {
      timerEl.textContent = 'Auto-off: 10:00 cap';
    }
  }

  const streamsTag = document.getElementById('lag-streams-tag');
  if (streamsTag) {
    const count = Number(traffic.activeTvStreams) || 0;
    streamsTag.textContent = `STREAMS: ${count}`;
    streamsTag.className = `tag ${count > 0 ? 'tag-info' : ''}`;
  }

  const qosTag = document.getElementById('lag-qos-tag');
  if (qosTag && traffic.routerQos) {
    qosTag.textContent = traffic.routerQos.active ? 'QOS: LIVE' : 'QOS: FALLBACK';
    qosTag.className = `tag ${traffic.routerQos.active ? 'tag-online' : 'tag-mock'}`;
    qosTag.title = traffic.routerQos.message || '';
  }

  const scopeNote = document.getElementById('lag-scope-note');
  if (scopeNote && traffic.shapingScope) {
    scopeNote.textContent = traffic.shapingScope.summary;
    scopeNote.className = `notice ${enabled ? 'notice-warn' : ''}`;
  }

  const probe = traffic.probe;
  if (probe) {
    const probeMeta = document.getElementById('lag-probe-meta');
    if (probeMeta) {
      probeMeta.textContent = probe.reason || (probe.available ? 'Python sidecar active' : 'Graceful fallback');
    }
    const latest = probe.latest || {};
    const pingEl = document.getElementById('lag-cur-ping');
    const jitEl = document.getElementById('lag-cur-jitter');
    const brEl = document.getElementById('lag-cur-bitrate');
    if (pingEl) pingEl.textContent = typeof latest.pingMs === 'number' ? `${latest.pingMs} ms` : '-- ms';
    if (jitEl) jitEl.textContent = typeof latest.jitterMs === 'number' ? `${latest.jitterMs} ms` : '-- ms';
    if (brEl) {
      const br = typeof traffic.currentBitrateKbps === 'number' ? traffic.currentBitrateKbps : (latest.bitrateKbps || 0);
      brEl.textContent = `${br} kbps`;
    }

    const lossEl = document.getElementById('lag-loss-stat');
    if (lossEl && traffic.stats) {
      lossEl.textContent = `Shaped reqs: ${traffic.stats.shapedRequests || 0} | Loss sim stalls: ${traffic.stats.simulatedLossEvents || 0}`;
    }

    const samples = Array.isArray(probe.samples) ? probe.samples : [];
    const pingPts = buildPolylinePoints(samples.map((s) => s.pingMs));
    const jitPts = buildPolylinePoints(samples.map((s) => s.jitterMs));
    const brPts = buildPolylinePoints(samples.map((s) => s.bitrateKbps));
    document.getElementById('lag-line-ping')?.setAttribute('points', pingPts);
    document.getElementById('lag-line-jitter')?.setAttribute('points', jitPts);
    document.getElementById('lag-line-bitrate')?.setAttribute('points', brPts);

    const bandsGroup = document.getElementById('lag-chart-bands');
    if (bandsGroup) {
      if (samples.length > 1) {
        const step = 600 / (samples.length - 1);
        const rects = [];
        for (let i = 0; i < samples.length; i += 1) {
          if (samples[i].phase === 'during') {
            const x = Math.max(0, i * step - step / 2);
            rects.push(`<rect x="${x.toFixed(1)}" y="0" width="${Math.max(2, step).toFixed(1)}" height="128" fill="#d83c3e" fill-opacity="0.13"></rect>`);
          }
        }
        bandsGroup.innerHTML = rects.join('');
      } else {
        bandsGroup.innerHTML = '';
      }
    }

    const sum = probe.summary || {};
    const bEl = document.getElementById('lag-sum-before');
    const dEl = document.getElementById('lag-sum-during');
    const aEl = document.getElementById('lag-sum-after');
    if (bEl) bEl.textContent = formatPhaseSummary(sum.before);
    if (dEl) dEl.textContent = formatPhaseSummary(sum.during);
    if (aEl) aEl.textContent = formatPhaseSummary(sum.after);
  }
}

function updateClock() {
  const now = new Date();
  document.getElementById('clock-time').textContent = now.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  document.getElementById('clock-date').textContent = now.toLocaleDateString([], {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  document.getElementById('clock-tz').textContent =
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'LOCAL';
}

function renderAdbState(adb) {
  if (!adb) return;
  const tag = document.getElementById('adb-status-tag');
  const status = String(adb.status || 'disconnected').toUpperCase();
  tag.textContent = `ADB: ${status}`;
  tag.className = `tag ${
    adb.status === 'device'
      ? 'tag-online'
      : adb.status === 'mock'
      ? 'tag-mock'
      : adb.status === 'unauthorized'
      ? 'tag-mock'
      : 'tag-alert'
  }`;
  document.getElementById('adb-fg-app').textContent = `App: ${adb.foregroundApp || '--'}`;
}

function renderTvState(state) {
  currentTvState = state;
  const tag = document.getElementById('tv-status-tag');
  tag.textContent = state.online ? 'TV: ONLINE' : 'TV: OFFLINE';
  tag.className = `tag ${state.online ? 'tag-online' : 'tag-alert'}`;

  renderAdbState(state.adb);
  if (state.transports) {
    const atv = state.transports.atvRemote;
    const atvTag = document.getElementById('atv-status-tag');
    if (atvTag && atv) {
      atvTag.textContent = `REMOTE: ${String(atv.status || 'OFF').toUpperCase()}`;
      atvTag.className = `tag ${atv.connected ? 'tag-online' : atv.status === 'mock' ? 'tag-mock' : atv.pairing ? 'tag-mock' : ''}`;
    }
    const cast = state.transports.castV2;
    const castTag = document.getElementById('cast-status-tag');
    if (castTag && cast) {
      castTag.textContent = `CAST: ${cast.connected ? 'ON' : cast.status === 'mock' ? 'MOCK' : 'OFF'}`;
      castTag.className = `tag ${cast.connected ? 'tag-online' : cast.status === 'mock' ? 'tag-mock' : ''}`;
    }
  }

  document.getElementById('mock-tag').classList.toggle('hidden', !state.mock);
  document.getElementById('tv-target').textContent = `${state.ip || '192.168.1.244'} | ${state.mac || ''}`;
  const lanUrlEl = document.getElementById('lan-url-text');
  if (lanUrlEl) {
    lanUrlEl.textContent = state.networkUrls?.dashboard || `${window.location.origin}/`;
  }

  const transportTag = document.getElementById('transport-tag');
  transportTag.textContent = state.transportState || 'STOPPED';
  transportTag.className = `tag ${state.transportState === 'PLAYING' ? 'tag-online' : ''}`;

  const media = state.currentMedia;
  document.getElementById('np-title').textContent = media ? media.title : 'Nothing playing';
  document.getElementById('np-sub').textContent = media
    ? `${media.mediaType || 'media'} | ${media.mimeType || ''}${media.subtitleUrl ? ' | SUB' : ''}`
    : 'Idle';

  const pos = Number(state.positionSec) || 0;
  const dur = Number(state.durationSec) || 0;
  document.getElementById('np-pos').textContent = formatTime(pos);
  document.getElementById('np-dur').textContent = formatTime(dur);
  const slider = document.getElementById('seek-slider');
  slider.max = String(dur > 0 ? dur : 100);
  if (document.activeElement !== slider) {
    slider.value = String(dur > 0 ? Math.min(pos, dur) : 0);
  }

  const vol = Number(state.volume) || 0;
  const volSlider = document.getElementById('vol-slider');
  if (document.activeElement !== volSlider) volSlider.value = String(vol);
  document.getElementById('vol-label').textContent = state.muted ? 'MUTE' : `${vol}%`;
  document.getElementById('btn-mute').innerHTML = icon(state.muted ? 'mute' : 'volume', 16);
}

function renderQueue(queue) {
  const items = queue?.items || [];
  document.getElementById('queue-count').textContent = String(items.length);
  const list = document.getElementById('queue-list');
  if (items.length === 0) {
    list.innerHTML = '<div class="dim">Queue is empty. Cast from Library or URL.</div>';
    return;
  }
  list.innerHTML = items
    .map(
      (item, idx) => `
      <div class="queue-item ${idx === queue.currentIndex ? 'current' : ''}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
          <span class="mono dim">${idx + 1}.</span> ${escapeHtml(item.title)}
        </span>
        <span class="btn-row">
          <button type="button" class="btn btn-sm" data-queue-play="${idx}" data-focusable>Play</button>
          <button type="button" class="btn btn-sm" data-queue-del="${idx}" data-focusable>${icon('trash', 13)}</button>
        </span>
      </div>`
    )
    .join('');

  list.querySelectorAll('[data-queue-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      api(`/api/queue/play/${btn.getAttribute('data-queue-play')}`, { method: 'POST' })
        .catch((err) => showToast(err.message));
    });
  });
  list.querySelectorAll('[data-queue-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      api(`/api/queue/${btn.getAttribute('data-queue-del')}`, { method: 'DELETE' })
        .catch((err) => showToast(err.message));
    });
  });
}

async function loadWeather(force = false) {
  const body = document.getElementById('weather-body');
  try {
    const w = await api(`/api/weather${force ? '?force=1' : ''}`);
    if (w.offline || !w.current) {
      body.innerHTML = `<div class="notice notice-warn">Weather offline (${escapeHtml(w.location)}): ${escapeHtml(w.error || 'No connection')}</div>`;
      return;
    }
    const forecastHtml = (w.forecast || [])
      .map(
        (d) => `
        <div class="forecast-cell">
          <div class="dim mono">${escapeHtml(d.date.slice(5))}</div>
          <div style="margin: 4px 0;">${icon(d.icon, 20)}</div>
          <div class="mono"><strong>${d.highC}C</strong> / ${d.lowC}C</div>
        </div>`
      )
      .join('');
    body.innerHTML = `
      <div class="weather-main">
        <div style="color: var(--accent-amber);">${icon(w.current.icon, 48)}</div>
        <div>
          <div class="weather-temp">${w.current.temperatureC}C</div>
          <div class="muted">${escapeHtml(w.location)} - ${escapeHtml(w.current.label)}</div>
          <div class="mono dim" style="font-size: 0.8rem;">Feels ${w.current.feelsLikeC}C | Hum ${w.current.humidity}% | Wind ${w.current.windKph} km/h</div>
        </div>
      </div>
      <div class="forecast-row">${forecastHtml}</div>`;
  } catch (err) {
    body.innerHTML = `<div class="notice notice-error">${escapeHtml(err.message)}</div>`;
  }
}

async function loadSystem() {
  try {
    const s = await api('/api/system');
    document.getElementById('sys-host').textContent = s.hostname;
    document.getElementById('sys-cpu').textContent = `${s.cpuPercent}%`;
    document.getElementById('bar-cpu').style.width = `${s.cpuPercent}%`;
    document.getElementById('sys-ram').textContent = `${s.memory.percent}%`;
    document.getElementById('bar-ram').style.width = `${s.memory.percent}%`;
    document.getElementById('sys-ram-sub').textContent = `${s.memory.usedGb} / ${s.memory.totalGb} GB`;
    if (s.disk) {
      document.getElementById('sys-disk').textContent = `${s.disk.percent}%`;
      document.getElementById('bar-disk').style.width = `${s.disk.percent}%`;
      document.getElementById('sys-disk-sub').textContent = `${s.disk.freeGb} GB free`;
    } else {
      document.getElementById('sys-disk').textContent = 'N/A';
      document.getElementById('sys-disk-sub').textContent = 'unavailable';
    }
    const hrs = Math.floor(s.uptimeSec / 3600);
    const mins = Math.floor((s.uptimeSec % 3600) / 60);
    document.getElementById('sys-uptime').textContent = `${hrs}h ${mins}m`;
    document.getElementById('sys-ip').textContent = s.lanIp;
  } catch {
    // ignore transient errors
  }
}

async function loadNetwork(force = false) {
  const tbody = document.getElementById('net-body');
  try {
    const { devices } = await api(`/api/network${force ? '?force=1' : ''}`);
    if (!devices || devices.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="dim">No devices reported by ARP.</td></tr>';
      return;
    }
    tbody.innerHTML = devices
      .map(
        (d) => `
        <tr>
          <td><strong>${escapeHtml(d.label)}</strong>${d.isTv ? ' <span class="tag tag-online">TV</span>' : ''}${d.isHost ? ' <span class="tag tag-info">HOST</span>' : ''}</td>
          <td class="mono">${escapeHtml(d.ip)}</td>
          <td class="mono">${escapeHtml(d.mac)}</td>
          <td class="mono dim">${escapeHtml(d.type)}</td>
        </tr>`
      )
      .join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" class="dim">${escapeHtml(err.message)}</td></tr>`;
  }
}

function applyAuthControls(auth) {
  if (auth.pin) {
    const pinTag = document.getElementById('pin-tag');
    pinTag.textContent = `PIN: ${auth.pin}`;
    pinTag.classList.remove('hidden');
    document.getElementById('btn-rotate-pin').classList.remove('hidden');
    document.getElementById('btn-revoke-all').classList.remove('hidden');
  }
  if (auth.paired && !auth.isLocalhost) {
    document.getElementById('btn-lock').classList.remove('hidden');
  }
}

let lastCommandReply = '';
function showCommandReply(res) {
  const box = document.getElementById('cmd-reply');
  const sourceEl = document.getElementById('cmd-source');
  sourceEl.textContent = `${res.source || 'rules'} -> ${res.intent || 'unknown'}`;
  const replyText = res.reply || (res.ok ? 'Done.' : 'Failed.');
  lastCommandReply = replyText;
  box.textContent = replyText;
  box.className = `notice ${res.fallback ? 'notice-warn' : res.ok ? 'notice-ok' : 'notice-error'}`;
  if (isTtsEnabled()) {
    speakBrowser(replyText);
  }
  if (res.navigate && res.navigate !== '/') {
    setTimeout(() => {
      window.location.href = res.navigate;
    }, 600);
  }
}

function bindControls() {
  document.getElementById('cmd-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('cmd-input');
    const text = input.value.trim();
    if (!text) return;
    try {
      const res = await api('/api/command', { method: 'POST', body: { text } });
      showCommandReply(res);
      input.value = '';
    } catch (err) {
      showToast(err.message);
    }
  });

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micBtn = document.getElementById('mic-btn');
  if (!SpeechRec) {
    micBtn.disabled = true;
    micBtn.title = 'Browser does not expose Web Speech API';
  } else {
    micBtn.addEventListener('click', () => {
      const rec = new SpeechRec();
      rec.lang = 'en-US';
      rec.interimResults = false;
      micBtn.classList.add('btn-warn');
      rec.onresult = async (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript || '';
        document.getElementById('cmd-input').value = transcript;
        if (transcript) {
          try {
            const res = await api('/api/command', { method: 'POST', body: { text: transcript } });
            showCommandReply(res);
          } catch (err) {
            showToast(err.message);
          }
        }
      };
      rec.onerror = () => showToast('Voice capture failed or cancelled.');
      rec.onend = () => micBtn.classList.remove('btn-warn');
      rec.start();
    });
  }

  // TTS browser toggle + Host PC SAPI TTS + continuous "Hey Macy" Wake Word
  const ttsBtn = document.getElementById('btn-tts-toggle');
  function renderTtsBtn() {
    const on = isTtsEnabled();
    ttsBtn.classList.toggle('btn-good', on);
    ttsBtn.textContent = on ? 'TTS ON' : 'TTS';
  }
  renderTtsBtn();
  ttsBtn.addEventListener('click', () => {
    const next = !isTtsEnabled();
    setTtsEnabled(next);
    renderTtsBtn();
    showToast(next ? 'Browser TTS enabled.' : 'Browser TTS muted.');
  });

  document.getElementById('btn-host-tts').addEventListener('click', async () => {
    const text = lastCommandReply || 'MACY online and ready.';
    try {
      const r = await api('/api/tts/speak', { method: 'POST', body: { text } });
      showToast(r.message || (r.ok ? 'Spoke on host.' : 'Host TTS failed.'));
    } catch (err) {
      showToast(err.message);
    }
  });

  const wakeBtn = document.getElementById('btn-wake-word');
  const wakeListener = createWakeWordListener({
    onCommand: async (cmd) => {
      document.getElementById('cmd-input').value = cmd;
      showToast(`Heard: "${cmd}"`);
      try {
        const res = await api('/api/command', { method: 'POST', body: { text: cmd } });
        showCommandReply(res);
      } catch (err) {
        showToast(err.message);
      }
    },
    onState: (state) => {
      wakeBtn.classList.toggle('btn-good', state === 'listening');
      wakeBtn.textContent = state === 'listening' ? 'Listening' : state === 'denied' ? 'Mic Denied' : 'Wake Word';
    },
  });
  if (!wakeListener.supported) {
    wakeBtn.disabled = true;
    wakeBtn.title = 'Web Speech API unavailable (requires localhost or HTTPS)';
  } else {
    wakeBtn.addEventListener('click', () => {
      if (wakeListener.isActive()) {
        wakeListener.stop();
        showToast('Wake word stopped.');
      } else {
        wakeListener.start();
        showToast('Say "Hey Macy <command>"...');
      }
    });
  }

  document.getElementById('btn-discover').addEventListener('click', () =>
    api('/api/tv/discover', { method: 'POST' })
      .then((r) => showToast(r.ok ? `Found ${r.devices.length} renderer(s).` : r.message || 'No TV found.'))
      .catch((e) => showToast(e.message))
  );

  document.getElementById('btn-rotate-pin').addEventListener('click', async () => {
    try {
      const r = await api('/api/auth/rotate-pin', { method: 'POST' });
      document.getElementById('pin-tag').textContent = `PIN: ${r.pin}`;
      showToast(`Rotated PIN to ${r.pin}`);
    } catch (e) {
      showToast(e.message);
    }
  });
  document.getElementById('btn-revoke-all').addEventListener('click', async () => {
    try {
      const r = await api('/api/auth/revoke-all', { method: 'POST' });
      showToast(`Revoked ${r.revokedCount} anonymous session(s).`);
    } catch (e) {
      showToast(e.message);
    }
  });
  document.getElementById('btn-lock').addEventListener('click', lockSession);

  document.getElementById('btn-copy-url').addEventListener('click', async () => {
    const url = document.getElementById('lan-url-text').textContent.trim();
    try {
      await navigator.clipboard.writeText(url);
      showToast(`Copied ${url}`);
    } catch {
      showToast(`LAN URL: ${url}`);
    }
  });

  // Deck quick TV strip (mobile-friendly mirrors of volume/mute/wake/off)
  document.getElementById('deck-vol-down').addEventListener('click', () => {
    api('/api/tv/volume-step', { method: 'POST', body: { direction: 'down' } })
      .then((r) => { if (!r.ok) showToast(r.message || 'Volume failed.'); })
      .catch((e) => showToast(e.message));
  });
  document.getElementById('deck-vol-up').addEventListener('click', () => {
    api('/api/tv/volume-step', { method: 'POST', body: { direction: 'up' } })
      .then((r) => { if (!r.ok) showToast(r.message || 'Volume failed.'); })
      .catch((e) => showToast(e.message));
  });
  document.getElementById('deck-mute').addEventListener('click', () =>
    api('/api/tv/mute', { method: 'POST', body: {} }).catch((e) => showToast(e.message))
  );
  document.getElementById('deck-wake').addEventListener('click', () =>
    api('/api/tv/wake', { method: 'POST' }).then((r) => showToast(r.message || 'Wake sent.')).catch((e) => showToast(e.message))
  );
  document.getElementById('deck-power-off').addEventListener('click', () =>
    api('/api/tv/power-off', { method: 'POST' }).then((r) => showToast(r.message || 'Power off requested.')).catch((e) => showToast(e.message))
  );

  // Cast v2 & Remote v2 controls
  document.getElementById('btn-cast-connect').addEventListener('click', async () => {
    try {
      const r = await api('/api/tv/cast/connect', { method: 'POST' });
      showToast(r.message || r.status);
    } catch (e) {
      showToast(e.message);
    }
  });

  document.getElementById('btn-atv-start').addEventListener('click', async () => {
    const msg = document.getElementById('atv-pair-msg');
    msg.textContent = 'Requesting code on Macy TV...';
    try {
      const r = await api('/api/tv/atv/pair-start', { method: 'POST' });
      msg.textContent = r.message || '';
      showToast(r.message || 'Check Macy TV screen.');
    } catch (e) {
      msg.textContent = e.message;
      showToast(e.message);
    }
  });

  document.getElementById('atv-pair-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = document.getElementById('atv-pair-code').value.trim().toUpperCase();
    const msg = document.getElementById('atv-pair-msg');
    msg.textContent = 'Submitting code...';
    try {
      const r = await api('/api/tv/atv/pair-code', { method: 'POST', body: { code } });
      msg.textContent = r.message || '';
      showToast(r.message || '');
      if (r.ok) document.getElementById('atv-pair-code').value = '';
    } catch (err) {
      msg.textContent = err.message;
      showToast(err.message);
    }
  });

  // ADB Deck controls
  document.getElementById('btn-adb-connect').addEventListener('click', async () => {
    const msg = document.getElementById('adb-pair-msg');
    msg.textContent = 'Connecting...';
    try {
      const r = await api('/api/tv/adb/connect', { method: 'POST' });
      msg.textContent = r.message || r.status;
      showToast(r.message || r.status);
      const st = await api('/api/tv/adb/status');
      renderAdbState(st);
    } catch (e) {
      msg.textContent = e.message;
      showToast(e.message);
    }
  });

  document.getElementById('adb-pair-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const port = Number(document.getElementById('adb-pair-port').value);
    const code = document.getElementById('adb-pair-code').value.trim();
    const msg = document.getElementById('adb-pair-msg');
    msg.textContent = 'Sending pair PIN to TV...';
    try {
      const r = await api('/api/tv/adb/pair', { method: 'POST', body: { port, code } });
      msg.textContent = r.message || r.status;
      showToast(r.message || r.status);
      if (r.ok) {
        document.getElementById('adb-pair-code').value = '';
      }
      const st = await api('/api/tv/adb/status');
      renderAdbState(st);
    } catch (err) {
      msg.textContent = err.message;
      showToast(err.message);
    }
  });

  document.getElementById('btn-adb-shot').addEventListener('click', () => {
    const wrap = document.getElementById('adb-shot-wrap');
    const img = document.getElementById('adb-shot-img');
    img.onerror = () => {
      wrap.classList.add('hidden');
      showToast('Screenshot unavailable. Connect ADB to Macy TV first.');
    };
    img.onload = () => wrap.classList.remove('hidden');
    img.src = withTokenUrl(`/api/tv/screenshot?t=${Date.now()}`);
  });

  document.querySelectorAll('[data-adb-key]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const r = await api('/api/tv/key', { method: 'POST', body: { key: btn.getAttribute('data-adb-key') } });
        if (!r.ok) showToast(r.message || 'ADB key failed.');
      } catch (e) {
        showToast(e.message);
      }
    });
  });

  document.querySelectorAll('[data-adb-input]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const r = await api('/api/tv/input', { method: 'POST', body: { input: btn.getAttribute('data-adb-input') } });
        showToast(r.message || 'Input switched.');
      } catch (e) {
        showToast(e.message);
      }
    });
  });

  document.querySelectorAll('[data-adb-app]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const app = btn.getAttribute('data-adb-app');
      try {
        const body = app === 'macy' ? { url: window.location.origin + '/' } : { app };
        const r = await api('/api/tv/app', { method: 'POST', body });
        showToast(r.message || `Launched ${app}.`);
      } catch (e) {
        showToast(e.message);
      }
    });
  });

  async function sendTvText(submit) {
    const input = document.getElementById('adb-type-input');
    const text = input.value.trim();
    if (!text) return;
    try {
      const r = await api('/api/tv/type', { method: 'POST', body: { text, submit } });
      showToast(r.message || 'Sent text.');
      if (r.ok) input.value = '';
    } catch (e) {
      showToast(e.message);
    }
  }
  document.getElementById('adb-type-form').addEventListener('submit', (e) => {
    e.preventDefault();
    sendTvText(false);
  });
  document.getElementById('adb-type-enter').addEventListener('click', () => sendTvText(true));

  // Real TV Actions (Direct OS)
  document.getElementById('tv-notify-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('tv-notify-msg');
    const message = input.value.trim();
    if (!message) return;
    try {
      const r = await api('/api/tv/notify', { method: 'POST', body: { title: 'MACY', message } });
      showToast(r.detail || r.message || 'Popup sent.');
      if (r.ok) input.value = '';
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('yt-search-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('yt-search-input');
    const query = input.value.trim();
    if (!query) return;
    try {
      const r = await api('/api/tv/youtube', { method: 'POST', body: { query } });
      showToast(r.message || 'YouTube search sent.');
      if (r.ok) input.value = '';
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('tv-bright-slider').addEventListener('input', (e) => {
    document.getElementById('tv-bright-label').textContent = `${e.target.value}%`;
  });
  document.getElementById('tv-bright-slider').addEventListener('change', async (e) => {
    try {
      const r = await api('/api/tv/brightness', { method: 'POST', body: { level: Number(e.target.value) } });
      showToast(r.message || 'Brightness updated.');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btn-kill-app').addEventListener('click', async () => {
    try {
      const r = await api('/api/tv/kill-app', { method: 'POST', body: {} });
      showToast(r.message || 'Done.');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btn-soft-sleep').addEventListener('click', async () => {
    try {
      const r = await api('/api/tv/soft-sleep', { method: 'POST' });
      showToast(r.message || 'Soft sleep sent.');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btn-stay-awake-on').addEventListener('click', async () => {
    try {
      const r = await api('/api/tv/stay-awake', { method: 'POST', body: { enabled: true } });
      showToast(r.message || 'Stay Awake ON.');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btn-stay-awake-off').addEventListener('click', async () => {
    try {
      const r = await api('/api/tv/stay-awake', { method: 'POST', body: { enabled: false } });
      showToast(r.message || 'Stay Awake OFF.');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btn-tv-info').addEventListener('click', async () => {
    const box = document.getElementById('tv-info-box');
    try {
      const info = await api('/api/tv/info');
      if (!info.ok) {
        box.textContent = info.message || 'TV info unavailable.';
      } else {
        const memPart = info.memory ? ` | RAM: ${info.memory.percent}% (${info.memory.usedMb}/${info.memory.totalMb}MB)` : '';
        const loadPart = info.loadAvg ? ` | Load: ${info.loadAvg}` : '';
        box.textContent = `Model: ${info.model} | Android ${info.androidVersion}${memPart}${loadPart} | Vol: ${info.volume ?? '--'}% | Bright: ${info.brightness ?? '--'}% | ${info.uptime}`;
        if (typeof info.brightness === 'number') {
          document.getElementById('tv-bright-slider').value = String(info.brightness);
          document.getElementById('tv-bright-label').textContent = `${info.brightness}%`;
        }
      }
      box.classList.remove('hidden');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btn-tv-reboot').addEventListener('click', async () => {
    if (!confirm('Reboot Macy TV now?')) return;
    try {
      const r = await api('/api/tv/reboot', { method: 'POST' });
      showToast(r.message || 'Reboot sent.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Simple / Nerd progressive-disclosure mode switch
  const SIMPLE_OPEN = new Set(['deck', 'deck_apps', 'deck_dpad', 'lag', 'cmd', 'clock', 'weather']);
  const NERD_OPEN = new Set(['deck', 'deck_apps', 'deck_dpad', 'lag', 'cmd', 'now', 'power', 'nerd', 'tv', 'sys', 'net', 'deck_type']);
  function applyViewMode(mode) {
    const isNerd = mode === 'nerd';
    const openSet = isNerd ? NERD_OPEN : SIMPLE_OPEN;
    document.getElementById('btn-mode-simple').classList.toggle('active', !isNerd);
    document.getElementById('btn-mode-nerd').classList.toggle('active', isNerd);
    document.querySelectorAll('details[data-fold-id]').forEach((el) => {
      const id = el.getAttribute('data-fold-id');
      el.open = openSet.has(id);
    });
    try {
      localStorage.setItem('macy_view_mode', mode);
    } catch {
      // ignore
    }
  }
  document.getElementById('btn-mode-simple').addEventListener('click', () => applyViewMode('simple'));
  document.getElementById('btn-mode-nerd').addEventListener('click', () => applyViewMode('nerd'));
  try {
    const savedMode = localStorage.getItem('macy_view_mode');
    if (savedMode === 'nerd') {
      document.getElementById('btn-mode-simple').classList.remove('active');
      document.getElementById('btn-mode-nerd').classList.add('active');
    }
  } catch {
    // ignore
  }

  // Nerd Console: Live ADB Shell
  async function runShell(command) {
    const out = document.getElementById('adb-shell-out');
    const cmd = String(command || '').trim();
    if (!cmd) return;
    out.textContent = `$ ${cmd}\nRunning...`;
    try {
      const r = await api('/api/tv/adb/shell', { method: 'POST', body: { command: cmd } });
      const body = [r.stdout, r.stderr].filter(Boolean).join('\n').trim() || r.message || '(empty output)';
      out.textContent = `$ ${cmd} [${r.durationMs ?? 0}ms]\n${body}`;
    } catch (err) {
      out.textContent = `$ ${cmd}\nError: ${err.message}`;
    }
  }
  document.getElementById('adb-shell-form').addEventListener('submit', (e) => {
    e.preventDefault();
    runShell(document.getElementById('adb-shell-input').value);
  });
  document.querySelectorAll('[data-shell-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cmd = btn.getAttribute('data-shell-preset');
      document.getElementById('adb-shell-input').value = cmd;
      runShell(cmd);
    });
  });

  // Nerd Console: Installed TV Packages
  let loadedPackages = [];
  function renderPackages() {
    const filter = document.getElementById('pkg-filter').value.trim().toLowerCase();
    const list = document.getElementById('pkg-list');
    const items = filter ? loadedPackages.filter((p) => p.toLowerCase().includes(filter)) : loadedPackages;
    if (items.length === 0) {
      list.innerHTML = '<div class="dim mono" style="font-size:0.78rem;">No matching packages.</div>';
      return;
    }
    list.innerHTML = items
      .slice(0, 120)
      .map(
        (pkg) => `
        <div class="pkg-row">
          <span class="pkg-name" title="${escapeHtml(pkg)}">${escapeHtml(pkg)}</span>
          <span class="btn-row" style="gap:4px;">
            <button type="button" class="btn btn-sm" data-pkg-launch="${escapeHtml(pkg)}">Run</button>
            <button type="button" class="btn btn-sm btn-warn" data-pkg-kill="${escapeHtml(pkg)}">Kill</button>
          </span>
        </div>`
      )
      .join('');
    list.querySelectorAll('[data-pkg-launch]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pkg = btn.getAttribute('data-pkg-launch');
        const r = await api('/api/tv/app', { method: 'POST', body: { app: pkg } }).catch((e) => ({ message: e.message }));
        showToast(r.message || `Launched ${pkg}`);
      });
    });
    list.querySelectorAll('[data-pkg-kill]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pkg = btn.getAttribute('data-pkg-kill');
        const r = await api('/api/tv/kill-app', { method: 'POST', body: { pkg } }).catch((e) => ({ message: e.message }));
        showToast(r.message || `Killed ${pkg}`);
      });
    });
  }
  async function loadPackages(all = false) {
    const list = document.getElementById('pkg-list');
    list.innerHTML = '<div class="dim mono" style="font-size:0.78rem;">Loading packages...</div>';
    try {
      const r = await api(`/api/tv/adb/packages${all ? '?all=1' : ''}`);
      if (!r.ok) {
        list.innerHTML = `<div class="dim mono" style="font-size:0.78rem;">${escapeHtml(r.message || 'Unavailable')}</div>`;
        return;
      }
      loadedPackages = r.packages || [];
      renderPackages();
    } catch (err) {
      list.innerHTML = `<div class="dim mono" style="font-size:0.78rem;">${escapeHtml(err.message)}</div>`;
    }
  }
  document.getElementById('btn-load-pkgs').addEventListener('click', () => loadPackages(false));
  document.getElementById('btn-load-pkgs-all').addEventListener('click', () => loadPackages(true));
  document.getElementById('pkg-filter').addEventListener('input', renderPackages);

  // Nerd Console: Raw JSON State Inspector
  document.getElementById('btn-raw-state').addEventListener('click', async () => {
    const out = document.getElementById('raw-state-out');
    try {
      const state = await api('/api/tv/state');
      out.textContent = JSON.stringify(state, null, 2);
    } catch (err) {
      out.textContent = `Error: ${err.message}`;
    }
  });

  // Discreet Stealth Mode + keyboard shortcuts (Shift+S = Stealth, Shift+L = Lock)
  const stealthBtn = document.getElementById('btn-stealth');
  function applyStealth(enabled) {
    document.body.classList.toggle('stealth', enabled);
    stealthBtn.classList.toggle('stealth-on', enabled);
    document.title = enabled ? 'Status - Console' : 'MACY - Dashboard';
    try {
      localStorage.setItem('macy_stealth', enabled ? '1' : '0');
    } catch {
      // ignore
    }
  }
  stealthBtn.addEventListener('click', () => {
    applyStealth(!document.body.classList.contains('stealth'));
  });
  try {
    if (localStorage.getItem('macy_stealth') === '1') applyStealth(true);
  } catch {
    // ignore
  }
  document.addEventListener('keydown', (e) => {
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      applyStealth(!document.body.classList.contains('stealth'));
    } else if (e.shiftKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      lockSession();
    }
  });

  // Live 3s TV Screenshot preview toggle
  let liveShotTimer = null;
  const liveShotBtn = document.getElementById('btn-shot-live');
  function grabShot() {
    const wrap = document.getElementById('adb-shot-wrap');
    const img = document.getElementById('adb-shot-img');
    img.onerror = () => {
      wrap.classList.add('hidden');
      showToast('Live screenshot failed. Check ADB connection.');
    };
    img.onload = () => wrap.classList.remove('hidden');
    img.src = withTokenUrl(`/api/tv/screenshot?t=${Date.now()}`);
  }
  liveShotBtn.addEventListener('click', () => {
    if (liveShotTimer) {
      clearInterval(liveShotTimer);
      liveShotTimer = null;
      liveShotBtn.classList.remove('btn-good');
      liveShotBtn.textContent = 'Live 3s';
      return;
    }
    liveShotBtn.classList.add('btn-good');
    liveShotBtn.textContent = 'Live ON';
    grabShot();
    liveShotTimer = setInterval(grabShot, 3000);
  });
  window.addEventListener('beforeunload', () => {
    if (liveShotTimer) clearInterval(liveShotTimer);
  });

  // Quiet Mode 1-tap macro
  document.getElementById('btn-quiet-mode').addEventListener('click', async () => {
    try {
      const r = await api('/api/tv/macro', { method: 'POST', body: { script: 'vol:0; bright:15; softsleep' } });
      showToast(r.message || 'Quiet Mode executed.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Macro Runner
  async function runMacro(script) {
    const out = document.getElementById('macro-out');
    const s = String(script || '').trim();
    if (!s) return;
    out.textContent = `Running: ${s}...`;
    try {
      const r = await api('/api/tv/macro', { method: 'POST', body: { script: s } });
      const lines = (r.steps || []).map((st) => `${st.ok ? 'OK  ' : 'FAIL'} ${st.step} -> ${st.detail}`);
      out.textContent = `${r.message || 'Done'}\n${lines.join('\n')}`;
      showToast(r.message || 'Macro finished.');
    } catch (err) {
      out.textContent = `Error: ${err.message}`;
    }
  }
  document.getElementById('macro-form').addEventListener('submit', (e) => {
    e.preventDefault();
    runMacro(document.getElementById('macro-input').value);
  });
  document.querySelectorAll('[data-macro-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const script = btn.getAttribute('data-macro-preset');
      document.getElementById('macro-input').value = script;
      runMacro(script);
    });
  });

  // Live Logcat & Top Processes
  document.getElementById('btn-logcat').addEventListener('click', async () => {
    const out = document.getElementById('diag-out');
    const filter = document.getElementById('logcat-filter').value.trim();
    out.textContent = 'Reading logcat...';
    try {
      const q = new URLSearchParams({ lines: '80' });
      if (filter) q.set('filter', filter);
      const r = await api(`/api/tv/adb/logcat?${q.toString()}`);
      out.textContent = r.ok ? (r.output || '(no matching lines)') : (r.message || 'Logcat unavailable.');
    } catch (err) {
      out.textContent = `Error: ${err.message}`;
    }
  });
  document.getElementById('btn-top').addEventListener('click', async () => {
    const out = document.getElementById('diag-out');
    out.textContent = 'Reading top processes...';
    try {
      const r = await api('/api/tv/adb/top');
      out.textContent = r.ok ? (r.output || '(empty)') : (r.message || 'Top unavailable.');
    } catch (err) {
      out.textContent = `Error: ${err.message}`;
    }
  });

  document.querySelectorAll('[data-scene]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-scene');
      try {
        const r = await api(`/api/automations/scenes/${id}/run`, { method: 'POST' });
        showToast(`Scene "${r.scene?.name || id}" executed.`);
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  document.getElementById('btn-play').addEventListener('click', () =>
    api('/api/tv/play', { method: 'POST' }).catch((e) => showToast(e.message))
  );
  document.getElementById('btn-pause').addEventListener('click', () =>
    api('/api/tv/pause', { method: 'POST' }).catch((e) => showToast(e.message))
  );
  document.getElementById('btn-stop').addEventListener('click', () =>
    api('/api/tv/stop', { method: 'POST' }).catch((e) => showToast(e.message))
  );
  document.getElementById('btn-next').addEventListener('click', () =>
    api('/api/queue/next', { method: 'POST' }).catch((e) => showToast(e.message))
  );
  document.getElementById('btn-prev').addEventListener('click', () =>
    api('/api/queue/prev', { method: 'POST' }).catch((e) => showToast(e.message))
  );
  document.getElementById('btn-mute').addEventListener('click', () =>
    api('/api/tv/mute', { method: 'POST', body: {} }).catch((e) => showToast(e.message))
  );
  document.getElementById('btn-vol-up').addEventListener('click', () => {
    api('/api/tv/volume-step', { method: 'POST', body: { direction: 'up' } })
      .then((r) => { if (!r.ok) showToast(r.message || 'Volume failed.'); })
      .catch((e) => showToast(e.message));
  });
  document.getElementById('btn-vol-down').addEventListener('click', () => {
    api('/api/tv/volume-step', { method: 'POST', body: { direction: 'down' } })
      .then((r) => { if (!r.ok) showToast(r.message || 'Volume failed.'); })
      .catch((e) => showToast(e.message));
  });
  document.getElementById('vol-slider').addEventListener('change', (e) => {
    api('/api/tv/volume', { method: 'POST', body: { level: Number(e.target.value) } }).catch((err) =>
      showToast(err.message)
    );
  });
  document.getElementById('seek-slider').addEventListener('change', (e) => {
    api('/api/tv/seek', { method: 'POST', body: { seconds: Number(e.target.value) } }).catch((err) =>
      showToast(err.message)
    );
  });
  document.getElementById('btn-queue-clear').addEventListener('click', () =>
    api('/api/queue/clear', { method: 'POST' }).catch((e) => showToast(e.message))
  );
  // 1-button Lag Switch controls (Macy TV 192.168.1.244 / 4c:6b:b8:e6:2c:75 only)
  const PRESET_DESC = {
    mild: 'Mild (5 Mbps, +50ms latency)',
    heavy: 'Heavy (1 Mbps, +200ms latency)',
    clog: 'Clog (256 kbps, +500ms latency, 5% loss simulation on MACY streams)',
  };

  document.querySelectorAll('[data-lag-preset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextPreset = btn.getAttribute('data-lag-preset');
      selectedLagPreset = nextPreset;
      document.querySelectorAll('[data-lag-preset]').forEach((el) => {
        el.classList.toggle('active', el.getAttribute('data-lag-preset') === selectedLagPreset);
      });
      if (currentTrafficState?.enabled) {
        try {
          const st = await api('/api/traffic/lag', {
            method: 'POST',
            body: { enabled: true, preset: selectedLagPreset },
          });
          renderTrafficState(st);
          showToast(`Lag Switch preset updated: ${PRESET_DESC[selectedLagPreset] || selectedLagPreset}`);
        } catch (err) {
          showToast(err.message);
        }
      }
    });
  });

  document.getElementById('btn-lag-toggle').addEventListener('click', async () => {
    const currentlyOn = Boolean(currentTrafficState?.enabled);
    if (!currentlyOn) {
      const targetIp = currentTrafficState?.target?.ip || '192.168.1.244';
      const targetMac = currentTrafficState?.target?.mac || '4c:6b:b8:e6:2c:75';
      const desc = PRESET_DESC[selectedLagPreset] || selectedLagPreset;
      const ok = confirm(
        `Enable Lag Switch for Macy TV ONLY (${targetIp} / ${targetMac})?\n\n` +
          `Preset: ${desc}\n` +
          `Scope: Shapes MACY-served streams only (+ optional Router QoS if configured). Auto-turns OFF after 10 minutes.`
      );
      if (!ok) return;
    }

    try {
      const st = await api('/api/traffic/lag', {
        method: 'POST',
        body: { enabled: !currentlyOn, preset: selectedLagPreset },
      });
      renderTrafficState(st);
      showToast(st.enabled ? `Lag Switch ON (${st.presetDetail?.label}) - 10m auto-off armed.` : 'Lag Switch OFF - normal stream speed restored.');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('weather-refresh').addEventListener('click', () => loadWeather(true));
  document.getElementById('net-refresh').addEventListener('click', () => loadNetwork(true));
}

async function boot() {
  initCollapsibles('macy_dash_');
  updateClock();
  setInterval(() => {
    updateClock();
    if (currentTrafficState?.enabled && currentTrafficState.expiresAt) {
      const timerEl = document.getElementById('lag-timer-label');
      if (timerEl) {
        const remSec = Math.max(0, Math.ceil((Date.parse(currentTrafficState.expiresAt) - Date.now()) / 1000));
        timerEl.textContent = `Auto-off in ${formatCountdown(remSec)}`;
      }
    }
  }, 1000);
  bindControls();

  const auth = await ensureUnlocked();
  applyAuthControls(auth);

  api('/api/health')
    .then((h) => {
      document.getElementById('version-tag').textContent = h.version;
    })
    .catch(() => {});

  subscribeEvents({
    tv_state: renderTvState,
    traffic_state: renderTrafficState,
    tv_notify: (payload) => {
      if (payload?.message) showToast(`[${payload.title || 'MACY'}] ${payload.message}`);
    },
    queue: renderQueue,
    navigate: (payload) => {
      if (payload?.path && payload.path !== window.location.pathname) {
        window.location.href = payload.path;
      }
    },
  });

  loadWeather();
  loadSystem();
  loadNetwork();
  setInterval(loadSystem, 5000);
  setInterval(loadNetwork, 30000);
  api('/api/tv/state').then(renderTvState).catch(() => {});
  api('/api/tv/adb/status').then(renderAdbState).catch(() => {});
  api('/api/queue').then(renderQueue).catch(() => {});
  api('/api/traffic/status').then(renderTrafficState).catch(() => {});

  initTvNav({
    enableIdleScreensaver: true,
    isPlaying: () => currentTvState?.transportState === 'PLAYING',
  });
}

boot();

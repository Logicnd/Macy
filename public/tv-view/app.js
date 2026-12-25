import { hydrateIcons, icon } from '/shared/icons.js';
import { api, showToast, subscribeEvents, withTokenUrl, initCollapsibles, escapeHtml } from '/shared/api.js';
import { ensureUnlocked } from '/shared/auth-gate.js';

hydrateIcons();
initCollapsibles('macy_tvv_');

const SIM_APPS = [
  { id: 'youtube', name: 'YouTube', pkg: 'com.google.android.youtube.tv', icon: 'youtube', color: '#e55355' },
  { id: 'prime', name: 'Prime Video', pkg: 'com.amazon.amazonvideo.livingroom', icon: 'prime', color: '#3eb5cf' },
  { id: 'spotify', name: 'Spotify', pkg: 'com.spotify.tv.android', icon: 'spotify', color: '#3fb950' },
  { id: 'twitch', name: 'Twitch', pkg: 'tv.twitch.android.app', icon: 'twitch', color: '#3b82c4' },
  { id: 'f1tv', name: 'F1 TV', pkg: 'com.formulaone.production', icon: 'f1tv', color: '#e03131' },
  { id: 'redbull', name: 'Red Bull TV', pkg: 'com.nousguide.android.rbtv', icon: 'redbull', color: '#e0ac3f' },
  { id: 'netflix', name: 'Netflix', pkg: 'com.netflix.ninja', icon: 'netflix', color: '#e03131' },
  { id: 'macy', name: 'MACY TV', pkg: 'macy.dashboard', icon: 'macy', color: '#569cd6' },
];

let sessionMode = 'test'; // 'test' | 'live'
let simSubMode = 'replica'; // 'replica' | 'clone'
let liveRate = 'stream15';
let liveTimer = null;
let liveStatusTimer = null;
let hudTimer = null;
let volTimer = null;
let notifyTimer = null;
let labProfile = null;
let hasSnapshot = false;

const sim = {
  power: 'on',
  volume: 30,
  muted: false,
  brightness: 80,
  focusIdx: 0,
  activeTab: 'home',
  activeApp: null,
  input: 'GOOGLE TV',
  detail: '',
};

function logLine(text) {
  const el = document.getElementById('test-log');
  const ts = new Date().toLocaleTimeString([], { hour12: false });
  el.textContent = `[${ts}] ${text}\n` + el.textContent;
}

function showHud(text) {
  const hud = document.getElementById('tv-hud');
  hud.textContent = text;
  hud.classList.remove('hidden');
  clearTimeout(hudTimer);
  hudTimer = setTimeout(() => hud.classList.add('hidden'), 1800);
}

function flashVolBar() {
  const bar = document.getElementById('atv11-volbar');
  document.getElementById('atv11-vol-num').textContent = sim.muted ? 'MUTE' : String(sim.volume);
  document.getElementById('atv11-vol-fill').style.height = `${sim.muted ? 0 : sim.volume}%`;
  bar.classList.remove('hidden');
  clearTimeout(volTimer);
  volTimer = setTimeout(() => bar.classList.add('hidden'), 1900);
}

function showTvNotifyBanner(title, message) {
  const banner = document.getElementById('tv-notify-banner');
  document.getElementById('tv-notify-title').textContent = title || 'MACY';
  document.getElementById('tv-notify-msg').textContent = message || '';
  banner.classList.remove('hidden');
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(() => banner.classList.add('hidden'), 4500);
}

function renderAppRail() {
  const grid = document.getElementById('sim-grid');
  grid.innerHTML = SIM_APPS.map(
    (app, idx) => `
    <button type="button" class="atv11-app ${idx === sim.focusIdx ? 'focused' : ''}" data-sim-idx="${idx}" style="border-left-color:${app.color}">
      <span style="color:${app.color}">${icon(app.icon, 24)}</span>
      <span>${escapeHtml(app.name)}</span>
    </button>`
  ).join('');
  grid.querySelectorAll('[data-sim-idx]').forEach((tile) => {
    tile.addEventListener('click', () => {
      const idx = Number(tile.getAttribute('data-sim-idx'));
      sim.focusIdx = idx;
      doApp(SIM_APPS[idx].id);
    });
  });
}

function renderCloneLayer() {
  const layer = document.getElementById('tv-clone-layer');
  const img = document.getElementById('tv-clone-img');
  const boxes = document.getElementById('tv-clone-boxes');
  if (sessionMode !== 'test' || simSubMode !== 'clone') {
    layer.classList.add('hidden');
    return;
  }
  layer.classList.remove('hidden');
  if (hasSnapshot) {
    img.src = withTokenUrl(`/api/tv/testlab/snapshot?t=${Date.now()}`);
  } else {
    img.src = '';
  }
  const nodes = labProfile?.uiNodes || [];
  boxes.innerHTML = nodes
    .map(
      (n) => `
      <div class="tv-clone-box" title="${escapeHtml(n.label)} (${n.px.x1},${n.px.y1})"
        style="left:${n.x * 100}%;top:${n.y * 100}%;width:${n.w * 100}%;height:${n.h * 100}%;"
        data-clone-label="${escapeHtml(n.label)}" data-clone-x="${n.x + n.w / 2}" data-clone-y="${n.y + n.h / 2}"></div>`
    )
    .join('');
  boxes.querySelectorAll('.tv-clone-box').forEach((box) => {
    box.addEventListener('click', () => {
      const label = box.getAttribute('data-clone-label');
      const cx = Number(box.getAttribute('data-clone-x'));
      const cy = Number(box.getAttribute('data-clone-y'));
      showHud(`CLONE NODE: ${label}`);
      logLine(`INSPECT [uiautomator] "${label}" at norm (${cx.toFixed(2)}, ${cy.toFixed(2)}) -> ${Math.round(cx * 1920)}x${Math.round(cy * 1080)}`);
    });
  });
}

function renderProfileMeta() {
  const hw = labProfile?.hardware || {
    manufacturer: 'TCL',
    model: 'Smart TV Pro',
    device: 'BeyondTV4',
    androidVersion: '11',
    buildId: 'RP1A.200622.001 release-keys',
    width: 1920,
    height: 1080,
    density: 320,
  };
  document.getElementById('tv-chin-spec').textContent =
    `${hw.manufacturer} ${hw.model} · ${hw.device} · ANDROID ${hw.androidVersion} · ${hw.width}x${hw.height} @ ${hw.density}dpi`;
  document.getElementById('sim-hw-model').textContent = `${hw.manufacturer} ${hw.model}`;
  document.getElementById('sim-hw-build').textContent = `${hw.device} · ${hw.buildId}`;
  document.getElementById('clone-meta').textContent = labProfile?.capturedAt
    ? `Cloned ${new Date(labProfile.capturedAt).toLocaleTimeString()} · ${(labProfile.uiNodes || []).length} UI nodes`
    : 'Recon baseline loaded';
}

function renderSim() {
  if (sessionMode !== 'test') return;
  const led = document.getElementById('tv-led');
  const osEl = document.getElementById('tv-sim-os');
  const appView = document.getElementById('tv-sim-appview');
  const overlay = document.getElementById('tv-sim-overlay');
  const dimmer = document.getElementById('tv-dimmer');

  led.className = `tv-led ${sim.power === 'off' ? 'off' : sim.power === 'ambient' ? 'ambient' : ''}`;
  dimmer.style.opacity = String(sim.power === 'off' ? 0 : ((100 - sim.brightness) / 100) * 0.72);

  document.getElementById('sim-source').textContent = sim.input;
  document.getElementById('sim-metrics').textContent = `${sim.muted ? 'MUTE' : `VOL ${sim.volume}%`} | BRI ${sim.brightness}%`;
  document.getElementById('v-bright').value = String(sim.brightness);
  document.getElementById('v-bright-label').textContent = `${sim.brightness}%`;

  document.querySelectorAll('[data-sim-tab]').forEach((t) => {
    t.classList.toggle('active', t.getAttribute('data-sim-tab') === sim.activeTab);
  });

  if (simSubMode === 'clone') {
    osEl.classList.add('hidden');
    appView.classList.add('hidden');
    overlay.classList.toggle('hidden', sim.power === 'on');
    renderCloneLayer();
    return;
  }

  document.getElementById('tv-clone-layer').classList.add('hidden');
  renderAppRail();

  if (sim.power === 'off') {
    overlay.classList.remove('hidden');
    document.getElementById('sim-overlay-title').textContent = 'STANDBY (OFF)';
    document.getElementById('sim-overlay-sub').textContent = 'KEYCODE_SLEEP — Press On to wake';
    osEl.classList.add('hidden');
    appView.classList.add('hidden');
    return;
  }

  if (sim.power === 'ambient') {
    overlay.classList.remove('hidden');
    document.getElementById('sim-overlay-title').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    document.getElementById('sim-overlay-sub').textContent = 'AMBIENT SOFT SLEEP (Wi-Fi stays alive)';
    osEl.classList.add('hidden');
    appView.classList.add('hidden');
    return;
  }

  overlay.classList.add('hidden');
  if (sim.activeApp) {
    osEl.classList.add('hidden');
    appView.classList.remove('hidden');
    document.getElementById('sim-app-icon').innerHTML = `<span style="color:${sim.activeApp.color}">${icon(sim.activeApp.icon, 56)}</span>`;
    document.getElementById('sim-app-title').textContent = sim.activeApp.name;
    document.getElementById('sim-app-detail').textContent = sim.detail || sim.activeApp.pkg;
  } else {
    appView.classList.add('hidden');
    osEl.classList.remove('hidden');
    document.getElementById('sim-spot-title').textContent = `Tab: ${sim.activeTab.toUpperCase()} · Focus: ${SIM_APPS[sim.focusIdx].name}`;
    document.getElementById('sim-spot-sub').textContent = SIM_APPS[sim.focusIdx].pkg;
  }
}

function updateClock() {
  document.getElementById('sim-clock').textContent = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function stopLiveTimer() {
  if (liveTimer) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
  if (liveStatusTimer) {
    clearInterval(liveStatusTimer);
    liveStatusTimer = null;
  }
  const img = document.getElementById('tv-live-img');
  if (img && img.src && img.src.includes('live.mjpeg')) {
    img.src = '';
  }
}

function getStreamFps(rate) {
  if (rate === 'stream30') return 30;
  if (rate === 'stream15') return 15;
  if (rate === 'stream5') return 5;
  return null;
}

async function pollLiveStatus() {
  if (sessionMode !== 'live' || !getStreamFps(liveRate)) return;
  try {
    const st = await api('/api/tv/live/status');
    const coordHud = document.getElementById('tv-coord-hud');
    const fpsStr = typeof st.actualFps === 'number' ? st.actualFps.toFixed(1) : '0.0';
    if (st.mode === 'scrcpy-h264') {
      coordHud.textContent = `H.264 ${fpsStr}fps | 1920x1080`;
    } else if (st.mode === 'screencap-fallback') {
      coordHud.textContent = `FALLBACK ${fpsStr}fps | 1920x1080`;
    } else {
      coordHud.textContent = `CONNECTING... | 1920x1080`;
    }
  } catch {
    // ignore transient status poll error
  }
}

function grabLiveFrame() {
  if (sessionMode !== 'live') return;
  const img = document.getElementById('tv-live-img');
  img.onerror = () => showHud('Live frame unavailable (check ADB)');
  img.src = withTokenUrl(`/api/tv/screenshot?t=${Date.now()}`);
}

function startLiveTimer() {
  stopLiveTimer();
  if (sessionMode !== 'live') return;
  const img = document.getElementById('tv-live-img');
  const coordHud = document.getElementById('tv-coord-hud');
  const streamFps = getStreamFps(liveRate);
  if (streamFps) {
    img.onerror = () => showHud('Live stream error (check ADB)');
    img.src = withTokenUrl(`/api/tv/live.mjpeg?fps=${streamFps}&width=960&t=${Date.now()}`);
    coordHud.textContent = `H.264 ${streamFps}fps | 1920x1080`;
    liveStatusTimer = setInterval(pollLiveStatus, 2000);
    setTimeout(pollLiveStatus, 900);
    return;
  }
  grabLiveFrame();
  const ms = Number(liveRate) || 0;
  coordHud.textContent = ms > 0 ? `LIVE SNAP ${ms / 1000}s | 1920x1080` : 'MANUAL SNAP | 1920x1080';
  if (ms > 0) liveTimer = setInterval(grabLiveFrame, ms);
}

function setSessionMode(mode) {
  sessionMode = mode;
  const isLive = mode === 'live';
  document.getElementById('btn-session-test').classList.toggle('active', !isLive);
  document.getElementById('btn-session-live').classList.toggle('active', isLive);
  document.getElementById('session-tag').textContent = isLive ? 'LIVE MACY TV' : 'TEST SANDBOX';
  document.getElementById('session-tag').className = `tag ${isLive ? 'tag-online' : 'tag-mock'}`;
  document.getElementById('tv-mode-label').textContent = isLive ? 'LIVE SESSION' : 'TEST SESSION';
  document.getElementById('live-toolbar').classList.toggle('hidden', !isLive);
  document.getElementById('test-toolbar').classList.toggle('hidden', isLive);
  document.getElementById('tv-coord-hud').classList.toggle('hidden', !isLive);
  document.getElementById('tv-live-img').classList.toggle('hidden', !isLive);

  if (isLive) {
    document.getElementById('tv-sim-os').classList.add('hidden');
    document.getElementById('tv-clone-layer').classList.add('hidden');
    document.getElementById('tv-sim-appview').classList.add('hidden');
    document.getElementById('tv-sim-overlay').classList.add('hidden');
    document.getElementById('tv-dimmer').style.opacity = '0';
    logLine('SWITCH -> Live Session (scrcpy H.264 -> MJPEG stream from 1920x1080 Macy TV).');
    startLiveTimer();
  } else {
    stopLiveTimer();
    renderSim();
    logLine(`SWITCH -> Test Session (${simSubMode === 'clone' ? 'Cloned Real TV' : 'Android TV 11 Replica'}).`);
  }
}

async function doVol(dir) {
  if (sessionMode === 'test') {
    sim.muted = false;
    sim.volume = dir === 'up' ? Math.min(100, sim.volume + 5) : Math.max(0, sim.volume - 5);
    renderSim();
    flashVolBar();
    logLine(`PASS [POST /api/tv/volume-step {direction:"${dir}"}] Volume -> ${sim.volume}%.`);
    return;
  }
  const r = await api('/api/tv/volume-step', { method: 'POST', body: { direction: dir } }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [volume-step ${dir}] ${r.message || ''}`);
}

async function doMute() {
  if (sessionMode === 'test') {
    sim.muted = !sim.muted;
    renderSim();
    flashVolBar();
    logLine(`PASS [POST /api/tv/mute] ${sim.muted ? 'Muted' : 'Unmuted'}.`);
    return;
  }
  const r = await api('/api/tv/mute', { method: 'POST', body: {} }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [mute] ${r.message || (r.muted ? 'Muted' : 'Unmuted')}`);
}

async function doPower(on) {
  if (sessionMode === 'test') {
    sim.power = on ? 'on' : 'off';
    renderSim();
    showHud(on ? 'POWER ON (WoL + WAKEUP)' : 'STANDBY (SLEEP)');
    logLine(on ? 'PASS [POST /api/tv/wake] 12 WoL packets + ADB wakeup.' : 'PASS [POST /api/tv/power-off] ADB KEYCODE_SLEEP.');
    return;
  }
  const r = await api(on ? '/api/tv/wake' : '/api/tv/power-off', { method: 'POST' }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [${on ? 'wake' : 'power-off'}] ${r.message || ''}`);
}

async function doBrightness(level) {
  const val = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
  if (sessionMode === 'test') {
    sim.brightness = val;
    sim.power = 'on';
    renderSim();
    showHud(`Brightness: ${val}%`);
    logLine(`PASS [POST /api/tv/brightness {level:${val}}] screen_brightness=${Math.round((val / 100) * 255)}.`);
    return;
  }
  const r = await api('/api/tv/brightness', { method: 'POST', body: { level: val } }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [brightness ${val}] ${r.message || ''}`);
}

async function doKey(key) {
  if (sessionMode === 'test') {
    if (sim.power !== 'on') sim.power = 'on';
    const tabs = ['home', 'discover', 'apps'];
    if (key === 'right') sim.focusIdx = (sim.focusIdx + 1) % SIM_APPS.length;
    else if (key === 'left') sim.focusIdx = (sim.focusIdx + SIM_APPS.length - 1) % SIM_APPS.length;
    else if (key === 'up') {
      const next = (tabs.indexOf(sim.activeTab) + 1) % tabs.length;
      sim.activeTab = tabs[next];
    } else if (key === 'down') {
      sim.focusIdx = (sim.focusIdx + 4) % SIM_APPS.length;
    } else if (key === 'ok') {
      sim.activeApp = SIM_APPS[sim.focusIdx];
      sim.detail = `Foreground: ${sim.activeApp.pkg}`;
    } else if (key === 'home' || key === 'back') {
      sim.activeApp = null;
      sim.detail = '';
    }
    renderSim();
    showHud(`KEY: ${key.toUpperCase()}`);
    logLine(`PASS [POST /api/tv/key {key:"${key}"}] D-Pad / system key via ADB.`);
    return;
  }
  const r = await api('/api/tv/key', { method: 'POST', body: { key } }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [key ${key}] ${r.message || ''}`);
  if (liveRate === 0) grabLiveFrame();
}

async function doApp(appId) {
  const found = SIM_APPS.find((a) => a.id === appId) || SIM_APPS[0];
  if (sessionMode === 'test') {
    sim.power = 'on';
    sim.activeApp = found;
    sim.focusIdx = SIM_APPS.findIndex((a) => a.id === found.id);
    sim.detail = `Foreground: ${found.pkg}`;
    renderSim();
    showHud(`OPEN: ${found.name}`);
    logLine(`PASS [POST /api/tv/app {app:"${appId}"}] Package: ${found.pkg}.`);
    return;
  }
  const body = appId === 'macy' ? { url: window.location.origin + '/' } : { app: appId };
  const r = await api('/api/tv/app', { method: 'POST', body }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [app ${appId}] ${r.message || ''}`);
}

async function doInput(input) {
  if (sessionMode === 'test') {
    sim.power = 'on';
    sim.activeApp = null;
    sim.input = input.toUpperCase();
    renderSim();
    showHud(`INPUT: ${input.toUpperCase()}`);
    logLine(`PASS [POST /api/tv/input {input:"${input}"}] KEYCODE_TV_INPUT_${input.toUpperCase().replace('HDMI', 'HDMI_')}.`);
    return;
  }
  const r = await api('/api/tv/input', { method: 'POST', body: { input } }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [input ${input}] ${r.message || ''}`);
}

async function doYtSearch(query) {
  const q = String(query || '').trim();
  if (!q) return;
  if (sessionMode === 'test') {
    sim.power = 'on';
    sim.activeApp = SIM_APPS[0];
    sim.detail = `YouTube Search: "${q}"`;
    renderSim();
    showHud(`YT: ${q}`);
    logLine(`PASS [POST /api/tv/youtube {query:"${q}"}] Deep-links YouTube search results.`);
    return;
  }
  const r = await api('/api/tv/youtube', { method: 'POST', body: { query: q } }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [youtube "${q}"] ${r.message || ''}`);
}

async function doType(text) {
  const t = String(text || '').trim();
  if (!t) return;
  if (sessionMode === 'test') {
    sim.power = 'on';
    if (!sim.activeApp) sim.activeApp = SIM_APPS[0];
    sim.detail = `Typed text: "${t}"`;
    renderSim();
    showHud(`TYPED: ${t}`);
    logLine(`PASS [POST /api/tv/type {text:"${t}"}] Sanitized adb shell input text.`);
    return;
  }
  const r = await api('/api/tv/type', { method: 'POST', body: { text: t, submit: true } }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [type] ${r.message || ''}`);
}

async function doKill() {
  if (sessionMode === 'test') {
    const killed = sim.activeApp ? sim.activeApp.pkg : 'none (home protected)';
    sim.activeApp = null;
    sim.detail = '';
    renderSim();
    showHud(`KILLED: ${killed}`);
    logLine(`PASS [POST /api/tv/kill-app] Force-stopped ${killed}.`);
    return;
  }
  const r = await api('/api/tv/kill-app', { method: 'POST', body: {} }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [kill-app] ${r.message || ''}`);
}

async function doSoftSleep() {
  if (sessionMode === 'test') {
    sim.muted = true;
    sim.power = 'ambient';
    renderSim();
    logLine('PASS [POST /api/tv/soft-sleep] Muted + Ambient Screensaver (Wi-Fi stays alive).');
    return;
  }
  const r = await api('/api/tv/soft-sleep', { method: 'POST' }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [soft-sleep] ${r.message || ''}`);
}

async function doQuietMacro() {
  if (sessionMode === 'test') {
    sim.volume = 0;
    sim.muted = true;
    sim.brightness = 15;
    sim.power = 'ambient';
    renderSim();
    flashVolBar();
    logLine('PASS [POST /api/tv/macro "vol:0; bright:15; softsleep"].');
    return;
  }
  const r = await api('/api/tv/macro', { method: 'POST', body: { script: 'vol:0; bright:15; softsleep' } }).catch((e) => ({ ok: false, message: e.message }));
  logLine(`${r.ok ? 'PASS' : 'FAIL'} [macro quiet] ${r.message || ''}`);
}

async function runFeature(feat) {
  if (feat === 'vol') return doVol('up');
  if (feat === 'bright') return doBrightness(sim.brightness === 40 ? 85 : 40);
  if (feat === 'dpad') return doKey('right');
  if (feat === 'app') return doApp('f1tv');
  if (feat === 'yt') return doYtSearch('lofi beats 24/7');
  if (feat === 'type') return doType('interstellar 4k');
  if (feat === 'quiet') return doQuietMacro();
  if (feat === 'kill') return doKill();
}

async function runAllTests() {
  if (sessionMode !== 'test') setSessionMode('test');
  simSubMode = 'replica';
  document.getElementById('btn-sim-replica').classList.add('active');
  document.getElementById('btn-sim-clone').classList.remove('active');
  const seq = [
    () => doPower(true),
    () => doVol('up'),
    () => doBrightness(55),
    () => doKey('right'),
    () => doApp('twitch'),
    () => doYtSearch('lofi beats 24/7'),
    () => doKill(),
    () => doQuietMacro(),
  ];
  logLine('--- START BEYONDTV4 FEATURE TOUR ---');
  for (const step of seq) {
    await step();
    await new Promise((r) => setTimeout(r, 550));
  }
  logLine('--- COMPLETE: 8/8 features verified safely ---');
  showToast('Feature test tour complete!');
}

function renderStatus(state) {
  if (!state?.transports) return;
  const adb = state.transports.adb;
  const cast = state.transports.castV2;
  const adbEl = document.getElementById('tvv-adb-tag');
  const castEl = document.getElementById('tvv-cast-tag');
  adbEl.textContent = `ADB: ${String(adb?.status || '--').toUpperCase()}`;
  adbEl.className = `tag ${adb?.connected ? 'tag-online' : adb?.status === 'unauthorized' ? 'tag-mock' : 'tag-alert'}`;
  castEl.textContent = `CAST: ${cast?.connected ? 'ON' : 'OFF'}`;
  castEl.className = `tag ${cast?.connected ? 'tag-online' : ''}`;
}

async function loadTestLabProfile() {
  try {
    const r = await api('/api/tv/testlab/profile');
    if (r.ok && r.profile) {
      labProfile = r.profile;
      hasSnapshot = Boolean(r.hasSnapshot);
      renderProfileMeta();
      renderSim();
    }
  } catch {
    renderProfileMeta();
  }
}

function bindEvents() {
  document.getElementById('btn-session-test').addEventListener('click', () => setSessionMode('test'));
  document.getElementById('btn-session-live').addEventListener('click', () => setSessionMode('live'));

  document.getElementById('btn-sim-replica').addEventListener('click', () => {
    simSubMode = 'replica';
    document.getElementById('btn-sim-replica').classList.add('active');
    document.getElementById('btn-sim-clone').classList.remove('active');
    renderSim();
  });
  document.getElementById('btn-sim-clone').addEventListener('click', () => {
    simSubMode = 'clone';
    document.getElementById('btn-sim-clone').classList.add('active');
    document.getElementById('btn-sim-replica').classList.remove('active');
    if (!hasSnapshot) {
      showToast('Click "Clone Real TV Now" to capture live frame.');
    }
    renderSim();
  });

  document.getElementById('btn-capture-lab').addEventListener('click', async () => {
    const btn = document.getElementById('btn-capture-lab');
    btn.disabled = true;
    logLine('CLONE -> Capturing live Macy TV snapshot, specs, apps & uiautomator bounds...');
    try {
      const r = await api('/api/tv/testlab/capture', { method: 'POST' });
      if (r.ok) {
        labProfile = r.profile;
        hasSnapshot = Boolean(r.hasSnapshot);
        simSubMode = hasSnapshot ? 'clone' : 'replica';
        document.getElementById('btn-sim-clone').classList.toggle('active', simSubMode === 'clone');
        document.getElementById('btn-sim-replica').classList.toggle('active', simSubMode === 'replica');
        renderProfileMeta();
        renderSim();
        logLine(`PASS [testlab/capture] ${r.message}`);
        showToast(r.message || 'Cloned real TV into Test Lab!');
      } else {
        logLine(`FAIL [testlab/capture] ${r.message || 'Capture failed.'}`);
        showToast(r.message || 'Capture failed.');
      }
    } catch (err) {
      logLine(`FAIL [testlab/capture] ${err.message}`);
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  document.querySelectorAll('[data-sim-tab]').forEach((t) => {
    t.addEventListener('click', () => {
      sim.activeTab = t.getAttribute('data-sim-tab');
      sim.activeApp = null;
      renderSim();
    });
  });

  document.getElementById('v-vol-down').addEventListener('click', () => doVol('down'));
  document.getElementById('v-vol-up').addEventListener('click', () => doVol('up'));
  document.getElementById('v-mute').addEventListener('click', doMute);
  document.getElementById('v-on').addEventListener('click', () => doPower(true));
  document.getElementById('v-off').addEventListener('click', () => doPower(false));
  document.getElementById('v-kill').addEventListener('click', doKill);
  document.getElementById('v-soft-sleep').addEventListener('click', doSoftSleep);
  document.getElementById('v-quiet').addEventListener('click', doQuietMacro);

  document.getElementById('v-bright').addEventListener('input', (e) => {
    document.getElementById('v-bright-label').textContent = `${e.target.value}%`;
  });
  document.getElementById('v-bright').addEventListener('change', (e) => doBrightness(e.target.value));

  document.querySelectorAll('[data-v-key]').forEach((btn) =>
    btn.addEventListener('click', () => doKey(btn.getAttribute('data-v-key')))
  );
  document.querySelectorAll('[data-v-app]').forEach((btn) =>
    btn.addEventListener('click', () => doApp(btn.getAttribute('data-v-app')))
  );
  document.querySelectorAll('[data-v-input]').forEach((btn) =>
    btn.addEventListener('click', () => doInput(btn.getAttribute('data-v-input')))
  );

  document.getElementById('v-yt-form').addEventListener('submit', (e) => {
    e.preventDefault();
    doYtSearch(document.getElementById('v-yt-input').value);
  });
  document.getElementById('v-type-btn').addEventListener('click', () => {
    doType(document.getElementById('v-yt-input').value);
  });

  document.getElementById('v-notify-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('v-notify-title').value.trim() || 'MACY';
    const msgInput = document.getElementById('v-notify-msg');
    const message = msgInput.value.trim();
    if (!message) return;
    if (sessionMode === 'test') {
      showTvNotifyBanner(title, message);
      logLine(`PASS [POST /api/tv/notify] Previewed "${title}: ${message}".`);
      msgInput.value = '';
      return;
    }
    const r = await api('/api/tv/notify', { method: 'POST', body: { title, message } }).catch((err) => ({ ok: false, message: err.message }));
    logLine(`${r.ok ? 'PASS' : 'FAIL'} [notify] ${r.detail || r.message || ''}`);
    if (r.ok) {
      showTvNotifyBanner(title, message);
      msgInput.value = '';
    }
  });

  document.querySelectorAll('[data-live-rate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.getAttribute('data-live-rate');
      liveRate = raw.startsWith('stream') ? raw : Number(raw);
      document.querySelectorAll('[data-live-rate]').forEach((b) => b.classList.remove('btn-primary'));
      btn.classList.add('btn-primary');
      startLiveTimer();
    });
  });
  document.getElementById('btn-live-snap').addEventListener('click', grabLiveFrame);

  const liveImg = document.getElementById('tv-live-img');
  const coordHud = document.getElementById('tv-coord-hud');
  let dragStart = null;
  function toNorm(ev) {
    const rect = liveImg.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (ev.clientY - rect.top) / Math.max(1, rect.height)));
    return { nx, ny, px: Math.round(nx * 1920), py: Math.round(ny * 1080), clientX: ev.clientX, clientY: ev.clientY };
  }
  liveImg.addEventListener('pointermove', (e) => {
    if (sessionMode !== 'live') return;
    const p = toNorm(e);
    coordHud.textContent = `X:${p.px} Y:${p.py} | 1920x1080`;
  });
  liveImg.addEventListener('pointerdown', (e) => {
    if (sessionMode !== 'live') return;
    dragStart = toNorm(e);
  });
  liveImg.addEventListener('pointerup', async (e) => {
    if (sessionMode !== 'live' || !dragStart) return;
    const end = toNorm(e);
    const start = dragStart;
    dragStart = null;
    const marker = document.getElementById('tv-tap-marker');
    marker.style.left = `${end.nx * 100}%`;
    marker.style.top = `${end.ny * 100}%`;
    marker.classList.remove('hidden');
    setTimeout(() => marker.classList.add('hidden'), 600);
    const dist = Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY);
    if (dist >= 16) {
      const r = await api('/api/tv/swipe', {
        method: 'POST',
        body: { x1: start.nx, y1: start.ny, x2: end.nx, y2: end.ny, durationMs: 260 },
      }).catch((err) => ({ ok: false, message: err.message }));
      logLine(`${r.ok ? 'PASS' : 'FAIL'} [swipe] ${r.message || ''}`);
      coordHud.textContent = `SWIPE (${start.px},${start.py})->(${end.px},${end.py})`;
    } else {
      const r = await api('/api/tv/tap', { method: 'POST', body: { x: end.nx, y: end.ny } }).catch((err) => ({ ok: false, message: err.message }));
      logLine(`${r.ok ? 'PASS' : 'FAIL'} [tap] ${r.message || ''}`);
      coordHud.textContent = `TAP (${end.px},${end.py})`;
    }
    if (liveRate === 0) setTimeout(grabLiveFrame, 400);
  });

  document.getElementById('btn-run-all-tests').addEventListener('click', runAllTests);
  document.querySelectorAll('[data-test-feat]').forEach((btn) =>
    btn.addEventListener('click', () => runFeature(btn.getAttribute('data-test-feat')))
  );
  document.getElementById('btn-clear-log').addEventListener('click', () => {
    document.getElementById('test-log').textContent = '[CLEARED] Ready.\n';
  });

  window.addEventListener('beforeunload', stopLiveTimer);
}

async function boot() {
  updateClock();
  setInterval(updateClock, 1000);
  bindEvents();
  renderSim();

  await ensureUnlocked();
  await loadTestLabProfile();
  subscribeEvents({
    tv_state: renderStatus,
    tv_notify: (payload) => {
      if (payload?.message) showTvNotifyBanner(payload.title || 'MACY', payload.message);
    },
  });
  api('/api/tv/state').then(renderStatus).catch(() => {});
}

boot();

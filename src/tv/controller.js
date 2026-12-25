import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { sendWakeOnLan } from './wol.js';
import { discoverDevices } from './ssdp.js';
import {
  AV_TRANSPORT_SERVICE,
  RENDERING_CONTROL_SERVICE,
  buildDidlLite,
  buildSetAVTransportURI,
  buildPlayPayload,
  buildPausePayload,
  buildStopPayload,
  buildSeekPayload,
  buildGetTransportInfoPayload,
  buildGetPositionInfoPayload,
  buildGetVolumePayload,
  buildSetVolumePayload,
  buildGetMutePayload,
  buildSetMutePayload,
  parseSoapTag,
  parseTimeHMS,
  sendSoapAction,
} from './dlna.js';
import { MockTvRenderer } from './mock-tv.js';
import { AdbClient, normalizeInputKey, parseMacroSteps } from './adb.js';
import { CastV2Client } from './cast-v2.js';
import { AtvRemoteClient, APP_LINKS } from './atv-remote.js';

export class TvController extends EventEmitter {
  constructor(config, store = null) {
    super();
    this.config = config;
    this.store = store;
    this.adb = config.mockTv ? null : new AdbClient({ ip: config.tvIp, port: 5555 });
    this.castV2 = config.mockTv ? null : new CastV2Client({ ip: config.tvIp, port: 8009 });
    this.atvRemote = config.mockTv
      ? null
      : new AtvRemoteClient({ ip: config.tvIp, store, name: 'MACY' });

    if (this.castV2) {
      this.castV2.on('status', (st) => {
        if (st.connected) {
          this.realState.volume = st.volume;
          this.realState.muted = st.muted;
          if (st.title) {
            this.realState.currentMedia = {
              id: null,
              title: st.title,
              url: '',
              mediaType: 'video',
              mimeType: 'video/mp4',
              subtitleUrl: null,
            };
          }
          if (st.playerState === 'PLAYING') this.realState.transportState = 'PLAYING';
          else if (st.playerState === 'PAUSED') this.realState.transportState = 'PAUSED_PLAYBACK';
          else if (st.playerState === 'IDLE') this.realState.transportState = 'STOPPED';
          if (st.currentTime > 0) this.realState.positionSec = st.currentTime;
          if (st.duration > 0) this.realState.durationSec = st.duration;
        }
        this._emitState();
      });
    }

    if (this.atvRemote) {
      this.atvRemote.on('status', () => this._emitState());
    }

    this.mockTv = config.mockTv
      ? new MockTvRenderer({
          name: `${config.tvName} (Mock)`,
          ip: config.tvIp,
          mac: config.tvMac,
          onChange: () => this.emit('state', this.getState()),
          onEnded: (media) => this.emit('ended', media),
        })
      : null;

    this.discoveredDevices = [];
    this.activeDevice = null;
    this.lastError = null;
    this.lastDiscoveryAt = null;
    this._keepalive = null;

    this.realState = {
      name: config.tvName,
      ip: config.tvIp,
      mac: config.tvMac,
      online: false,
      mock: false,
      power: 'unknown',
      volume: 0,
      muted: false,
      transportState: 'STOPPED',
      currentMedia: null,
      positionSec: 0,
      durationSec: 0,
    };

    this.capabilities = {
      powerOn: {
        supported: true,
        method: config.mockTv ? 'mock-wol' : 'wol+adb+atv-remote',
      },
      powerOff: {
        supported: true,
        method: config.mockTv ? 'mock' : 'adb->atv-remote',
      },
      inputSwitch: {
        supported: true,
        method: config.mockTv ? 'mock' : 'adb->atv-remote',
      },
      volume: {
        supported: true,
        method: config.mockTv ? 'mock' : 'cast-v2->dlna->adb->atv-remote',
      },
      mute: {
        supported: true,
        method: config.mockTv ? 'mock' : 'cast-v2->dlna->adb->atv-remote',
      },
      cast: {
        supported: true,
        method: config.mockTv ? 'mock' : 'cast-v2->adb->atv-remote->dlna',
      },
      transport: {
        supported: true,
        method: config.mockTv ? 'mock' : 'cast-v2->adb->atv-remote->dlna',
      },
    };

    if (!config.mockTv) {
      this._startKeepalive();
    }
  }

  _startKeepalive() {
    this._keepalive = setInterval(() => {
      if (this.adb && this.adb.lastStatus !== 'device' && this.adb.lastStatus !== 'unauthorized') {
        this.adb.connect().catch(() => {});
      }
      if (this.castV2 && !this.castV2.connected) {
        this.castV2.connect({ timeoutMs: 2500 }).catch(() => {});
      }
      if (this.atvRemote && this.atvRemote.cert && !this.atvRemote.connected && !this.atvRemote.pairing) {
        this.atvRemote.connect().catch(() => {});
      }
    }, 30000);
    if (typeof this._keepalive.unref === 'function') this._keepalive.unref();
  }

  getState() {
    const base = this.mockTv ? this.mockTv.getState() : { ...this.realState };
    const adbInfo = this.adb
      ? {
          target: this.adb.target,
          status: this.adb.lastStatus,
          connected: this.adb.lastStatus === 'device',
          foregroundApp: this.adb.foregroundApp,
          displayPower: this.adb.displayPower,
        }
      : {
          target: `${this.config.tvIp}:5555`,
          status: 'mock',
          connected: true,
          foregroundApp: 'com.macy.mock/Dashboard',
          displayPower: 'ON',
        };

    const atvInfo = this.atvRemote
      ? this.atvRemote.getStatus()
      : { target: `${this.config.tvIp}:6466`, status: 'mock', connected: true, hasCert: true };

    const castInfo = this.castV2
      ? this.castV2.getStatus()
      : { target: `${this.config.tvIp}:8009`, status: 'mock', connected: true };

    const dlnaConnected = Boolean(this.activeDevice && this.realState.online);
    const anyOnline = Boolean(
      base.mock || adbInfo.connected || atvInfo.connected || castInfo.connected || dlnaConnected
    );

    return {
      ...base,
      online: anyOnline,
      activeDevice: this.activeDevice,
      discoveredCount: this.mockTv ? 1 : this.discoveredDevices.length,
      lastDiscoveryAt: this.lastDiscoveryAt,
      lastError: this.lastError,
      capabilities: this.capabilities,
      adb: adbInfo,
      transports: {
        adb: adbInfo,
        atvRemote: atvInfo,
        castV2: castInfo,
        dlna: { connected: dlnaConnected, activeDevice: this.activeDevice?.friendlyName || null },
      },
      networkUrls: {
        dashboard: `http://${this.config.publicHost}:${this.config.port}/`,
        remote: `http://${this.config.publicHost}:${this.config.port}/remote/`,
      },
    };
  }

  _emitState() {
    this.emit('state', this.getState());
  }

  // --- ADB ---
  async connectAdb() {
    if (!this.adb) return { ok: true, status: 'mock', message: 'Mock TV ADB connected.' };
    const res = await this.adb.connect();
    this._emitState();
    return res;
  }

  async pairAdb(port, code) {
    if (!this.adb) return { ok: true, status: 'mock', paired: true, message: 'Mock TV ADB paired.' };
    const res = await this.adb.pair(port, code);
    this._emitState();
    return res;
  }

  async getAdbStatus() {
    if (!this.adb) {
      return {
        target: `${this.config.tvIp}:5555`,
        status: 'mock',
        connected: true,
        foregroundApp: 'com.macy.mock/Dashboard',
        displayPower: 'ON',
      };
    }
    const st = await this.adb.getStatus({ includeDetails: true });
    this._emitState();
    return st;
  }

  // --- Android TV Remote v2 (6466 / 6467) ---
  async startAtvPairing() {
    if (!this.atvRemote) return { ok: true, pairing: false, message: 'Mock TV Remote v2 ready.' };
    const res = await this.atvRemote.startPairing();
    this._emitState();
    return res;
  }

  async submitAtvPairCode(code) {
    if (!this.atvRemote) return { ok: true, connected: true, message: 'Mock TV Remote v2 paired.' };
    const res = await this.atvRemote.sendPairCode(code);
    this._emitState();
    return res;
  }

  async connectAtvIfPaired() {
    if (!this.atvRemote || !this.atvRemote.cert) return { ok: false, status: 'unpaired' };
    const res = await this.atvRemote.connect();
    this._emitState();
    return res;
  }

  // --- Google Cast v2 (8009) ---
  async connectCast() {
    if (!this.castV2) return { ok: true, status: 'mock', connected: true, message: 'Mock Cast connected.' };
    const res = await this.castV2.connect();
    this._emitState();
    return res;
  }

  // --- Unified Failover Actions ---
  async sendKey(key) {
    if (this.mockTv) return { ok: true, method: 'mock', key, message: `Mock key "${key}" sent.` };
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = await this.adb.sendKey(key);
      if (r.ok) return r;
    }
    if (this.atvRemote && this.atvRemote.connected) {
      const r = this.atvRemote.sendKey(key);
      if (r.ok) return r;
    }
    return {
      ok: false,
      supported: false,
      fallback: true,
      message: 'No control link connected (pair Android TV Remote v2 or approve ADB first).',
    };
  }

  async typeText(text, submit = false) {
    if (this.mockTv) return { ok: true, method: 'mock', text, submit, message: `Mock typed "${text}".` };
    if (this.adb && this.adb.lastStatus === 'device') {
      return this.adb.typeText(text, { submit });
    }
    return {
      ok: false,
      supported: false,
      fallback: true,
      message: 'Text typing requires ADB connected on 192.168.1.244:5555.',
    };
  }

  async launchApp(app) {
    if (this.mockTv) return { ok: true, method: 'mock', app, message: `Mock launched "${app}".` };
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = await this.adb.launchApp(app);
      if (r.ok) {
        await this.getAdbStatus();
        return r;
      }
    }
    if (this.atvRemote && this.atvRemote.connected) {
      const link = APP_LINKS.get(String(app || '').toLowerCase());
      if (link) {
        const r = this.atvRemote.launchAppUrl(link);
        if (r.ok) return r;
      }
    }
    return {
      ok: false,
      supported: false,
      fallback: true,
      message: 'Connect ADB or pair Android TV Remote v2 to launch apps.',
    };
  }

  async openUrlOnTv(url) {
    if (this.mockTv) return { ok: true, method: 'mock', url, message: `Mock opened ${url}.` };
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = await this.adb.openUrl(url);
      if (r.ok) return r;
    }
    if (this.atvRemote && this.atvRemote.connected) {
      const r = this.atvRemote.launchAppUrl(url);
      if (r.ok) return r;
    }
    return {
      ok: false,
      supported: false,
      fallback: true,
      message: 'Connect ADB or pair Android TV Remote v2 to open URLs on Macy TV.',
    };
  }

  async screenshot() {
    if (!this.adb) return { ok: false, message: 'Screenshot unavailable in Mock TV mode.' };
    return this.adb.screenshot();
  }

  async tapScreen(nx, ny) {
    if (this.mockTv) {
      const x = Math.round(Math.max(0, Math.min(1, Number(nx) || 0)) * 1920);
      const y = Math.round(Math.max(0, Math.min(1, Number(ny) || 0)) * 1080);
      return { ok: true, method: 'mock', x, y, message: `Mock tap at (${x}, ${y}).` };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    return this.adb.tapNormalized(nx, ny);
  }

  async swipeScreen(nx1, ny1, nx2, ny2, durationMs = 260) {
    if (this.mockTv) {
      return { ok: true, method: 'mock', message: 'Mock swipe sent.' };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    return this.adb.swipeNormalized(nx1, ny1, nx2, ny2, durationMs);
  }

  async screenshotJpeg(opts = {}) {
    if (!this.adb) return { ok: false, message: 'Live stream unavailable in Mock TV mode.' };
    return this.adb.screenshotJpeg(opts);
  }

  async notify({ title = 'MACY', message, level = 'info' } = {}) {
    const cleanTitle = String(title || 'MACY').trim().slice(0, 60) || 'MACY';
    const cleanMsg = String(message || '').trim().slice(0, 280);
    if (!cleanMsg) return { ok: false, message: 'Notification message cannot be empty.' };

    const eventPayload = {
      title: cleanTitle,
      message: cleanMsg,
      level,
      at: new Date().toISOString(),
    };
    this.emit('notify', eventPayload);

    if (this.mockTv) {
      return { ok: true, method: 'mock', ...eventPayload, detail: `Mock TV popup "${cleanTitle}: ${cleanMsg}".` };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    const res = await this.adb.sendNotification({ title: cleanTitle, message: cleanMsg });
    return { ...res, level, at: eventPayload.at };
  }

  _defaultTestLabProfile() {
    return {
      capturedAt: null,
      hardware: {
        manufacturer: 'TCL',
        model: 'Smart TV Pro',
        device: 'BeyondTV4',
        androidVersion: '11',
        buildId: 'RP1A.200622.001 release-keys',
        width: 1920,
        height: 1080,
        density: 320,
        foregroundApp: 'com.google.android.tvlauncher/com.google.android.tvlauncher.MainActivity',
      },
      apps: [
        'com.google.android.youtube.tv',
        'com.amazon.amazonvideo.livingroom',
        'com.spotify.tv.android',
        'tv.twitch.android.app',
        'com.formulaone.production',
        'com.nousguide.android.rbtv',
        'org.jellyfin.androidtv',
      ],
      uiNodes: [],
    };
  }

  getTestLabSnapshotPath() {
    const target = path.join(this.config.dataDir, 'testlab-snapshot.jpg');
    return fs.existsSync(target) ? target : null;
  }

  getTestLabProfile() {
    const saved = this.store ? this.store.readJson('testlab-profile', null) : null;
    const profile = saved || this._defaultTestLabProfile();
    return {
      ok: true,
      profile,
      hasSnapshot: Boolean(this.getTestLabSnapshotPath()),
    };
  }

  async captureTestLab() {
    if (this.mockTv) {
      const profile = { ...this._defaultTestLabProfile(), capturedAt: new Date().toISOString() };
      if (this.store) this.store.writeJson('testlab-profile', profile);
      return { ok: true, method: 'mock', profile, hasSnapshot: false, message: 'Mock Test Lab profile updated.' };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    const captured = await this.adb.captureTestLabProfile();
    if (!captured.ok) return captured;

    const profile = {
      capturedAt: captured.capturedAt,
      hardware: captured.hardware,
      apps: captured.apps,
      uiNodes: captured.uiNodes,
    };

    if (this.store) {
      this.store.ensureDir(this.config.dataDir);
      this.store.writeJson('testlab-profile', profile);
    }

    let hasSnapshot = Boolean(this.getTestLabSnapshotPath());
    if (captured.imageBuffer && captured.imageBuffer.length > 0) {
      fs.mkdirSync(this.config.dataDir, { recursive: true });
      fs.writeFileSync(path.join(this.config.dataDir, 'testlab-snapshot.jpg'), captured.imageBuffer);
      hasSnapshot = true;
    }

    return {
      ok: true,
      method: 'adb',
      profile,
      hasSnapshot,
      message: `Cloned ${profile.hardware.model} (${profile.hardware.device}, Android ${profile.hardware.androidVersion}, ${profile.uiNodes.length} UI bounds).`,
    };
  }

  async setBrightness(level) {
    if (this.mockTv) {
      const clamped = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
      return { ok: true, method: 'mock', brightness: clamped, message: `Mock brightness set to ${clamped}%.` };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    return this.adb.setBrightness(level);
  }

  async setStayAwake(enabled) {
    if (this.mockTv) {
      return { ok: true, method: 'mock', stayAwake: Boolean(enabled), message: `Mock Stay Awake ${enabled ? 'enabled' : 'disabled'}.` };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    return this.adb.setStayAwake(enabled);
  }

  async searchYoutube(query) {
    if (this.mockTv) {
      return { ok: true, method: 'mock', query, message: `Mock YouTube search for "${query}".` };
    }
    if (this.adb && this.adb.lastStatus === 'device') {
      return this.adb.searchYoutube(query);
    }
    if (this.atvRemote && this.atvRemote.connected) {
      const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(String(query || '').trim())}`;
      return this.atvRemote.launchAppUrl(url);
    }
    return { ok: false, fallback: true, supported: false, message: 'Connect ADB or Remote v2 to search YouTube on TV.' };
  }

  async forceStopApp(pkg) {
    if (this.mockTv) return { ok: true, method: 'mock', packageName: pkg || 'com.macy.mock', message: 'Mock app force-stopped.' };
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    return this.adb.forceStopApp(pkg);
  }

  async softSleep() {
    if (this.mockTv) return { ok: true, method: 'mock', mode: 'ambient', message: 'Mock soft sleep activated.' };
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    const r = await this.adb.softSleep();
    if (r.ok) this.realState.muted = true;
    this._emitState();
    return r;
  }

  async rebootTv() {
    if (this.mockTv) return { ok: true, method: 'mock', message: 'Mock TV reboot simulated.' };
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    const r = await this.adb.reboot();
    this._emitState();
    return r;
  }

  async getTvInfo() {
    if (this.mockTv) {
      return {
        ok: true,
        method: 'mock',
        model: 'TCL Smart TV Pro (Mock)',
        androidVersion: '12',
        uptime: 'up 1 hour',
        memory: { totalMb: 2048, usedMb: 1120, freeMb: 928, percent: 55 },
        loadAvg: '0.42 0.38 0.31',
        volume: this.mockTv.volume,
        brightness: 75,
        foregroundApp: 'com.macy.mock/Dashboard',
        displayPower: 'ON',
      };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    return this.adb.getTvInfo();
  }

  async listPackages(opts = {}) {
    if (this.mockTv) {
      const pkgs = ['com.google.android.youtube.tv', 'com.netflix.ninja', 'com.spotify.tv.android'];
      return { ok: true, method: 'mock', thirdPartyOnly: true, count: pkgs.length, packages: pkgs };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    return this.adb.listPackages(opts);
  }

  async runAdbShell(command) {
    if (this.mockTv) {
      return { ok: true, method: 'mock', command, stdout: `[mock shell] ${command}\n`, stderr: '', durationMs: 2 };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    return this.adb.runShell(command);
  }

  async getLogcat(opts = {}) {
    if (this.mockTv) {
      const sample = '12-25 20:10:00.123  1000  1000 I MACY    : Mock logcat line ready\n12-25 20:10:01.004  1000  1000 D TvInput : HDMI1 idle';
      return { ok: true, method: 'mock', count: 2, output: sample };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    return this.adb.getLogcat(opts);
  }

  async getTopProcesses(opts = {}) {
    if (this.mockTv) {
      return { ok: true, method: 'mock', output: 'PID  CPU% MEM% NAME\n1021 12.1 18.4 com.google.android.tvlauncher\n1480  4.2  9.1 system_server' };
    }
    if (!this.adb) return { ok: false, message: 'ADB unavailable.' };
    return this.adb.getTopProcesses(opts);
  }

  async runMacro(scriptOrSteps) {
    const steps = Array.isArray(scriptOrSteps) ? scriptOrSteps : parseMacroSteps(scriptOrSteps);
    if (steps.length === 0) {
      return { ok: false, steps: [], message: 'No valid macro steps found. Use e.g. vol:10; bright:15; softsleep' };
    }
    const results = [];
    for (const step of steps) {
      try {
        if (step.type === 'wait') {
          await new Promise((r) => setTimeout(r, step.value));
          results.push({ step: step.raw, ok: true, detail: `Waited ${step.value}ms` });
        } else if (step.type === 'key') {
          const r = await this.sendKey(step.value);
          results.push({ step: step.raw, ok: Boolean(r.ok), detail: r.message || step.value });
        } else if (step.type === 'app') {
          const r = await this.launchApp(step.value);
          results.push({ step: step.raw, ok: Boolean(r.ok), detail: r.message || step.value });
        } else if (step.type === 'url') {
          const r = await this.openUrlOnTv(step.value);
          results.push({ step: step.raw, ok: Boolean(r.ok), detail: r.message || step.value });
        } else if (step.type === 'type') {
          const r = await this.typeText(step.value, false);
          results.push({ step: step.raw, ok: Boolean(r.ok), detail: r.message || step.value });
        } else if (step.type === 'bright') {
          const r = await this.setBrightness(step.value);
          results.push({ step: step.raw, ok: Boolean(r.ok), detail: r.message || `Brightness ${step.value}%` });
        } else if (step.type === 'vol') {
          const r = await this.setVolume(step.value);
          results.push({ step: step.raw, ok: Boolean(r.ok), detail: r.message || `Volume ${step.value}%` });
        } else if (step.type === 'kill') {
          const r = await this.forceStopApp(step.value || '');
          results.push({ step: step.raw, ok: Boolean(r.ok), detail: r.message || 'Kill app' });
        } else if (step.type === 'softsleep') {
          const r = await this.softSleep();
          results.push({ step: step.raw, ok: Boolean(r.ok), detail: r.message || 'Soft sleep' });
        }
      } catch (err) {
        results.push({ step: step.raw, ok: false, detail: err.message });
      }
    }
    return {
      ok: results.every((r) => r.ok),
      steps: results,
      message: `Ran ${results.length} macro step(s) (${results.filter((r) => r.ok).length} ok).`,
    };
  }

  async discover() {
    this.lastError = null;
    if (this.mockTv) {
      this.discoveredDevices = await this.mockTv.discover();
      this.activeDevice = this.discoveredDevices[0] || null;
      this.lastDiscoveryAt = new Date().toISOString();
      this._emitState();
      return { ok: true, mock: true, devices: this.discoveredDevices, activeDevice: this.activeDevice };
    }

    const [castRes, adbRes, devices] = await Promise.all([
      this.castV2 ? this.castV2.connect({ timeoutMs: 2500 }).catch(() => ({ ok: false })) : { ok: false },
      this.adb ? this.adb.connect().catch(() => ({ ok: false })) : { ok: false },
      discoverDevices({ timeoutMs: 2500, targetIp: this.config.tvIp }).catch(() => []),
    ]);
    if (this.atvRemote && this.atvRemote.cert && !this.atvRemote.connected) {
      this.atvRemote.connect().catch(() => {});
    }

    this.discoveredDevices = devices;
    this.lastDiscoveryAt = new Date().toISOString();
    const matched =
      devices.find((d) => d.ip === this.config.tvIp) ||
      devices.find((d) => /macy|tcl/i.test(d.friendlyName || '')) ||
      devices[0] ||
      null;

    if (matched) {
      this.activeDevice = matched;
      this.realState.online = true;
      this.realState.name = matched.friendlyName || this.config.tvName;
      this.realState.ip = matched.ip || this.config.tvIp;
      await this.refreshState();
    }

    const summary = [];
    if (castRes.ok) summary.push('Cast v2');
    if (adbRes.ok) summary.push('ADB');
    if (this.atvRemote?.connected) summary.push('Remote v2');
    if (matched) summary.push('DLNA');

    this._emitState();
    return {
      ok: summary.length > 0,
      devices,
      activeDevice: this.activeDevice,
      message: summary.length > 0 ? `Active transports: ${summary.join(', ')}.` : 'No transports connected yet. Pair Remote v2 or approve ADB.',
    };
  }

  async _ensureRealDevice() {
    if (this.activeDevice) return this.activeDevice;
    throw new Error(
      `No active Cast/ADB/Remote v2/DLNA transport connected to ${this.config.tvIp}.`
    );
  }

  async refreshState() {
    if (this.mockTv || !this.activeDevice) return this.getState();
    try {
      if (this.activeDevice.avTransportUrl) {
        const transportXml = await sendSoapAction(
          this.activeDevice.avTransportUrl,
          AV_TRANSPORT_SERVICE,
          'GetTransportInfo',
          buildGetTransportInfoPayload()
        );
        this.realState.transportState = parseSoapTag(transportXml, 'CurrentTransportState') || 'STOPPED';
        const posXml = await sendSoapAction(
          this.activeDevice.avTransportUrl,
          AV_TRANSPORT_SERVICE,
          'GetPositionInfo',
          buildGetPositionInfoPayload()
        );
        this.realState.positionSec = parseTimeHMS(parseSoapTag(posXml, 'RelTime'));
        this.realState.durationSec = parseTimeHMS(parseSoapTag(posXml, 'TrackDuration'));
      }
      if (this.activeDevice.renderingControlUrl) {
        const volXml = await sendSoapAction(
          this.activeDevice.renderingControlUrl,
          RENDERING_CONTROL_SERVICE,
          'GetVolume',
          buildGetVolumePayload()
        );
        const vol = Number(parseSoapTag(volXml, 'CurrentVolume'));
        if (Number.isFinite(vol)) this.realState.volume = vol;
        const muteXml = await sendSoapAction(
          this.activeDevice.renderingControlUrl,
          RENDERING_CONTROL_SERVICE,
          'GetMute',
          buildGetMutePayload()
        );
        this.realState.muted = parseSoapTag(muteXml, 'CurrentMute') === '1';
      }
      this.realState.online = true;
      this.realState.power = 'on';
      this.lastError = null;
    } catch (err) {
      this.lastError = err.message;
    }
    this._emitState();
    return this.getState();
  }

  async wake() {
    if (this.mockTv) return this.mockTv.wake();
    const wolResult = await sendWakeOnLan(this.config.tvMac, {
      localAddress: this.config.publicHost,
      tvIp: this.config.tvIp,
      rounds: 3,
      intervalMs: 150,
    });
    const extras = [];
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = await this.adb.wake().catch(() => ({ ok: false }));
      if (r.ok) extras.push('ADB wakeup');
      if (this.adb.displayPower === 'OFF') {
        const p = await this.adb.sendKey('power').catch(() => ({ ok: false }));
        if (p.ok) extras.push('ADB power');
      }
    }
    if (this.atvRemote && this.atvRemote.connected) {
      if (this.atvRemote.powered === false) {
        const r = this.atvRemote.sendPower();
        if (r.ok) extras.push('Remote v2 power');
      } else {
        const r = this.atvRemote.sendKey('wakeup');
        if (r.ok) extras.push('Remote v2 wakeup');
      }
    }

    // Re-probe transports shortly after wake burst so status turns green promptly
    const reconnectTimer = setTimeout(() => {
      this.adb?.connect().catch(() => {});
      this.castV2?.connect({ timeoutMs: 3000 }).catch(() => {});
      if (this.atvRemote?.cert && !this.atvRemote.connected && !this.atvRemote.pairing) {
        this.atvRemote.connect().catch(() => {});
      }
    }, 3500);
    if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();

    return {
      ...wolResult,
      message: extras.length
        ? `Sent ${wolResult.packetsSent} WoL packets (${wolResult.localAddress}) + ${extras.join(' + ')} to ${this.config.tvName}.`
        : `Sent ${wolResult.packetsSent} WoL packets via ${wolResult.localAddress} to ${this.config.tvName} (${wolResult.mac}).`,
    };
  }

  async powerOff() {
    if (this.adb && this.adb.lastStatus === 'device') {
      const res = await this.adb.powerOff();
      if (res.ok) {
        this.realState.power = 'standby';
        this._emitState();
        return { ...res, state: this.getState() };
      }
    }
    if (this.atvRemote && this.atvRemote.connected) {
      const res = this.atvRemote.sendPower();
      if (res.ok) {
        this.realState.power = 'standby';
        this._emitState();
        return { ...res, state: this.getState() };
      }
    }
    return {
      ok: false,
      supported: false,
      fallback: true,
      message: 'Power Off requires ADB or Android TV Remote v2 paired first.',
      state: this.getState(),
    };
  }

  async switchInput(input = '') {
    if (this.adb && this.adb.lastStatus === 'device') {
      const res = await this.adb.switchInput(input);
      if (res.ok) return { ...res, requestedInput: input || null, state: this.getState() };
    }
    if (this.atvRemote && this.atvRemote.connected) {
      const key = normalizeInputKey(input);
      if (key) {
        const res = this.atvRemote.sendKey(key);
        if (res.ok) return { ...res, requestedInput: input || null, state: this.getState() };
      }
    }
    return {
      ok: false,
      supported: false,
      fallback: true,
      requestedInput: input || null,
      message: 'HDMI switching requires ADB or Android TV Remote v2 paired first.',
      state: this.getState(),
    };
  }

  async cast(media) {
    if (this.mockTv) return this.mockTv.cast(media);

    // 1. Google Cast v2 (8009) — works natively on TCL Google TV
    if (this.castV2) {
      try {
        const res = await this.castV2.castMedia({
          url: media.url,
          title: media.title || media.url,
          mimeType: media.mimeType || 'video/mp4',
          startSec: media.startSec || 0,
        });
        if (res.ok) {
          this.realState.currentMedia = {
            id: media.id || null,
            title: media.title || media.url,
            url: media.url,
            mediaType: media.mediaType || 'video',
            mimeType: media.mimeType || 'video/mp4',
            subtitleUrl: null,
          };
          this.realState.transportState = 'PLAYING';
          this._emitState();
          return { ok: true, method: 'cast-v2', message: `Casting "${media.title || media.url}" via Google Cast.`, state: this.getState() };
        }
      } catch {
        // Fall through to ADB / Remote v2 / DLNA
      }
    }

    // 2. ADB open URL
    if (this.adb && this.adb.lastStatus === 'device') {
      const res = await this.adb.openUrl(media.url);
      if (res.ok) {
        this.realState.currentMedia = {
          id: media.id || null,
          title: media.title || media.url,
          url: media.url,
          mediaType: media.mediaType || 'video',
          mimeType: media.mimeType || 'video/mp4',
          subtitleUrl: null,
        };
        this.realState.transportState = 'PLAYING';
        this._emitState();
        return { ok: true, method: 'adb', message: `Opened "${media.title || media.url}" via ADB.`, state: this.getState() };
      }
    }

    // 3. Android TV Remote v2 app link
    if (this.atvRemote && this.atvRemote.connected) {
      const res = this.atvRemote.launchAppUrl(media.url);
      if (res.ok) return { ...res, state: this.getState() };
    }

    // 4. Legacy DLNA
    const device = await this._ensureRealDevice();
    const didl = buildDidlLite({
      id: media.id || '0',
      title: media.title || 'MACY Stream',
      url: media.url,
      mimeType: media.mimeType || 'video/mp4',
      mediaType: media.mediaType || 'video',
      subtitleUrl: media.subtitleUrl || '',
    });
    await sendSoapAction(device.avTransportUrl, AV_TRANSPORT_SERVICE, 'SetAVTransportURI', buildSetAVTransportURI(media.url, didl));
    await sendSoapAction(device.avTransportUrl, AV_TRANSPORT_SERVICE, 'Play', buildPlayPayload('1'));
    this.realState.transportState = 'PLAYING';
    this._emitState();
    return { ok: true, method: 'dlna', state: this.getState() };
  }

  async play() {
    if (this.mockTv) return this.mockTv.play();
    if (this.castV2?.connected && this.castV2.mediaSessionId !== null) {
      const r = await this.castV2.play();
      if (r.ok) {
        this.realState.transportState = 'PLAYING';
        this._emitState();
        return { ...r, state: this.getState() };
      }
    }
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = await this.adb.playPause();
      this.realState.transportState = 'PLAYING';
      this._emitState();
      return { ...r, state: this.getState() };
    }
    if (this.atvRemote?.connected) {
      const r = this.atvRemote.sendKey('play_pause');
      if (r.ok) {
        this.realState.transportState = 'PLAYING';
        this._emitState();
        return { ...r, state: this.getState() };
      }
    }
    const device = await this._ensureRealDevice();
    await sendSoapAction(device.avTransportUrl, AV_TRANSPORT_SERVICE, 'Play', buildPlayPayload('1'));
    this.realState.transportState = 'PLAYING';
    this._emitState();
    return { ok: true, state: this.getState() };
  }

  async pause() {
    if (this.mockTv) return this.mockTv.pause();
    if (this.castV2?.connected && this.castV2.mediaSessionId !== null) {
      const r = await this.castV2.pause();
      if (r.ok) {
        this.realState.transportState = 'PAUSED_PLAYBACK';
        this._emitState();
        return { ...r, state: this.getState() };
      }
    }
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = await this.adb.playPause();
      this.realState.transportState = 'PAUSED_PLAYBACK';
      this._emitState();
      return { ...r, state: this.getState() };
    }
    if (this.atvRemote?.connected) {
      const r = this.atvRemote.sendKey('play_pause');
      if (r.ok) {
        this.realState.transportState = 'PAUSED_PLAYBACK';
        this._emitState();
        return { ...r, state: this.getState() };
      }
    }
    const device = await this._ensureRealDevice();
    await sendSoapAction(device.avTransportUrl, AV_TRANSPORT_SERVICE, 'Pause', buildPausePayload());
    this.realState.transportState = 'PAUSED_PLAYBACK';
    this._emitState();
    return { ok: true, state: this.getState() };
  }

  async stop() {
    if (this.mockTv) return this.mockTv.stop();
    if (this.castV2?.connected && this.castV2.mediaSessionId !== null) {
      const r = await this.castV2.stop();
      if (r.ok) {
        this.realState.transportState = 'STOPPED';
        this.realState.positionSec = 0;
        this._emitState();
        return { ...r, state: this.getState() };
      }
    }
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = await this.adb.stopMedia();
      this.realState.transportState = 'STOPPED';
      this.realState.positionSec = 0;
      this._emitState();
      return { ...r, state: this.getState() };
    }
    if (this.atvRemote?.connected) {
      const r = this.atvRemote.sendKey('media_stop');
      if (r.ok) {
        this.realState.transportState = 'STOPPED';
        this._emitState();
        return { ...r, state: this.getState() };
      }
    }
    const device = await this._ensureRealDevice();
    await sendSoapAction(device.avTransportUrl, AV_TRANSPORT_SERVICE, 'Stop', buildStopPayload());
    this.realState.transportState = 'STOPPED';
    this.realState.positionSec = 0;
    this._emitState();
    return { ok: true, state: this.getState() };
  }

  async volumeStep(direction = 'up') {
    const isDown = String(direction || '').toLowerCase() === 'down';
    if (this.mockTv) {
      const cur = this.mockTv.volume || 0;
      return this.mockTv.setVolume(isDown ? Math.max(0, cur - 5) : Math.min(100, cur + 5));
    }
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = isDown ? await this.adb.volumeDown() : await this.adb.volumeUp();
      if (r.ok) return { ...r, direction: isDown ? 'down' : 'up', state: this.getState() };
    }
    if (this.atvRemote?.connected) {
      const r = this.atvRemote.sendKey(isDown ? 'vol_down' : 'vol_up');
      if (r.ok) return { ...r, direction: isDown ? 'down' : 'up', state: this.getState() };
    }
    if (this.castV2?.connected) {
      const cur = this.castV2.volume || 0;
      const next = isDown ? Math.max(0, cur - 5) : Math.min(100, cur + 5);
      const r = await this.castV2.setVolume(next);
      return { ...r, direction: isDown ? 'down' : 'up', state: this.getState() };
    }
    if (this.activeDevice) {
      const cur = this.realState.volume || 0;
      return this.setVolume(isDown ? Math.max(0, cur - 5) : Math.min(100, cur + 5));
    }
    return {
      ok: false,
      supported: false,
      fallback: true,
      message: 'No TV control link connected (Cast v2, Remote v2, or ADB).',
      state: this.getState(),
    };
  }

  async seek(seconds) {
    if (this.mockTv) return this.mockTv.seek(seconds);
    const clamped = Math.max(0, Math.floor(Number(seconds) || 0));
    if (this.castV2?.connected && this.castV2.mediaSessionId !== null) {
      const r = await this.castV2.seek(clamped);
      if (r.ok) {
        this.realState.positionSec = clamped;
        this._emitState();
        return { ...r, positionSec: clamped, state: this.getState() };
      }
    }
    const device = await this._ensureRealDevice();
    await sendSoapAction(device.avTransportUrl, AV_TRANSPORT_SERVICE, 'Seek', buildSeekPayload(clamped));
    this.realState.positionSec = clamped;
    this._emitState();
    return { ok: true, positionSec: clamped, state: this.getState() };
  }

  async setVolume(level) {
    if (this.mockTv) return this.mockTv.setVolume(level);
    const clamped = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
    if (this.castV2?.connected) {
      const r = await this.castV2.setVolume(clamped);
      this.realState.volume = clamped;
      this._emitState();
      return { ...r, state: this.getState() };
    }
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = await this.adb.setVolume(clamped);
      if (r.ok) {
        this.realState.volume = clamped;
        this._emitState();
        return { ...r, state: this.getState() };
      }
    }
    const device = await this._ensureRealDevice();
    await sendSoapAction(device.renderingControlUrl, RENDERING_CONTROL_SERVICE, 'SetVolume', buildSetVolumePayload(clamped));
    this.realState.volume = clamped;
    this._emitState();
    return { ok: true, volume: clamped, state: this.getState() };
  }

  async setMute(muted) {
    if (this.mockTv) return this.mockTv.setMute(muted);
    const flag = Boolean(muted);
    if (this.castV2?.connected) {
      const r = await this.castV2.setMute(flag);
      this.realState.muted = flag;
      this._emitState();
      return { ...r, state: this.getState() };
    }
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = await this.adb.muteToggle();
      this.realState.muted = !this.realState.muted;
      this._emitState();
      return { ...r, muted: this.realState.muted, state: this.getState() };
    }
    if (this.atvRemote?.connected) {
      const r = this.atvRemote.sendKey('mute');
      this.realState.muted = !this.realState.muted;
      this._emitState();
      return { ...r, muted: this.realState.muted, state: this.getState() };
    }
    const device = await this._ensureRealDevice();
    await sendSoapAction(device.renderingControlUrl, RENDERING_CONTROL_SERVICE, 'SetMute', buildSetMutePayload(flag));
    this.realState.muted = flag;
    this._emitState();
    return { ok: true, muted: flag, state: this.getState() };
  }

  destroy() {
    if (this._keepalive) {
      clearInterval(this._keepalive);
      this._keepalive = null;
    }
    if (this.mockTv) this.mockTv.destroy();
    if (this.castV2) this.castV2.destroy();
    if (this.atvRemote) this.atvRemote.destroy();
  }
}

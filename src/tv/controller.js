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
import { AdbClient } from './adb.js';

export class TvController extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.adb = config.mockTv ? null : new AdbClient({ ip: config.tvIp, port: 5555 });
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
        method: config.mockTv ? 'mock-wol' : 'wol',
        reason: config.mockTv ? 'Simulated Wake-on-LAN in Mock TV mode.' : 'Uses UDP Wake-on-LAN magic packet.',
      },
      powerOff: {
        supported: true,
        method: config.mockTv ? 'mock' : 'adb-with-dlna-fallback',
        reason: 'Uses ADB KEYCODE_SLEEP when connected to 192.168.1.244:5555; returns honest fallback if ADB is offline.',
      },
      inputSwitch: {
        supported: true,
        method: config.mockTv ? 'mock' : 'adb-with-dlna-fallback',
        reason: 'Uses ADB KEYCODE_TV_INPUT_* when connected; returns honest fallback if ADB is offline.',
      },
      volume: {
        supported: true,
        method: config.mockTv ? 'mock' : 'dlna',
      },
      mute: {
        supported: true,
        method: config.mockTv ? 'mock' : 'dlna',
      },
      cast: {
        supported: true,
        method: config.mockTv ? 'mock' : 'dlna',
      },
      transport: {
        supported: true,
        method: config.mockTv ? 'mock' : 'dlna',
      },
    };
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
    return {
      ...base,
      online: Boolean(base.online || adbInfo.connected),
      activeDevice: this.activeDevice,
      discoveredCount: this.mockTv ? 1 : this.discoveredDevices.length,
      lastDiscoveryAt: this.lastDiscoveryAt,
      lastError: this.lastError,
      capabilities: this.capabilities,
      adb: adbInfo,
      networkUrls: {
        dashboard: `http://${this.config.publicHost}:${this.config.port}/`,
        remote: `http://${this.config.publicHost}:${this.config.port}/remote/`,
      },
    };
  }

  async pairAdb(port, code) {
    if (!this.adb) {
      return { ok: true, status: 'mock', paired: true, message: 'Mock TV ADB paired (simulated).' };
    }
    const res = await this.adb.pair(port, code);
    this._emitState();
    return res;
  }

  async connectAdb() {
    if (!this.adb) {
      return { ok: true, status: 'mock', message: 'Mock TV ADB connected (simulated).' };
    }
    const res = await this.adb.connect();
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

  async sendKey(key) {
    if (!this.adb) {
      return { ok: true, method: 'mock', key, message: `Mock key "${key}" sent.` };
    }
    return this.adb.sendKey(key);
  }

  async typeText(text, submit = false) {
    if (!this.adb) {
      return { ok: true, method: 'mock', text, submit, message: `Mock typed "${text}".` };
    }
    return this.adb.typeText(text, { submit });
  }

  async launchApp(app) {
    if (!this.adb) {
      return { ok: true, method: 'mock', app, message: `Mock launched "${app}".` };
    }
    const res = await this.adb.launchApp(app);
    if (res.ok) await this.getAdbStatus();
    return res;
  }

  async openUrlOnTv(url) {
    if (!this.adb) {
      return { ok: true, method: 'mock', url, message: `Mock opened ${url}.` };
    }
    return this.adb.openUrl(url);
  }

  async screenshot() {
    if (!this.adb) {
      return { ok: false, message: 'Screenshot unavailable in Mock TV mode.' };
    }
    return this.adb.screenshot();
  }

  _emitState() {
    this.emit('state', this.getState());
  }

  async discover() {
    this.lastError = null;
    if (this.mockTv) {
      this.discoveredDevices = await this.mockTv.discover();
      this.activeDevice = this.discoveredDevices[0] || null;
      this.lastDiscoveryAt = new Date().toISOString();
      this._emitState();
      return {
        ok: true,
        mock: true,
        devices: this.discoveredDevices,
        activeDevice: this.activeDevice,
      };
    }

    const devices = await discoverDevices({ timeoutMs: 2500, targetIp: this.config.tvIp });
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
    } else {
      this.realState.online = false;
      this.lastError = `No DLNA MediaRenderer found for ${this.config.tvIp}. Ensure the TV is powered on and on the same LAN.`;
    }

    this._emitState();
    return {
      ok: Boolean(matched),
      devices,
      activeDevice: this.activeDevice,
      message: matched
        ? `Connected to ${matched.friendlyName || matched.ip}.`
        : this.lastError,
    };
  }

  async _ensureRealDevice() {
    if (this.activeDevice) return this.activeDevice;
    await this.discover();
    if (!this.activeDevice) {
      throw new Error(
        `TV renderer not discovered at ${this.config.tvIp}. Run Discover when the TV is on, or enable MOCK_TV=true.`
      );
    }
    return this.activeDevice;
  }

  async refreshState() {
    if (this.mockTv) return this.getState();
    if (!this.activeDevice) return this.getState();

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
      this.realState.online = false;
      this.lastError = err.message;
    }

    this._emitState();
    return this.getState();
  }

  async wake() {
    if (this.mockTv) {
      return this.mockTv.wake();
    }
    const wolResult = await sendWakeOnLan(this.config.tvMac);
    let adbWoke = false;
    if (this.adb && this.adb.lastStatus === 'device') {
      const r = await this.adb.wake().catch(() => ({ ok: false }));
      adbWoke = Boolean(r.ok);
    }
    return {
      ...wolResult,
      adbWoke,
      message: adbWoke
        ? `Sent Wake-on-LAN + ADB wakeup to ${this.config.tvName}.`
        : `Wake-on-LAN magic packet sent to ${this.config.tvName} (${wolResult.mac}).`,
    };
  }

  async powerOff() {
    if (this.adb) {
      const res = await this.adb.powerOff();
      if (res.ok) {
        this.realState.power = 'standby';
        this._emitState();
        return { ...res, state: this.getState() };
      }
      return {
        ok: false,
        supported: false,
        fallback: true,
        message: res.message || this.capabilities.powerOff.reason,
        state: this.getState(),
      };
    }
    return {
      ok: false,
      supported: false,
      fallback: true,
      message: 'Standard DLNA/UPnP on TCL Smart TV Pro does not expose power-off without ADB or IR.',
      state: this.getState(),
    };
  }

  async switchInput(input = '') {
    if (this.adb) {
      const res = await this.adb.switchInput(input);
      if (res.ok) {
        return { ...res, requestedInput: input || null, state: this.getState() };
      }
      return {
        ok: false,
        supported: false,
        fallback: true,
        requestedInput: input || null,
        message: res.message || this.capabilities.inputSwitch.reason,
        state: this.getState(),
      };
    }
    return {
      ok: false,
      supported: false,
      fallback: true,
      requestedInput: input || null,
      message: 'HDMI/input switching is not exposed over standard DLNA/UPnP.',
      state: this.getState(),
    };
  }

  async cast(media) {
    if (this.mockTv) {
      return this.mockTv.cast(media);
    }
    if (!this.activeDevice && this.adb && this.adb.lastStatus === 'device') {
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
        this.realState.online = true;
        this.realState.power = 'on';
        this._emitState();
        return { ok: true, method: 'adb', message: `Opened "${media.title || media.url}" directly on Macy TV.`, state: this.getState() };
      }
    }
    const device = await this._ensureRealDevice();
    const didl = buildDidlLite({
      id: media.id || '0',
      title: media.title || 'MACY Stream',
      url: media.url,
      mimeType: media.mimeType || 'video/mp4',
      mediaType: media.mediaType || 'video',
      subtitleUrl: media.subtitleUrl || '',
    });

    await sendSoapAction(
      device.avTransportUrl,
      AV_TRANSPORT_SERVICE,
      'SetAVTransportURI',
      buildSetAVTransportURI(media.url, didl)
    );
    await sendSoapAction(device.avTransportUrl, AV_TRANSPORT_SERVICE, 'Play', buildPlayPayload('1'));

    this.realState.currentMedia = {
      id: media.id || null,
      title: media.title || media.url,
      url: media.url,
      mediaType: media.mediaType || 'video',
      mimeType: media.mimeType || 'video/mp4',
      subtitleUrl: media.subtitleUrl || null,
    };
    this.realState.transportState = 'PLAYING';
    this.realState.positionSec = 0;
    this.realState.durationSec = Number(media.durationSec) || 0;
    this.realState.online = true;
    this.realState.power = 'on';

    if (Number(media.startSec) > 0) {
      try {
        await sendSoapAction(
          device.avTransportUrl,
          AV_TRANSPORT_SERVICE,
          'Seek',
          buildSeekPayload(media.startSec)
        );
        this.realState.positionSec = Math.floor(Number(media.startSec));
      } catch {
        // Some renderers reject seek before buffering completes
      }
    }

    this._emitState();
    return { ok: true, state: this.getState() };
  }

  async play() {
    if (this.mockTv) return this.mockTv.play();
    if (!this.activeDevice && this.adb && this.adb.lastStatus === 'device') {
      const res = await this.adb.playPause();
      this.realState.transportState = 'PLAYING';
      this._emitState();
      return { ...res, state: this.getState() };
    }
    const device = await this._ensureRealDevice();
    await sendSoapAction(device.avTransportUrl, AV_TRANSPORT_SERVICE, 'Play', buildPlayPayload('1'));
    this.realState.transportState = 'PLAYING';
    this._emitState();
    return { ok: true, state: this.getState() };
  }

  async pause() {
    if (this.mockTv) return this.mockTv.pause();
    if (!this.activeDevice && this.adb && this.adb.lastStatus === 'device') {
      const res = await this.adb.playPause();
      this.realState.transportState = 'PAUSED_PLAYBACK';
      this._emitState();
      return { ...res, state: this.getState() };
    }
    const device = await this._ensureRealDevice();
    await sendSoapAction(device.avTransportUrl, AV_TRANSPORT_SERVICE, 'Pause', buildPausePayload());
    this.realState.transportState = 'PAUSED_PLAYBACK';
    this._emitState();
    return { ok: true, state: this.getState() };
  }

  async stop() {
    if (this.mockTv) return this.mockTv.stop();
    if (!this.activeDevice && this.adb && this.adb.lastStatus === 'device') {
      const res = await this.adb.stopMedia();
      this.realState.transportState = 'STOPPED';
      this.realState.positionSec = 0;
      this._emitState();
      return { ...res, state: this.getState() };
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
      const next = isDown ? Math.max(0, cur - 5) : Math.min(100, cur + 5);
      return this.mockTv.setVolume(next);
    }
    if (this.adb && this.adb.lastStatus === 'device') {
      const res = isDown ? await this.adb.volumeDown() : await this.adb.volumeUp();
      return { ...res, direction: isDown ? 'down' : 'up', state: this.getState() };
    }
    if (this.activeDevice) {
      const cur = this.realState.volume || 0;
      const next = isDown ? Math.max(0, cur - 5) : Math.min(100, cur + 5);
      return this.setVolume(next);
    }
    return {
      ok: false,
      supported: false,
      fallback: true,
      message: `Connect TV via ADB (${this.config.tvIp}:5555) first for hardware volume control.`,
      state: this.getState(),
    };
  }

  async seek(seconds) {
    if (this.mockTv) return this.mockTv.seek(seconds);
    const device = await this._ensureRealDevice();
    const clamped = Math.max(0, Math.floor(Number(seconds) || 0));
    await sendSoapAction(device.avTransportUrl, AV_TRANSPORT_SERVICE, 'Seek', buildSeekPayload(clamped));
    this.realState.positionSec = clamped;
    this._emitState();
    return { ok: true, positionSec: clamped, state: this.getState() };
  }

  async setVolume(level) {
    if (this.mockTv) return this.mockTv.setVolume(level);
    const device = await this._ensureRealDevice();
    const clamped = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
    await sendSoapAction(
      device.renderingControlUrl,
      RENDERING_CONTROL_SERVICE,
      'SetVolume',
      buildSetVolumePayload(clamped)
    );
    this.realState.volume = clamped;
    this._emitState();
    return { ok: true, volume: clamped, state: this.getState() };
  }

  async setMute(muted) {
    if (this.mockTv) return this.mockTv.setMute(muted);
    if (!this.activeDevice && this.adb && this.adb.lastStatus === 'device') {
      const res = await this.adb.muteToggle();
      this.realState.muted = !this.realState.muted;
      this._emitState();
      return { ...res, muted: this.realState.muted, state: this.getState() };
    }
    const device = await this._ensureRealDevice();
    const flag = Boolean(muted);
    await sendSoapAction(
      device.renderingControlUrl,
      RENDERING_CONTROL_SERVICE,
      'SetMute',
      buildSetMutePayload(flag)
    );
    this.realState.muted = flag;
    this._emitState();
    return { ok: true, muted: flag, state: this.getState() };
  }

  destroy() {
    if (this.mockTv) this.mockTv.destroy();
  }
}

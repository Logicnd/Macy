import { EventEmitter } from 'node:events';
import { AndroidRemote, RemoteDirection, RemoteKeyCode } from 'androidtv-remote';

const KEY_MAP = new Map([
  ['up', RemoteKeyCode.KEYCODE_DPAD_UP],
  ['down', RemoteKeyCode.KEYCODE_DPAD_DOWN],
  ['left', RemoteKeyCode.KEYCODE_DPAD_LEFT],
  ['right', RemoteKeyCode.KEYCODE_DPAD_RIGHT],
  ['ok', RemoteKeyCode.KEYCODE_DPAD_CENTER],
  ['enter', RemoteKeyCode.KEYCODE_ENTER],
  ['back', RemoteKeyCode.KEYCODE_BACK],
  ['home', RemoteKeyCode.KEYCODE_HOME],
  ['menu', RemoteKeyCode.KEYCODE_MENU],
  ['power', RemoteKeyCode.KEYCODE_POWER],
  ['sleep', RemoteKeyCode.KEYCODE_SLEEP],
  ['wakeup', RemoteKeyCode.KEYCODE_WAKEUP],
  ['vol_up', RemoteKeyCode.KEYCODE_VOLUME_UP],
  ['vol_down', RemoteKeyCode.KEYCODE_VOLUME_DOWN],
  ['mute', RemoteKeyCode.KEYCODE_VOLUME_MUTE],
  ['play_pause', RemoteKeyCode.KEYCODE_MEDIA_PLAY_PAUSE],
  ['media_stop', RemoteKeyCode.KEYCODE_MEDIA_STOP],
  ['hdmi1', RemoteKeyCode.KEYCODE_TV_INPUT_HDMI_1],
  ['hdmi2', RemoteKeyCode.KEYCODE_TV_INPUT_HDMI_2],
  ['hdmi3', RemoteKeyCode.KEYCODE_TV_INPUT_HDMI_3],
  ['av', RemoteKeyCode.KEYCODE_TV_INPUT_COMPOSITE_1],
  ['settings', RemoteKeyCode.KEYCODE_SETTINGS],
]);

export const APP_LINKS = new Map([
  ['youtube', 'https://www.youtube.com/tv'],
  ['netflix', 'https://www.netflix.com/title'],
  ['spotify', 'https://open.spotify.com'],
  ['prime', 'https://app.primevideo.com'],
  ['smarttube', 'https://www.youtube.com/tv'],
]);

export class AtvRemoteClient extends EventEmitter {
  constructor({ ip, store, name = 'MACY' } = {}) {
    super();
    this.ip = ip;
    this.store = store;
    this.name = name;
    this.remote = null;
    this.connected = false;
    this.pairing = false;
    this.powered = null;
    this.volume = 0;
    this.muted = false;
    this.currentApp = null;
    this.lastError = null;
    this.cert = this.store ? this.store.readJson('atv-cert', null) : null;
  }

  getStatus() {
    const status = this.connected ? 'connected' : this.pairing ? 'pairing' : this.cert ? 'paired-offline' : 'unpaired';
    return {
      target: `${this.ip}:6466`,
      pairingPort: 6467,
      status,
      connected: this.connected,
      pairing: this.pairing,
      hasCert: Boolean(this.cert),
      powered: this.powered,
      volume: this.volume,
      muted: this.muted,
      currentApp: this.currentApp,
      lastError: this.lastError,
    };
  }

  _stopRemote() {
    if (this.remote) {
      try {
        this.remote.stop();
      } catch {
        // ignore
      }
      this.remote = null;
    }
    this.connected = false;
  }

  _createRemote(cert = null) {
    this._stopRemote();
    const options = {
      pairing_port: 6467,
      remote_port: 6466,
      name: this.name,
      cert: cert || {},
    };
    const remote = new AndroidRemote(this.ip, options);
    this.remote = remote;

    remote.on('powered', (powered) => {
      this.powered = Boolean(powered);
      this.emit('status', this.getStatus());
    });
    remote.on('volume', (vol) => {
      if (vol && typeof vol.level === 'number') this.volume = vol.level;
      if (vol && typeof vol.muted === 'boolean') this.muted = vol.muted;
      this.emit('status', this.getStatus());
    });
    remote.on('current_app', (app) => {
      this.currentApp = app || null;
      this.emit('status', this.getStatus());
    });
    remote.on('error', (err) => {
      this.lastError = err?.message || String(err);
      this.emit('status', this.getStatus());
    });
    remote.on('unpaired', () => {
      this.cert = null;
      this.connected = false;
      this.pairing = false;
      if (this.store) this.store.writeJson('atv-cert', null);
      this.emit('status', this.getStatus());
    });
    remote.on('ready', () => {
      this.connected = true;
      this.pairing = false;
      this.lastError = null;
      try {
        const nextCert = remote.getCertificate();
        if (nextCert && nextCert.key && nextCert.cert) {
          this.cert = nextCert;
          if (this.store) this.store.writeJson('atv-cert', nextCert);
        }
      } catch {
        // ignore cert read errors
      }
      this.emit('status', this.getStatus());
    });

    return remote;
  }

  async startPairing() {
    this.lastError = null;
    const remote = this._createRemote(null);
    this.pairing = true;
    this.emit('status', this.getStatus());

    return new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      const timer = setTimeout(() => {
        this.pairing = false;
        this.lastError = 'Timed out waiting for pairing code from TV (port 6467).';
        this.emit('status', this.getStatus());
        done({ ok: false, pairing: false, message: this.lastError });
      }, 10000);
      if (typeof timer.unref === 'function') timer.unref();

      remote.once('secret', () => {
        this.pairing = true;
        this.emit('status', this.getStatus());
        done({
          ok: true,
          pairing: true,
          message: 'Code shown on Macy TV! Enter the 6-character code below.',
        });
      });

      remote.once('ready', () => {
        done({
          ok: true,
          connected: true,
          message: 'Android TV Remote v2 already paired and connected!',
        });
      });

      remote.once('error', (err) => {
        this.pairing = false;
        this.lastError = err?.message || String(err);
        done({ ok: false, pairing: false, message: `Remote v2 error: ${this.lastError}` });
      });

      try {
        remote.start();
      } catch (err) {
        this.pairing = false;
        this.lastError = err.message;
        done({ ok: false, pairing: false, message: `Remote v2 failed to start: ${err.message}` });
      }
    });
  }

  async sendPairCode(code) {
    const clean = String(code || '').trim().toUpperCase();
    if (!/^[0-9A-F]{4,8}$/.test(clean)) {
      return { ok: false, message: 'Enter the 6-character hex code shown on Macy TV.' };
    }
    if (!this.remote || !this.pairing) {
      return { ok: false, message: 'Click "Show Code on TV" first so Macy TV displays a pairing code.' };
    }

    return new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      const timer = setTimeout(() => {
        this.lastError = 'Timed out waiting for TV to accept pairing code.';
        done({ ok: false, message: this.lastError });
      }, 10000);
      if (typeof timer.unref === 'function') timer.unref();

      this.remote.once('ready', () => {
        done({
          ok: true,
          connected: true,
          status: 'connected',
          message: 'Android TV Remote v2 paired and connected!',
        });
      });

      this.remote.once('error', (err) => {
        done({ ok: false, message: `Pairing rejected: ${err?.message || String(err)}` });
      });

      try {
        const accepted = this.remote.sendCode(clean);
        if (accepted === false) {
          done({ ok: false, message: 'Pairing code format rejected by TV.' });
        }
      } catch (err) {
        done({ ok: false, message: `Failed to send code: ${err.message}` });
      }
    });
  }

  async connect() {
    if (this.connected && this.remote) {
      return { ok: true, ...this.getStatus(), message: 'Android TV Remote v2 already connected.' };
    }
    if (!this.cert || !this.cert.key || !this.cert.cert) {
      return {
        ok: false,
        status: 'unpaired',
        message: 'Android TV Remote v2 not paired yet. Click "Show Code on TV" to pair once.',
      };
    }

    const remote = this._createRemote(this.cert);
    return new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      const timer = setTimeout(() => {
        done({ ok: false, status: 'paired-offline', message: `Remote v2 connection to ${this.ip}:6466 timed out.` });
      }, 7000);
      if (typeof timer.unref === 'function') timer.unref();

      remote.once('ready', () => {
        done({ ok: true, connected: true, status: 'connected', message: 'Android TV Remote v2 connected!' });
      });

      remote.once('error', (err) => {
        done({ ok: false, status: 'paired-offline', message: `Remote v2 error: ${err?.message || String(err)}` });
      });

      try {
        remote.start();
      } catch (err) {
        done({ ok: false, status: 'paired-offline', message: err.message });
      }
    });
  }

  sendKey(keyName) {
    if (!this.connected || !this.remote) {
      return { ok: false, message: 'Android TV Remote v2 is not connected.' };
    }
    const normalized = String(keyName || '').trim().toLowerCase();
    const code = KEY_MAP.get(normalized);
    if (code === undefined) {
      return { ok: false, message: `Key "${keyName}" not mapped for Remote v2.` };
    }
    try {
      this.remote.sendKey(code, RemoteDirection.SHORT);
      return { ok: true, method: 'atv-remote', key: normalized, message: `Sent ${normalized} via Remote v2.` };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  }

  sendPower() {
    if (!this.connected || !this.remote) {
      return { ok: false, message: 'Android TV Remote v2 is not connected.' };
    }
    try {
      this.remote.sendPower();
      return { ok: true, method: 'atv-remote', message: 'Sent Power toggle via Remote v2.' };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  }

  launchAppUrl(url) {
    if (!this.connected || !this.remote) {
      return { ok: false, message: 'Android TV Remote v2 is not connected.' };
    }
    try {
      this.remote.sendAppLink(String(url));
      return { ok: true, method: 'atv-remote', url, message: `Opened ${url} via Remote v2.` };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  }

  destroy() {
    this._stopRemote();
  }
}

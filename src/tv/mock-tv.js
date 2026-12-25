export class MockTvRenderer {
  constructor({ name = 'Macy TV (Mock)', ip = '192.168.1.244', mac = '4c:6b:b8:e6:2c:75', onChange, onEnded } = {}) {
    this.name = name;
    this.ip = ip;
    this.mac = mac;
    this.power = 'on';
    this.volume = 30;
    this.muted = false;
    this.state = 'STOPPED';
    this.currentMedia = null;
    this.positionSec = 0;
    this.durationSec = 0;
    this.onChange = typeof onChange === 'function' ? onChange : () => {};
    this.onEnded = typeof onEnded === 'function' ? onEnded : () => {};
    this._timer = null;
  }

  _emit() {
    this.onChange(this.getState());
  }

  _startTicker() {
    this._stopTicker();
    this._timer = setInterval(() => {
      if (this.state !== 'PLAYING') return;
      this.positionSec += 1;
      if (this.durationSec > 0 && this.positionSec >= this.durationSec) {
        this.positionSec = this.durationSec;
        this.state = 'STOPPED';
        this._stopTicker();
        this._emit();
        this.onEnded(this.currentMedia);
        return;
      }
      this._emit();
    }, 1000);
    if (typeof this._timer.unref === 'function') {
      this._timer.unref();
    }
  }

  _stopTicker() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  getState() {
    return {
      name: this.name,
      ip: this.ip,
      mac: this.mac,
      online: true,
      mock: true,
      power: this.power,
      volume: this.volume,
      muted: this.muted,
      transportState: this.state,
      currentMedia: this.currentMedia ? { ...this.currentMedia } : null,
      positionSec: this.positionSec,
      durationSec: this.durationSec,
    };
  }

  async wake() {
    this.power = 'on';
    this._emit();
    return {
      ok: true,
      mock: true,
      mac: this.mac,
      bytes: 102,
      message: `Mock Wake-on-LAN packet simulated for ${this.name} (${this.mac}).`,
    };
  }

  async discover() {
    return [
      {
        friendlyName: this.name,
        manufacturer: 'TCL (Mock)',
        modelName: 'Smart TV Pro (Simulated)',
        ip: this.ip,
        location: `http://${this.ip}:49152/description.xml`,
        avTransportUrl: `http://${this.ip}:49152/AVTransport/control`,
        renderingControlUrl: `http://${this.ip}:49152/RenderingControl/control`,
        mock: true,
      },
    ];
  }

  async cast(media) {
    this.power = 'on';
    this.currentMedia = {
      id: media.id || null,
      title: media.title || media.url,
      url: media.url,
      mediaType: media.mediaType || 'video',
      mimeType: media.mimeType || 'video/mp4',
      subtitleUrl: media.subtitleUrl || null,
    };
    this.durationSec = Number(media.durationSec) > 0 ? Number(media.durationSec) : 180;
    this.positionSec = Math.max(0, Math.min(Number(media.startSec) || 0, this.durationSec));
    this.state = 'PLAYING';
    this._startTicker();
    this._emit();
    return { ok: true, mock: true, state: this.getState() };
  }

  async play() {
    if (!this.currentMedia) {
      return { ok: false, mock: true, message: 'No media loaded on mock TV.' };
    }
    this.power = 'on';
    this.state = 'PLAYING';
    this._startTicker();
    this._emit();
    return { ok: true, mock: true, state: this.getState() };
  }

  async pause() {
    if (this.state === 'PLAYING') {
      this.state = 'PAUSED_PLAYBACK';
      this._stopTicker();
      this._emit();
    }
    return { ok: true, mock: true, state: this.getState() };
  }

  async stop() {
    this.state = 'STOPPED';
    this.positionSec = 0;
    this._stopTicker();
    this._emit();
    return { ok: true, mock: true, state: this.getState() };
  }

  async seek(seconds) {
    const target = Math.max(0, Math.floor(Number(seconds) || 0));
    this.positionSec = this.durationSec > 0 ? Math.min(target, this.durationSec) : target;
    this._emit();
    return { ok: true, mock: true, positionSec: this.positionSec, state: this.getState() };
  }

  async setVolume(level) {
    this.volume = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
    this._emit();
    return { ok: true, mock: true, volume: this.volume, state: this.getState() };
  }

  async getVolume() {
    return this.volume;
  }

  async setMute(muted) {
    this.muted = Boolean(muted);
    this._emit();
    return { ok: true, mock: true, muted: this.muted, state: this.getState() };
  }

  async getMute() {
    return this.muted;
  }

  destroy() {
    this._stopTicker();
  }
}

import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function defaultData(config) {
  return {
    scenes: [
      {
        id: 'movie-night',
        name: 'Movie Night',
        description: 'Wake Macy TV, set volume to 35%, unmute, and open Media Library.',
        steps: [
          { type: 'wake', label: 'Wake TV via WoL' },
          { type: 'volume', value: 35, label: 'Set volume to 35%' },
          { type: 'mute', value: false, label: 'Unmute audio' },
          { type: 'navigate', path: '/library/', label: 'Open Media Library' },
        ],
      },
      {
        id: 'morning',
        name: 'Morning',
        description: 'Wake Macy TV, set gentle volume to 20%, unmute, and show Dashboard weather.',
        steps: [
          { type: 'wake', label: 'Wake TV via WoL' },
          { type: 'volume', value: 20, label: 'Set volume to 20%' },
          { type: 'mute', value: false, label: 'Unmute audio' },
          { type: 'navigate', path: '/', label: 'Show Dashboard' },
        ],
      },
      {
        id: 'sleep',
        name: 'Sleep',
        description: 'Stop playback, mute TV, attempt power-off (honest fallback if unsupported), launch screensaver.',
        steps: [
          { type: 'stop', label: 'Stop active playback' },
          { type: 'mute', value: true, label: 'Mute TV audio' },
          { type: 'power_off', label: 'Power off TV (honest DLNA check)' },
          { type: 'navigate', path: '/screensaver/', label: 'Open idle screensaver' },
        ],
      },
    ],
    schedules: [],
    screensaver: {
      enabled: true,
      idleSec: config.screensaverIdleSec || 300,
      slideIntervalSec: 15,
      showClock: true,
      showWeather: true,
    },
  };
}

export class AutomationsEngine extends EventEmitter {
  constructor(config, store, deps) {
    super();
    this.config = config;
    this.store = store;
    this.deps = deps;
    const initial = defaultData(config);
    const saved = this.store.readJson('automations', null);
    this.data = saved
      ? {
          scenes: Array.isArray(saved.scenes) && saved.scenes.length ? saved.scenes : initial.scenes,
          schedules: Array.isArray(saved.schedules) ? saved.schedules : [],
          screensaver: { ...initial.screensaver, ...(saved.screensaver || {}) },
        }
      : initial;
    this._lastFiredMinute = new Map();
    this._timer = null;
  }

  _save() {
    this.store.writeJson('automations', this.data);
  }

  getAll() {
    return {
      scenes: this.data.scenes,
      schedules: this.data.schedules,
      screensaver: this.data.screensaver,
    };
  }

  getScreensaverConfig() {
    return { ...this.data.screensaver };
  }

  updateScreensaverConfig(patch = {}) {
    if (patch.enabled !== undefined) this.data.screensaver.enabled = Boolean(patch.enabled);
    if (patch.idleSec !== undefined) {
      this.data.screensaver.idleSec = Math.max(15, Math.min(3600, Math.round(Number(patch.idleSec) || 300)));
    }
    if (patch.slideIntervalSec !== undefined) {
      this.data.screensaver.slideIntervalSec = Math.max(
        5,
        Math.min(300, Math.round(Number(patch.slideIntervalSec) || 15))
      );
    }
    if (patch.showClock !== undefined) this.data.screensaver.showClock = Boolean(patch.showClock);
    if (patch.showWeather !== undefined) this.data.screensaver.showWeather = Boolean(patch.showWeather);
    this._save();
    return this.getScreensaverConfig();
  }

  async runScene(sceneId) {
    const slug = String(sceneId || '').trim().toLowerCase();
    const scene = this.data.scenes.find((s) => s.id === slug || s.name.toLowerCase() === slug);
    if (!scene) {
      return { ok: false, message: `Unknown scene: "${sceneId}".` };
    }

    const { tv, cast, broadcast } = this.deps;
    const results = [];
    let navigate = null;

    for (const step of scene.steps) {
      try {
        if (step.type === 'wake') {
          const r = await tv.wake();
          results.push({ step: step.label, ok: Boolean(r.ok), detail: r.message || 'Wake sent.' });
        } else if (step.type === 'volume') {
          const r = await tv.setVolume(step.value);
          results.push({ step: step.label, ok: Boolean(r.ok), detail: `Volume ${step.value}%.` });
        } else if (step.type === 'mute') {
          const r = await tv.setMute(Boolean(step.value));
          results.push({
            step: step.label,
            ok: Boolean(r.ok),
            detail: step.value ? 'Muted.' : 'Unmuted.',
          });
        } else if (step.type === 'stop') {
          if (cast) cast.saveCurrentResume();
          const r = await tv.stop();
          results.push({ step: step.label, ok: Boolean(r.ok), detail: 'Playback stopped.' });
        } else if (step.type === 'power_off') {
          const r = await tv.powerOff();
          results.push({
            step: step.label,
            ok: false,
            fallback: true,
            detail: r.message || 'Power off unsupported over DLNA.',
          });
        } else if (step.type === 'navigate') {
          navigate = step.path;
          if (broadcast) broadcast('navigate', { path: step.path });
          results.push({ step: step.label, ok: true, detail: `Navigate to ${step.path}.` });
        }
      } catch (err) {
        results.push({ step: step.label, ok: false, detail: err.message });
      }
    }

    const payload = { ok: true, scene, navigate, results, ranAt: new Date().toISOString() };
    this.emit('scene_run', payload);
    if (broadcast) broadcast('scene_run', payload);
    return payload;
  }

  addSchedule(input = {}) {
    const name = String(input.name || '').trim();
    const time = String(input.time || '').trim();
    if (!name) throw new Error('Schedule name is required.');
    if (!/^\d{2}:\d{2}$/.test(time)) throw new Error('Time must be HH:MM (24-hour).');

    const days = Array.isArray(input.days) && input.days.length > 0
      ? input.days.map((d) => String(d).toLowerCase().slice(0, 3)).filter((d) => DAY_NAMES.includes(d))
      : [...DAY_NAMES];

    const schedule = {
      id: crypto.randomBytes(4).toString('hex'),
      name,
      time,
      days,
      actionType: input.actionType === 'command' ? 'command' : 'scene',
      target: String(input.target || 'morning').trim(),
      enabled: input.enabled !== false,
      lastRunAt: null,
    };
    this.data.schedules.push(schedule);
    this._save();
    return schedule;
  }

  updateSchedule(id, patch = {}) {
    const item = this.data.schedules.find((s) => s.id === id);
    if (!item) throw new Error(`Schedule not found: ${id}`);
    if (patch.name !== undefined) item.name = String(patch.name).trim() || item.name;
    if (patch.time !== undefined && /^\d{2}:\d{2}$/.test(String(patch.time))) item.time = String(patch.time);
    if (Array.isArray(patch.days) && patch.days.length > 0) {
      item.days = patch.days.map((d) => String(d).toLowerCase().slice(0, 3)).filter((d) => DAY_NAMES.includes(d));
    }
    if (patch.actionType === 'scene' || patch.actionType === 'command') item.actionType = patch.actionType;
    if (patch.target !== undefined) item.target = String(patch.target).trim();
    if (patch.enabled !== undefined) item.enabled = Boolean(patch.enabled);
    this._save();
    return item;
  }

  deleteSchedule(id) {
    const idx = this.data.schedules.findIndex((s) => s.id === id);
    if (idx === -1) throw new Error(`Schedule not found: ${id}`);
    this.data.schedules.splice(idx, 1);
    this._save();
    return { ok: true, id };
  }

  async tick(now = new Date()) {
    const day = DAY_NAMES[now.getDay()];
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const hhmm = `${hh}:${mm}`;
    const minuteKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${hhmm}`;

    for (const schedule of this.data.schedules) {
      if (!schedule.enabled) continue;
      if (schedule.time !== hhmm) continue;
      if (!schedule.days.includes(day)) continue;
      if (this._lastFiredMinute.get(schedule.id) === minuteKey) continue;

      this._lastFiredMinute.set(schedule.id, minuteKey);
      schedule.lastRunAt = now.toISOString();
      this._save();

      try {
        if (schedule.actionType === 'scene') {
          await this.runScene(schedule.target);
        } else if (this.deps.runCommand) {
          await this.deps.runCommand(schedule.target);
        }
      } catch {
        // Keep scheduler alive on errors
      }
    }
  }

  startScheduler() {
    this.stopScheduler();
    this._timer = setInterval(() => {
      this.tick().catch(() => {});
    }, 30000);
    if (typeof this._timer.unref === 'function') {
      this._timer.unref();
    }
  }

  stopScheduler() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}

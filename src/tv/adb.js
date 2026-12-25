import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const ADB_KEYS = new Map([
  ['up', 'KEYCODE_DPAD_UP'],
  ['down', 'KEYCODE_DPAD_DOWN'],
  ['left', 'KEYCODE_DPAD_LEFT'],
  ['right', 'KEYCODE_DPAD_RIGHT'],
  ['ok', 'KEYCODE_DPAD_CENTER'],
  ['enter', 'KEYCODE_ENTER'],
  ['back', 'KEYCODE_BACK'],
  ['home', 'KEYCODE_HOME'],
  ['menu', 'KEYCODE_MENU'],
  ['power', 'KEYCODE_POWER'],
  ['sleep', 'KEYCODE_SLEEP'],
  ['wakeup', 'KEYCODE_WAKEUP'],
  ['vol_up', 'KEYCODE_VOLUME_UP'],
  ['vol_down', 'KEYCODE_VOLUME_DOWN'],
  ['mute', 'KEYCODE_VOLUME_MUTE'],
  ['play_pause', 'KEYCODE_MEDIA_PLAY_PAUSE'],
  ['hdmi1', 'KEYCODE_TV_INPUT_HDMI_1'],
  ['hdmi2', 'KEYCODE_TV_INPUT_HDMI_2'],
  ['hdmi3', 'KEYCODE_TV_INPUT_HDMI_3'],
  ['av', 'KEYCODE_TV_INPUT_COMPOSITE_1'],
  ['settings', 'KEYCODE_SETTINGS'],
]);

export const ADB_APPS = new Map([
  ['youtube', 'com.google.android.youtube.tv'],
  ['netflix', 'com.netflix.ninja'],
  ['spotify', 'com.spotify.tv.android'],
  ['prime', 'com.amazon.amazonvideo.livingroom'],
  ['smarttube', 'com.teamsmart.videomanager.tv'],
  ['settings', 'com.android.tv.settings'],
]);

export function sanitizeAdbText(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\s+/g, '%s')
    .replace(/["'`$&|;<>()!]/g, (ch) => `\\${ch}`);
}

export function normalizeInputKey(input) {
  const cleaned = String(input || '').trim().toLowerCase().replace(/\s+/g, '');
  if (cleaned === 'hdmi1' || cleaned === '1') return 'hdmi1';
  if (cleaned === 'hdmi2' || cleaned === '2') return 'hdmi2';
  if (cleaned === 'hdmi3' || cleaned === '3') return 'hdmi3';
  if (cleaned === 'av' || cleaned === 'composite') return 'av';
  return null;
}

export function parseAdbDevices(output, target) {
  const lines = String(output || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('List of devices')) continue;
    const parts = trimmed.split(/\s+/);
    if (parts[0] === target) {
      if (parts[1] === 'device') return 'device';
      if (parts[1] === 'unauthorized') return 'unauthorized';
      if (parts[1] === 'offline') return 'offline';
      return parts[1] || 'disconnected';
    }
  }
  return 'disconnected';
}

export function parseForegroundApp(dumpsysOutput) {
  const text = String(dumpsysOutput || '');
  const match = text.match(/mCurrentFocus=Window\{[^}]*\s+([a-zA-Z0-9._$]+\/[a-zA-Z0-9._$]+)\}/);
  if (match) return match[1];
  const fallback = text.match(/mFocusedApp=ActivityRecord\{[^}]*\s+([a-zA-Z0-9._$]+\/[a-zA-Z0-9._$]+)/);
  return fallback ? fallback[1] : null;
}

export class AdbClient {
  constructor({ ip, port = 5555 } = {}) {
    this.ip = ip;
    this.port = port;
    this.target = `${ip}:${port}`;
    this.lastStatus = 'disconnected';
    this.foregroundApp = null;
    this.displayPower = null;
    this.lastError = null;
  }

  async _run(args, options = {}) {
    return execFileAsync('adb', args, { timeout: 6000, ...options });
  }

  async connect() {
    try {
      const { stdout, stderr } = await this._run(['connect', this.target]);
      const combined = `${stdout || ''} ${stderr || ''}`.trim();
      const status = await this.getStatus();
      if (status.status === 'device') {
        return {
          ok: true,
          status: 'device',
          target: this.target,
          foregroundApp: status.foregroundApp,
          message: `ADB connected to ${this.target}.`,
        };
      }
      if (status.status === 'unauthorized') {
        return {
          ok: false,
          status: 'unauthorized',
          target: this.target,
          message: 'TV is waiting for approval. Check "Always allow from this computer" and press OK on Macy TV.',
        };
      }
      return {
        ok: false,
        status: status.status,
        target: this.target,
        message: combined || `ADB could not connect to ${this.target}.`,
      };
    } catch (err) {
      this.lastStatus = 'disconnected';
      this.lastError = err.message;
      return {
        ok: false,
        status: 'disconnected',
        target: this.target,
        message: `ADB error: ${err.message}`,
      };
    }
  }

  async getStatus({ includeDetails = true } = {}) {
    try {
      const { stdout } = await this._run(['devices'], { timeout: 3500 });
      this.lastStatus = parseAdbDevices(stdout, this.target);
      this.lastError = null;

      if (this.lastStatus === 'device' && includeDetails) {
        try {
          const focusRes = await this._run(['-s', this.target, 'shell', 'dumpsys', 'window'], {
            timeout: 3500,
            maxBuffer: 2 * 1024 * 1024,
          });
          this.foregroundApp = parseForegroundApp(focusRes.stdout);
        } catch {
          // ignore transient dumpsys error
        }
        try {
          const powerRes = await this._run(['-s', this.target, 'shell', 'dumpsys', 'power'], {
            timeout: 3500,
            maxBuffer: 2 * 1024 * 1024,
          });
          const pMatch = String(powerRes.stdout || '').match(/Display Power:\s*state=(\w+)/i);
          this.displayPower = pMatch ? pMatch[1].toUpperCase() : null;
        } catch {
          // ignore transient dumpsys error
        }
      }
    } catch (err) {
      this.lastStatus = 'disconnected';
      this.lastError = err.message;
    }

    return {
      target: this.target,
      status: this.lastStatus,
      connected: this.lastStatus === 'device',
      foregroundApp: this.foregroundApp,
      displayPower: this.displayPower,
      lastError: this.lastError,
    };
  }

  async _requireConnected() {
    const st = await this.getStatus({ includeDetails: false });
    if (st.status !== 'device') {
      const hint =
        st.status === 'unauthorized'
          ? 'Approve "Allow USB debugging?" on Macy TV first.'
          : `ADB not connected to ${this.target}. Enable debugging on TV and click Connect ADB.`;
      return { ok: false, supported: false, fallback: true, status: st.status, message: hint };
    }
    return null;
  }

  async sendKey(keyName) {
    const normalized = String(keyName || '').trim().toLowerCase();
    const keyCode = ADB_KEYS.get(normalized);
    if (!keyCode) {
      return { ok: false, message: `Unknown key: "${keyName}".` };
    }
    const err = await this._requireConnected();
    if (err) return err;
    await this._run(['-s', this.target, 'shell', 'input', 'keyevent', keyCode]);
    return { ok: true, method: 'adb', key: normalized, keyCode, message: `Sent ${normalized} (${keyCode}).` };
  }

  async typeText(text, { submit = false } = {}) {
    const raw = String(text || '').trim();
    if (!raw) return { ok: false, message: 'Text cannot be empty.' };
    const err = await this._requireConnected();
    if (err) return err;
    const escaped = sanitizeAdbText(raw);
    await this._run(['-s', this.target, 'shell', 'input', 'text', escaped]);
    if (submit) {
      await this._run(['-s', this.target, 'shell', 'input', 'keyevent', 'KEYCODE_ENTER']);
    }
    return {
      ok: true,
      method: 'adb',
      text: raw,
      submit: Boolean(submit),
      message: submit ? `Typed "${raw}" and pressed Enter.` : `Typed "${raw}" on TV.`,
    };
  }

  async launchApp(appKeyOrPkg) {
    const key = String(appKeyOrPkg || '').trim().toLowerCase();
    const pkg = ADB_APPS.get(key) || (appKeyOrPkg && /^[a-zA-Z0-9._]+$/.test(appKeyOrPkg) ? appKeyOrPkg : null);
    if (!pkg) {
      return { ok: false, message: `Unknown app: "${appKeyOrPkg}".` };
    }
    const err = await this._requireConnected();
    if (err) return err;
    await this._run([
      '-s',
      this.target,
      'shell',
      'monkey',
      '-p',
      pkg,
      '-c',
      'android.intent.category.LAUNCHER',
      '1',
    ]);
    return { ok: true, method: 'adb', app: key, packageName: pkg, message: `Launched ${key} (${pkg}).` };
  }

  async openUrl(url) {
    const trimmed = String(url || '').trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      return { ok: false, message: 'Only http:// and https:// URLs can be opened on TV.' };
    }
    const err = await this._requireConnected();
    if (err) return err;
    await this._run([
      '-s',
      this.target,
      'shell',
      'am',
      'start',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      trimmed,
    ]);
    return { ok: true, method: 'adb', url: trimmed, message: `Opened ${trimmed} on Macy TV.` };
  }

  async powerOff() {
    return this.sendKey('sleep');
  }

  async wake() {
    return this.sendKey('wakeup');
  }

  async switchInput(input) {
    const key = normalizeInputKey(input);
    if (!key) {
      return { ok: false, supported: false, fallback: true, message: `Unsupported input "${input}". Use HDMI 1, HDMI 2, HDMI 3, or AV.` };
    }
    return this.sendKey(key);
  }

  async screenshot() {
    const err = await this._requireConnected();
    if (err) return { ok: false, ...err };
    const { stdout } = await this._run(
      ['-s', this.target, 'exec-out', 'screencap', '-p'],
      { encoding: 'buffer', maxBuffer: 15 * 1024 * 1024, timeout: 10000 }
    );
    if (!Buffer.isBuffer(stdout) || stdout.length < 8) {
      return { ok: false, message: 'Screenshot returned empty output.' };
    }
    return { ok: true, buffer: stdout, mimeType: 'image/png' };
  }
}

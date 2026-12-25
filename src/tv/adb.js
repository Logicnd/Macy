import { execFile, spawn } from 'node:child_process';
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
  ['media_stop', 'KEYCODE_MEDIA_STOP'],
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
  ['twitch', 'tv.twitch.android.app'],
  ['f1tv', 'com.formulaone.production'],
  ['redbull', 'com.nousguide.android.rbtv'],
  ['browser', 'com.tcl.browser'],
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

export function validatePairArgs(port, code) {
  const numPort = Number(port);
  if (!Number.isInteger(numPort) || numPort < 1 || numPort > 65535) {
    return { ok: false, message: 'Pair port must be a valid number (1-65535).' };
  }
  const cleanCode = String(code || '').trim().replace(/\s+/g, '');
  if (!/^\d{4,8}$/.test(cleanCode)) {
    return { ok: false, message: 'Pair PIN must be 4 to 8 digits.' };
  }
  return { ok: true, port: numPort, code: cleanCode };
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

export function extractPackageName(foregroundApp) {
  if (!foregroundApp || typeof foregroundApp !== 'string') return null;
  const pkg = foregroundApp.split('/')[0].trim();
  return /^[a-zA-Z0-9._]+$/.test(pkg) ? pkg : null;
}

export function parseMediaVolume(output) {
  const match = String(output || '').match(/volume\s+is\s+(\d+)\s+in\s+range\s+\[(\d+)\.\.(\d+)\]/i);
  if (!match) return null;
  const raw = Number(match[1]);
  const min = Number(match[2]);
  const max = Number(match[3]);
  const span = Math.max(1, max - min);
  const percent = Math.max(0, Math.min(100, Math.round(((raw - min) / span) * 100)));
  return { raw, min, max, percent };
}

export function buildYoutubeSearchUrl(query) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(String(query || '').trim())}`;
}

export function parsePackageList(stdout) {
  return String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('package:'))
    .map((line) => line.slice('package:'.length).trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

export function parseProcMemInfo(stdout) {
  const text = String(stdout || '');
  const totalMatch = text.match(/MemTotal:\s+(\d+)\s*kB/i);
  const availMatch = text.match(/MemAvailable:\s+(\d+)\s*kB/i) || text.match(/MemFree:\s+(\d+)\s*kB/i);
  if (!totalMatch) return null;
  const totalKb = Number(totalMatch[1]);
  const freeKb = availMatch ? Number(availMatch[1]) : 0;
  const usedKb = Math.max(0, totalKb - freeKb);
  return {
    totalMb: Math.round(totalKb / 1024),
    usedMb: Math.round(usedKb / 1024),
    freeMb: Math.round(freeKb / 1024),
    percent: totalKb > 0 ? Math.round((usedKb / totalKb) * 100) : 0,
  };
}

export function parseLoadAvg(stdout) {
  const parts = String(stdout || '').trim().split(/\s+/);
  if (parts.length < 3 || parts.slice(0, 3).some((p) => Number.isNaN(Number(p)))) {
    return null;
  }
  return parts.slice(0, 3).join(' ');
}

export function parseMacroSteps(script) {
  const tokens = String(script || '')
    .split(/[;\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const steps = [];
  for (const raw of tokens) {
    const colon = raw.indexOf(':');
    const op = (colon >= 0 ? raw.slice(0, colon) : raw).trim().toLowerCase();
    const arg = colon >= 0 ? raw.slice(colon + 1).trim() : '';

    if (op === 'key' && arg) {
      steps.push({ type: 'key', value: arg.toLowerCase(), raw });
    } else if (op === 'wait' && arg) {
      const ms = Math.max(50, Math.min(5000, Math.round(Number(arg) || 250)));
      steps.push({ type: 'wait', value: ms, raw });
    } else if (op === 'app' && arg) {
      steps.push({ type: 'app', value: arg, raw });
    } else if (op === 'url' && /^https?:\/\//i.test(arg)) {
      steps.push({ type: 'url', value: arg, raw });
    } else if (op === 'type' && arg) {
      steps.push({ type: 'type', value: arg, raw });
    } else if (op === 'bright' && arg !== '') {
      const level = Math.max(0, Math.min(100, Math.round(Number(arg) || 0)));
      steps.push({ type: 'bright', value: level, raw });
    } else if (op === 'vol' && arg !== '') {
      const level = Math.max(0, Math.min(100, Math.round(Number(arg) || 0)));
      steps.push({ type: 'vol', value: level, raw });
    } else if (op === 'kill') {
      steps.push({ type: 'kill', value: arg, raw });
    } else if (op === 'softsleep') {
      steps.push({ type: 'softsleep', value: '', raw });
    }
  }
  return steps;
}

export function parseWmSize(output) {
  const text = String(output || '');
  const override = text.match(/Override\s+size:\s*(\d+)x(\d+)/i);
  const physical = text.match(/Physical\s+size:\s*(\d+)x(\d+)/i);
  const match = override || physical;
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

export function normalizedTapCoords(nx, ny, width = 1920, height = 1080) {
  const cx = Math.max(0, Math.min(1, Number(nx) || 0));
  const cy = Math.max(0, Math.min(1, Number(ny) || 0));
  const w = Math.max(1, Math.round(Number(width) || 1920));
  const h = Math.max(1, Math.round(Number(height) || 1080));
  return {
    x: Math.min(w - 1, Math.round(cx * w)),
    y: Math.min(h - 1, Math.round(cy * h)),
  };
}

export function normalizedSwipeCoords(nx1, ny1, nx2, ny2, width = 1920, height = 1080) {
  const a = normalizedTapCoords(nx1, ny1, width, height);
  const b = normalizedTapCoords(nx2, ny2, width, height);
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

export function parseUiBoundsXml(xml, width = 1920, height = 1080) {
  const nodes = [];
  const text = String(xml || '');
  const tagRegex = /<node\s+([^>]+?)\/?\s*>/gi;
  let match;
  while ((match = tagRegex.exec(text)) !== null) {
    const attrs = match[1];
    const boundsMatch = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!boundsMatch) continue;
    const x1 = Number(boundsMatch[1]);
    const y1 = Number(boundsMatch[2]);
    const x2 = Number(boundsMatch[3]);
    const y2 = Number(boundsMatch[4]);
    const bw = x2 - x1;
    const bh = y2 - y1;
    if (bw < 36 || bh < 24) continue;
    if (bw >= width * 0.95 && bh >= height * 0.95) continue;

    const textMatch = attrs.match(/text="([^"]*)"/i);
    const descMatch = attrs.match(/content-desc="([^"]*)"/i);
    const clickable = /clickable="true"/i.test(attrs);
    const focusable = /focusable="true"/i.test(attrs);
    const label = (textMatch?.[1] || descMatch?.[1] || '').trim();
    if (!label && !clickable && !focusable) continue;
    if (!clickable && !focusable && !label) continue;

    nodes.push({
      label: label || 'UI Control',
      clickable,
      focusable,
      x: Number((x1 / width).toFixed(4)),
      y: Number((y1 / height).toFixed(4)),
      w: Number((bw / width).toFixed(4)),
      h: Number((bh / height).toFixed(4)),
      px: { x1, y1, x2, y2 },
    });
    if (nodes.length >= 30) break;
  }
  return nodes;
}

function pngToJpegBuffer(pngBuf, { width = 960, quality = 6 } = {}) {
  return new Promise((resolve, reject) => {
    const w = Math.max(320, Math.min(1920, Math.round(Number(width) || 960)));
    const q = Math.max(2, Math.min(20, Math.round(Number(quality) || 6)));
    const proc = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'png_pipe',
        '-i',
        'pipe:0',
        '-vf',
        `scale=${w}:-1`,
        '-q:v',
        String(q),
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'ignore'] }
    );
    const chunks = [];
    proc.stdout.on('data', (c) => chunks.push(c));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0 && chunks.length > 0) {
        resolve(Buffer.concat(chunks));
      } else {
        reject(new Error(`ffmpeg exited ${code}`));
      }
    });
    proc.stdin.end(pngBuf);
  });
}

const PROTECTED_PACKAGES = new Set([
  'com.google.android.tvlauncher',
  'com.google.android.apps.tv.launcherx',
  'com.android.systemui',
  'com.android.tv.settings',
]);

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
      const current = await this.getStatus({ includeDetails: true });
      if (current.status === 'device') {
        return {
          ok: true,
          status: 'device',
          target: this.target,
          foregroundApp: current.foregroundApp,
          message: `ADB connected to ${this.target}.`,
        };
      }

      // Clear stale unauthorized/offline session so the TV cleanly re-prompts
      try {
        await this._run(['disconnect', this.target], { timeout: 3000 });
      } catch {
        // ignore if not currently listed
      }

      const { stdout, stderr } = await this._run(['connect', this.target]);
      const combined = `${stdout || ''} ${stderr || ''}`.trim();
      const status = await this.getStatus({ includeDetails: true });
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
          message:
            'Popup sent to Macy TV. Check "Always allow from this computer" and press OK on the TV remote, or use Wireless Debugging Pair PIN below.',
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

  async pair(pairPort, pairCode) {
    const valid = validatePairArgs(pairPort, pairCode);
    if (!valid.ok) {
      return { ok: false, status: this.lastStatus, message: valid.message };
    }
    const pairTarget = `${this.ip}:${valid.port}`;
    try {
      const { stdout, stderr } = await this._run(['pair', pairTarget, valid.code], { timeout: 10000 });
      const combined = `${stdout || ''} ${stderr || ''}`.trim();
      const conn = await this.connect();
      if (conn.ok) {
        return {
          ...conn,
          paired: true,
          message: `Paired via ${pairTarget} and connected to ${this.target}.`,
        };
      }
      return {
        ok: false,
        paired: /successfully paired/i.test(combined),
        status: conn.status,
        target: pairTarget,
        message: combined || conn.message,
      };
    } catch (err) {
      this.lastError = err.message;
      return {
        ok: false,
        paired: false,
        status: this.lastStatus,
        target: pairTarget,
        message: `ADB pair failed: ${err.message}`,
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

  async volumeUp() {
    return this.sendKey('vol_up');
  }

  async volumeDown() {
    return this.sendKey('vol_down');
  }

  async muteToggle() {
    return this.sendKey('mute');
  }

  async playPause() {
    return this.sendKey('play_pause');
  }

  async stopMedia() {
    return this.sendKey('media_stop');
  }

  async getVolume() {
    const err = await this._requireConnected();
    if (err) return err;
    try {
      const { stdout } = await this._run(['-s', this.target, 'shell', 'cmd', 'media_session', 'volume', '--stream', '3', '--get']);
      const parsed = parseMediaVolume(stdout);
      if (!parsed) return { ok: false, message: 'Could not parse TV volume output.' };
      return { ok: true, method: 'adb', ...parsed };
    } catch (e) {
      return { ok: false, message: `ADB getVolume failed: ${e.message}` };
    }
  }

  async setVolume(percent) {
    const err = await this._requireConnected();
    if (err) return err;
    const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    const cur = await this.getVolume().catch(() => null);
    const max = cur && cur.ok ? cur.max : 100;
    const scaled = Math.max(0, Math.min(max, Math.round((clamped / 100) * max)));
    await this._run(['-s', this.target, 'shell', 'cmd', 'media_session', 'volume', '--stream', '3', '--set', String(scaled)]);
    return { ok: true, method: 'adb', volume: clamped, raw: scaled, max, message: `Volume set to ${clamped}% via ADB.` };
  }

  async getBrightness() {
    const err = await this._requireConnected();
    if (err) return err;
    try {
      const { stdout } = await this._run(['-s', this.target, 'shell', 'settings', 'get', 'system', 'screen_brightness']);
      const raw = Number(String(stdout || '').trim());
      if (!Number.isFinite(raw)) return { ok: false, message: 'Brightness unavailable.' };
      const percent = Math.max(0, Math.min(100, Math.round((raw / 255) * 100)));
      return { ok: true, method: 'adb', raw, percent };
    } catch (e) {
      return { ok: false, message: `ADB getBrightness failed: ${e.message}` };
    }
  }

  async setBrightness(percent) {
    const err = await this._requireConnected();
    if (err) return err;
    const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    const raw = Math.round((clamped / 100) * 255);
    await this._run(['-s', this.target, 'shell', 'settings', 'put', 'system', 'screen_brightness', String(raw)]);
    return { ok: true, method: 'adb', brightness: clamped, raw, message: `Brightness set to ${clamped}% (raw ${raw}/255).` };
  }

  async setStayAwake(enabled) {
    const err = await this._requireConnected();
    if (err) return err;
    const value = enabled ? '3' : '0';
    await this._run(['-s', this.target, 'shell', 'settings', 'put', 'global', 'stay_on_while_plugged_in', value]);
    return {
      ok: true,
      method: 'adb',
      stayAwake: Boolean(enabled),
      message: enabled ? 'Stay Awake enabled (stay_on_while_plugged_in=3).' : 'Stay Awake disabled (0).',
    };
  }

  async searchYoutube(query) {
    const q = String(query || '').trim();
    if (!q) return { ok: false, message: 'Search query cannot be empty.' };
    const url = buildYoutubeSearchUrl(q);
    const res = await this.openUrl(url);
    return res.ok ? { ...res, query: q, message: `Opened YouTube search for "${q}".` } : res;
  }

  async forceStopApp(explicitPkg = '') {
    const err = await this._requireConnected();
    if (err) return err;
    let pkg = String(explicitPkg || '').trim();
    if (!pkg) {
      const st = await this.getStatus({ includeDetails: true });
      pkg = extractPackageName(st.foregroundApp);
      if (!pkg) return { ok: false, message: 'Could not detect current foreground app.' };
      if (PROTECTED_PACKAGES.has(pkg)) {
        return { ok: false, message: `Refusing to force-stop protected system app: ${pkg}.` };
      }
    } else if (!/^[a-zA-Z0-9._]+$/.test(pkg)) {
      return { ok: false, message: `Invalid package name: ${pkg}` };
    }
    await this._run(['-s', this.target, 'shell', 'am', 'force-stop', pkg]);
    return { ok: true, method: 'adb', packageName: pkg, message: `Force-stopped ${pkg}.` };
  }

  async softSleep() {
    const err = await this._requireConnected();
    if (err) return err;
    try {
      await this._run(['-s', this.target, 'shell', 'input', 'keyevent', 'KEYCODE_VOLUME_MUTE']);
    } catch {
      // continue to screensaver
    }
    try {
      await this._run(['-s', this.target, 'shell', 'cmd', 'dreams', 'start-dreaming']);
      return { ok: true, method: 'adb', mode: 'ambient', message: 'Muted TV and started Ambient Screensaver (Wi-Fi stays alive).' };
    } catch {
      await this._run(['-s', this.target, 'shell', 'input', 'keyevent', 'KEYCODE_SLEEP']);
      return { ok: true, method: 'adb', mode: 'sleep', message: 'Muted TV and sent KEYCODE_SLEEP (dreams service unavailable).' };
    }
  }

  async reboot() {
    const err = await this._requireConnected();
    if (err) return err;
    await this._run(['-s', this.target, 'reboot'], { timeout: 10000 });
    this.lastStatus = 'disconnected';
    return { ok: true, method: 'adb', message: 'Reboot command sent to Macy TV. Reconnects automatically once booted.' };
  }

  async getTvInfo() {
    const err = await this._requireConnected();
    if (err) return err;
    const safeProp = async (args) => {
      try {
        const { stdout } = await this._run(['-s', this.target, 'shell', ...args], { timeout: 3500 });
        return String(stdout || '').trim() || null;
      } catch {
        return null;
      }
    };
    const [model, androidVersion, uptime, memRaw, loadRaw, vol, bright, st] = await Promise.all([
      safeProp(['getprop', 'ro.product.model']),
      safeProp(['getprop', 'ro.build.version.release']),
      safeProp(['uptime', '-p']),
      safeProp(['cat', '/proc/meminfo']),
      safeProp(['cat', '/proc/loadavg']),
      this.getVolume().catch(() => null),
      this.getBrightness().catch(() => null),
      this.getStatus({ includeDetails: true }),
    ]);
    return {
      ok: true,
      method: 'adb',
      target: this.target,
      model: model || 'Unknown',
      androidVersion: androidVersion || 'Unknown',
      uptime: uptime || 'Unknown',
      memory: parseProcMemInfo(memRaw),
      loadAvg: parseLoadAvg(loadRaw),
      volume: vol?.ok ? vol.percent : null,
      brightness: bright?.ok ? bright.percent : null,
      foregroundApp: st.foregroundApp,
      displayPower: st.displayPower,
    };
  }

  async listPackages({ thirdPartyOnly = true } = {}) {
    const err = await this._requireConnected();
    if (err) return err;
    const args = ['-s', this.target, 'shell', 'pm', 'list', 'packages'];
    if (thirdPartyOnly) args.push('-3');
    try {
      const { stdout } = await this._run(args, { timeout: 8000, maxBuffer: 512 * 1024 });
      const packages = parsePackageList(stdout);
      return { ok: true, method: 'adb', thirdPartyOnly, count: packages.length, packages };
    } catch (e) {
      return { ok: false, message: `pm list packages failed: ${e.message}` };
    }
  }

  async runShell(command) {
    const cmd = String(command || '').trim();
    if (!cmd) return { ok: false, message: 'Shell command cannot be empty.' };
    if (cmd.length > 512) return { ok: false, message: 'Shell command too long (max 512 chars).' };
    const err = await this._requireConnected();
    if (err) return err;
    const started = Date.now();
    try {
      const { stdout, stderr } = await this._run(['-s', this.target, 'shell', cmd], {
        timeout: 6000,
        maxBuffer: 256 * 1024,
      });
      return {
        ok: true,
        method: 'adb',
        command: cmd,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        durationMs: Date.now() - started,
      };
    } catch (e) {
      return {
        ok: false,
        method: 'adb',
        command: cmd,
        stdout: String(e.stdout || ''),
        stderr: String(e.stderr || e.message || ''),
        durationMs: Date.now() - started,
      };
    }
  }

  async getLogcat({ lines = 80, filter = '' } = {}) {
    const err = await this._requireConnected();
    if (err) return err;
    const count = Math.max(10, Math.min(300, Math.round(Number(lines) || 80)));
    try {
      const { stdout } = await this._run(['-s', this.target, 'shell', 'logcat', '-d', '-t', String(count)], {
        timeout: 6000,
        maxBuffer: 512 * 1024,
      });
      const needle = String(filter || '').trim().toLowerCase();
      let list = String(stdout || '').split(/\r?\n/).filter(Boolean);
      if (needle) {
        list = list.filter((line) => line.toLowerCase().includes(needle));
      }
      return { ok: true, method: 'adb', count: list.length, output: list.join('\n') };
    } catch (e) {
      return { ok: false, message: `logcat failed: ${e.message}` };
    }
  }

  async getTopProcesses({ limit = 12 } = {}) {
    const err = await this._requireConnected();
    if (err) return err;
    const max = Math.max(5, Math.min(40, Math.round(Number(limit) || 12)));
    try {
      const { stdout } = await this._run(['-s', this.target, 'shell', 'top', '-b', '-n', '1', '-m', String(max)], {
        timeout: 6000,
        maxBuffer: 256 * 1024,
      });
      return { ok: true, method: 'adb', output: String(stdout || '').trim() };
    } catch {
      try {
        const { stdout } = await this._run(['-s', this.target, 'shell', 'ps', '-A'], {
          timeout: 6000,
          maxBuffer: 256 * 1024,
        });
        const lines = String(stdout || '').split(/\r?\n/).slice(0, max + 1);
        return { ok: true, method: 'adb', output: lines.join('\n').trim() };
      } catch (e) {
        return { ok: false, message: `top/ps failed: ${e.message}` };
      }
    }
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

  async tapNormalized(nx, ny) {
    const err = await this._requireConnected();
    if (err) return err;
    const size = await this._ensureScreenSize();
    const { x, y } = normalizedTapCoords(nx, ny, size.width, size.height);
    await this._run(['-s', this.target, 'shell', 'input', 'tap', String(x), String(y)], { timeout: 4000 });
    return {
      ok: true,
      method: 'adb',
      x,
      y,
      width: size.width,
      height: size.height,
      message: `Tapped Macy TV at (${x}, ${y}).`,
    };
  }

  async _ensureScreenSize() {
    if (!this._screenSize) {
      try {
        const { stdout } = await this._run(['-s', this.target, 'shell', 'wm', 'size'], { timeout: 3500 });
        this._screenSize = parseWmSize(stdout) || { width: 1920, height: 1080 };
      } catch {
        this._screenSize = { width: 1920, height: 1080 };
      }
    }
    return this._screenSize;
  }

  async swipeNormalized(nx1, ny1, nx2, ny2, durationMs = 260) {
    const err = await this._requireConnected();
    if (err) return err;
    const size = await this._ensureScreenSize();
    const { x1, y1, x2, y2 } = normalizedSwipeCoords(nx1, ny1, nx2, ny2, size.width, size.height);
    const dur = Math.max(80, Math.min(1500, Math.round(Number(durationMs) || 260)));
    await this._run(
      ['-s', this.target, 'shell', 'input', 'swipe', String(x1), String(y1), String(x2), String(y2), String(dur)],
      { timeout: 5000 }
    );
    return {
      ok: true,
      method: 'adb',
      x1,
      y1,
      x2,
      y2,
      durationMs: dur,
      width: size.width,
      height: size.height,
      message: `Swiped Macy TV (${x1},${y1}) -> (${x2},${y2}).`,
    };
  }

  async sendNotification({ title = 'MACY', message, tag = 'macy_alert' } = {}) {
    const msg = String(message || '').trim().slice(0, 280);
    if (!msg) return { ok: false, message: 'Notification message cannot be empty.' };
    const cleanTitle = String(title || 'MACY').trim().slice(0, 60) || 'MACY';
    const cleanTag = String(tag || 'macy_alert').replace(/[^a-zA-Z0-9_-]/g, '') || 'macy_alert';
    const err = await this._requireConnected();
    if (err) return err;
    try {
      await this._run(
        ['-s', this.target, 'shell', 'cmd', 'notification', 'post', '-S', 'bigtext', '-t', cleanTitle, cleanTag, msg],
        { timeout: 5000 }
      );
      return {
        ok: true,
        method: 'adb',
        title: cleanTitle,
        message: msg,
        tag: cleanTag,
        detail: `Posted TV popup "${cleanTitle}: ${msg}".`,
      };
    } catch (e) {
      return { ok: false, message: `TV notification failed: ${e.message}` };
    }
  }

  async screenshotJpeg({ width = 960, quality = 6 } = {}) {
    const shot = await this.screenshot();
    if (!shot.ok) return shot;
    try {
      const jpeg = await pngToJpegBuffer(shot.buffer, { width, quality });
      return { ok: true, buffer: jpeg, mimeType: 'image/jpeg' };
    } catch {
      return shot;
    }
  }

  async captureTestLabProfile() {
    const err = await this._requireConnected();
    if (err) return err;

    const safeShell = async (args, timeout = 4500) => {
      try {
        const { stdout } = await this._run(['-s', this.target, 'shell', ...args], {
          timeout,
          maxBuffer: 512 * 1024,
        });
        return String(stdout || '').trim();
      } catch {
        return '';
      }
    };

    const [shot, info, pkgs, device, buildId, densityRaw, sizeRaw, uiXml] = await Promise.all([
      this.screenshotJpeg({ width: 1280, quality: 5 }).catch(() => ({ ok: false })),
      this.getTvInfo().catch(() => ({ ok: false })),
      this.listPackages({ thirdPartyOnly: true }).catch(() => ({ ok: false, packages: [] })),
      safeShell(['getprop', 'ro.product.device']),
      safeShell(['getprop', 'ro.build.display.id']),
      safeShell(['wm', 'density']),
      safeShell(['wm', 'size']),
      safeShell(['uiautomator', 'dump', '/sdcard/macy_ui.xml', '>/dev/null', '2>&1', '&&', 'cat', '/sdcard/macy_ui.xml'], 8000),
    ]);

    const parsedSize = parseWmSize(sizeRaw) || { width: 1920, height: 1080 };
    const densityMatch = densityRaw.match(/(\d{2,4})/);
    const density = densityMatch ? Number(densityMatch[1]) : 320;
    const uiNodes = uiXml ? parseUiBoundsXml(uiXml, parsedSize.width, parsedSize.height) : [];

    return {
      ok: true,
      method: 'adb',
      capturedAt: new Date().toISOString(),
      hardware: {
        manufacturer: 'TCL',
        model: info?.model || 'Smart TV Pro',
        device: device || 'BeyondTV4',
        androidVersion: info?.androidVersion || '11',
        buildId: buildId || 'RP1A.200622.001 release-keys',
        width: parsedSize.width,
        height: parsedSize.height,
        density,
        foregroundApp: info?.foregroundApp || null,
        memory: info?.memory || null,
        loadAvg: info?.loadAvg || null,
      },
      apps: pkgs?.packages || [],
      uiNodes,
      imageBuffer: shot?.ok ? shot.buffer : null,
      imageMime: shot?.ok ? shot.mimeType : null,
    };
  }
}

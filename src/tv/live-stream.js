import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const BOUNDARY = 'macyframe';
const MAX_REMAINDER_BYTES = 4 * 1024 * 1024;
const REMOTE_SERVER_PATH = '/data/local/tmp/scrcpy-server.jar';
const DEFAULT_VIDEO_ENCODER = 'c2.android.avc.encoder';
const SCRCPY_STARTUP_TIMEOUT_MS = 6500;
const IDLE_GRACE_MS = 2000;

/**
 * Generates a positive 31-bit hex scid compatible with scrcpy-server's signed Integer.parseInt(scid, 16).
 */
export function generateScid() {
  const n = crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff;
  return n.toString(16).padStart(8, '0');
}

/**
 * Scans a raw byte buffer for complete JPEG frames (SOI 0xFF 0xD8 .. EOI 0xFF 0xD9).
 * Caps remainder at 4 MB if malformed data arrives without EOI.
 */
export function extractJpegFrames(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const frames = [];
  let cursor = 0;

  while (cursor < buf.length - 1) {
    let soi = -1;
    for (let i = cursor; i < buf.length - 1; i++) {
      if (buf[i] === 0xff && buf[i + 1] === 0xd8) {
        soi = i;
        break;
      }
    }
    if (soi === -1) {
      // Retain a trailing 0xFF in case SOI is split across chunks.
      const keep = buf[buf.length - 1] === 0xff ? buf.subarray(buf.length - 1) : Buffer.alloc(0);
      return { frames, remainder: Buffer.from(keep) };
    }

    let eoi = -1;
    for (let i = soi + 2; i < buf.length - 1; i++) {
      if (buf[i] === 0xff && buf[i + 1] === 0xd9) {
        eoi = i;
        break;
      }
    }
    if (eoi === -1) {
      const rem = buf.subarray(soi);
      return {
        frames,
        remainder: rem.length > MAX_REMAINDER_BYTES ? Buffer.alloc(0) : Buffer.from(rem),
      };
    }

    frames.push(Buffer.from(buf.subarray(soi, eoi + 2)));
    cursor = eoi + 2;
  }

  const tail = cursor < buf.length ? buf.subarray(cursor) : Buffer.alloc(0);
  const keep = tail.length === 1 && tail[0] === 0xff ? Buffer.from(tail) : Buffer.alloc(0);
  return { frames, remainder: keep };
}

function parseScrcpyVersion(output) {
  const firstLine = String(output || '').split(/\r?\n/)[0] || '';
  const m = firstLine.match(/scrcpy\s+([0-9]+(?:\.[0-9]+)*)/i);
  return m ? m[1] : null;
}

/**
 * Locates scrcpy-server jar and parses the matching VERSION_NAME from `scrcpy --version`.
 */
export function findScrcpyServer({ env = process.env } = {}) {
  const candidates = [];
  if (env.SCRCPY_SERVER_PATH) {
    candidates.push(env.SCRCPY_SERVER_PATH);
  }
  candidates.push('C:\\Users\\User\\scoop\\apps\\scrcpy\\current\\scrcpy-server');
  if (env.USERPROFILE) {
    candidates.push(path.join(env.USERPROFILE, 'scoop', 'apps', 'scrcpy', 'current', 'scrcpy-server'));
  }

  try {
    const whereCmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const found = spawnSync(whereCmd, ['scrcpy'], { encoding: 'utf8', timeout: 3000 });
    if (found.status === 0 && found.stdout) {
      const exePath = found.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (exePath) {
        const dir = path.dirname(exePath);
        candidates.push(path.join(dir, 'scrcpy-server'));
        candidates.push(path.resolve(dir, '..', 'apps', 'scrcpy', 'current', 'scrcpy-server'));
      }
    }
  } catch {
    // ignore lookup failure
  }

  let serverPath = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        serverPath = candidate;
        break;
      }
    } catch {
      // keep checking
    }
  }
  if (!serverPath) return null;

  let version = env.SCRCPY_VERSION || null;
  if (!version) {
    const sideBySideExe = path.join(path.dirname(serverPath), process.platform === 'win32' ? 'scrcpy.exe' : 'scrcpy');
    const cmd = fs.existsSync(sideBySideExe) ? sideBySideExe : 'scrcpy';
    try {
      const verRes = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 3000 });
      version = parseScrcpyVersion(`${verRes.stdout || ''}\n${verRes.stderr || ''}`);
    } catch {
      // fallback below
    }
  }
  if (!version) return null;

  return { serverPath, version };
}

/**
 * Builds the `adb` CLI arg array to launch com.genymobile.scrcpy.Server over tunnel_forward.
 */
export function buildScrcpyServerArgs({
  target,
  version,
  scid,
  maxSize = 960,
  maxFps = 15,
  bitRate = 2500000,
  videoEncoder = DEFAULT_VIDEO_ENCODER,
  codecOptions = 'i-frame-interval=1,repeat-previous-frame-after=100000',
}) {
  const safeSize = Math.max(480, Math.min(1920, Math.round(Number(maxSize) || 960)));
  const safeFps = Math.max(1, Math.min(60, Math.round(Number(maxFps) || 15)));
  const safeBitRate = Math.max(500000, Math.min(16000000, Math.round(Number(bitRate) || 2500000)));
  const args = [
    '-s',
    String(target),
    'shell',
    `CLASSPATH=${REMOTE_SERVER_PATH}`,
    'app_process',
    '/',
    'com.genymobile.scrcpy.Server',
    String(version),
    `scid=${scid}`,
    'log_level=info',
    'tunnel_forward=true',
    'audio=false',
    'control=false',
    'raw_stream=true',
    'video_codec=h264',
    `max_size=${safeSize}`,
    `max_fps=${safeFps}`,
    `video_bit_rate=${safeBitRate}`,
  ];
  if (videoEncoder) {
    args.push(`video_encoder=${videoEncoder}`);
  }
  if (codecOptions) {
    args.push(`video_codec_options=${codecOptions}`);
  }
  return args;
}

/**
 * Builds the `ffmpeg` arg array converting raw H.264 Annex-B on stdin to MJPEG frames on stdout.
 */
export function buildH264ToMjpegArgs({ fps = 15, quality = 6 } = {}) {
  const safeFps = Math.max(1, Math.min(60, Math.round(Number(fps) || 15)));
  const safeQuality = Math.max(2, Math.min(20, Math.round(Number(quality) || 6)));
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-fflags',
    'nobuffer',
    '-flags',
    'low_delay',
    '-f',
    'h264',
    '-i',
    'pipe:0',
    '-vf',
    `fps=${safeFps}`,
    '-q:v',
    String(safeQuality),
    '-f',
    'image2pipe',
    '-vcodec',
    'mjpeg',
    '-flush_packets',
    '1',
    'pipe:1',
  ];
}

function getFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function writeMjpegFrame(res, frame) {
  if (res.writableEnded || res.destroyed || res.writableNeedDrain) return false;
  try {
    res.write(`--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
    res.write(frame);
    res.write('\r\n');
    return true;
  } catch {
    return false;
  }
}

export class TvLiveStream {
  constructor({
    tv,
    adbPath = 'adb',
    ffmpegPath = 'ffmpeg',
    scrcpyServerPath = undefined,
    scrcpyVersion = undefined,
    videoEncoder = undefined,
  } = {}) {
    this.tv = tv;
    this.adbPath = adbPath;
    this.ffmpegPath = ffmpegPath;
    this.videoEncoder =
      videoEncoder !== undefined
        ? videoEncoder
        : process.env.SCRCPY_VIDEO_ENCODER || DEFAULT_VIDEO_ENCODER;

    if (scrcpyServerPath && scrcpyVersion) {
      this.scrcpyInfo = { serverPath: scrcpyServerPath, version: scrcpyVersion };
    } else if (scrcpyServerPath === null) {
      this.scrcpyInfo = null;
    } else {
      this.scrcpyInfo = findScrcpyServer();
    }

    this.clients = new Set();
    this.mode = 'idle'; // 'idle' | 'scrcpy-h264' | 'screencap-fallback'
    this.targetFps = 15;
    this.width = 960;
    this.lastFrame = null;
    this.framesSent = 0;
    this.lastError = null;
    this._frameTimestamps = [];

    this._adbProc = null;
    this._ffmpegProc = null;
    this._socket = null;
    this._forwardPort = null;
    this._forwardTarget = null;
    this._fallbackTimer = null;
    this._fallbackBusy = false;
    this._startupTimer = null;
    this._idleTimer = null;
    this._retryTimer = null;
    this._jpegRemainder = Buffer.alloc(0);
    this._generation = 0;
  }

  _recordFrame(frame) {
    this.lastFrame = frame;
    this.framesSent += 1;
    const now = Date.now();
    this._frameTimestamps.push(now);
    const cutoff = now - 3000;
    while (this._frameTimestamps.length > 0 && this._frameTimestamps[0] < cutoff) {
      this._frameTimestamps.shift();
    }
    this._broadcast(frame);
  }

  _computeActualFps() {
    const now = Date.now();
    const cutoff = now - 3000;
    while (this._frameTimestamps.length > 0 && this._frameTimestamps[0] < cutoff) {
      this._frameTimestamps.shift();
    }
    if (this._frameTimestamps.length < 2) {
      return this._frameTimestamps.length;
    }
    const spanSec = Math.max(0.25, (now - this._frameTimestamps[0]) / 1000);
    return Math.round((this._frameTimestamps.length / spanSec) * 10) / 10;
  }

  _broadcast(frame) {
    for (const res of Array.from(this.clients)) {
      if (res.writableEnded || res.destroyed) {
        this.clients.delete(res);
        continue;
      }
      writeMjpegFrame(res, frame);
    }
  }

  getStats() {
    return {
      active: this.mode !== 'idle' && this.clients.size > 0,
      mode: this.mode,
      clients: this.clients.size,
      targetFps: this.targetFps,
      actualFps: this.clients.size > 0 ? this._computeActualFps() : 0,
      width: this.width,
      framesSent: this.framesSent,
      scrcpyAvailable: Boolean(this.scrcpyInfo),
      scrcpyVersion: this.scrcpyInfo ? this.scrcpyInfo.version : null,
      videoEncoder: this.videoEncoder,
      lastError: this.lastError,
    };
  }

  subscribe(res, req, { fps = 15, width = 960 } = {}) {
    const safeFps = Math.max(1, Math.min(30, Number(fps) || 15));
    const safeWidth = Math.max(480, Math.min(1280, Math.round(Number(width) || 960)));

    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Connection: 'keep-alive',
    });

    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }

    this.clients.add(res);

    if (this.lastFrame) {
      writeMjpegFrame(res, this.lastFrame);
    } else if (this.tv && typeof this.tv.screenshotJpeg === 'function') {
      this.tv
        .screenshotJpeg({ width: safeWidth, quality: 6 })
        .then((shot) => {
          if (shot && shot.ok && shot.buffer && this.clients.has(res)) {
            writeMjpegFrame(res, shot.buffer);
          }
        })
        .catch(() => {});
    }

    const shouldRestart =
      this.mode === 'idle' ||
      (this.clients.size === 1 &&
        (Math.abs(safeFps - this.targetFps) >= 3 || Math.abs(safeWidth - this.width) >= 120));

    if (shouldRestart) {
      this.targetFps = safeFps;
      this.width = safeWidth;
      this._startPipeline();
    }

    const onClose = () => {
      this.clients.delete(res);
      if (this.clients.size === 0 && !this._idleTimer) {
        this._idleTimer = setTimeout(() => {
          this._idleTimer = null;
          if (this.clients.size === 0) {
            this.stop();
          }
        }, IDLE_GRACE_MS);
        if (typeof this._idleTimer.unref === 'function') this._idleTimer.unref();
      }
    };

    req.on('close', onClose);
    res.on('close', onClose);
  }

  _clearActiveResources() {
    this._generation += 1;
    if (this._startupTimer) {
      clearTimeout(this._startupTimer);
      this._startupTimer = null;
    }
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    if (this._fallbackTimer) {
      clearInterval(this._fallbackTimer);
      this._fallbackTimer = null;
    }
    this._fallbackBusy = false;

    if (this._socket) {
      try {
        this._socket.destroy();
      } catch {
        // ignore
      }
      this._socket = null;
    }

    if (this._ffmpegProc) {
      try {
        if (this._ffmpegProc.stdin && !this._ffmpegProc.stdin.destroyed) {
          this._ffmpegProc.stdin.end();
        }
        this._ffmpegProc.kill('SIGKILL');
      } catch {
        // ignore
      }
      this._ffmpegProc = null;
    }

    if (this._adbProc) {
      try {
        this._adbProc.kill('SIGKILL');
      } catch {
        // ignore
      }
      this._adbProc = null;
    }

    const port = this._forwardPort;
    const target = this._forwardTarget;
    this._forwardPort = null;
    this._forwardTarget = null;
    if (port && target) {
      execFile(this.adbPath, ['-s', target, 'forward', '--remove', `tcp:${port}`], { timeout: 3000 }, () => {});
    }

    this._jpegRemainder = Buffer.alloc(0);
  }

  _startPipeline() {
    this._clearActiveResources();
    this.lastError = null;
    this._frameTimestamps = [];

    const canScrcpy =
      Boolean(this.scrcpyInfo) &&
      Boolean(this.tv) &&
      !this.tv.mockTv &&
      Boolean(this.tv.adb) &&
      this.tv.adb.lastStatus === 'device';

    if (!canScrcpy) {
      this._startFallback(
        !this.scrcpyInfo
          ? 'scrcpy-server not found'
          : !this.tv || this.tv.mockTv
            ? 'mock TV mode'
            : 'ADB not connected'
      );
      return;
    }

    const gen = this._generation;
    this._startScrcpy(gen).catch((err) => {
      if (gen !== this._generation) return;
      this._startFallback(err && err.message ? err.message : 'scrcpy start failed');
    });
  }

  async _startScrcpy(gen) {
    const target = this.tv.adb.target;
    const scid = generateScid();
    const port = await getFreeLocalPort();
    if (gen !== this._generation) return;

    this.mode = 'scrcpy-h264';
    this._forwardPort = port;
    this._forwardTarget = target;

    // Clear any stale scrcpy-server process on the TV before pushing fresh jar.
    try {
      await execFileAsync(this.adbPath, ['-s', target, 'shell', 'pkill -f scrcpy.Server'], {
        timeout: 3000,
      });
    } catch {
      // pkill exits non-zero when no matching process is running
    }
    if (gen !== this._generation) return;

    await execFileAsync(this.adbPath, ['-s', target, 'push', this.scrcpyInfo.serverPath, REMOTE_SERVER_PATH], {
      timeout: 10000,
    });
    if (gen !== this._generation) return;

    await execFileAsync(
      this.adbPath,
      ['-s', target, 'forward', `tcp:${port}`, `localabstract:scrcpy_${scid}`],
      { timeout: 5000 }
    );
    if (gen !== this._generation) return;

    const serverArgs = buildScrcpyServerArgs({
      target,
      version: this.scrcpyInfo.version,
      scid,
      maxSize: this.width,
      maxFps: this.targetFps,
      bitRate: 2500000,
      videoEncoder: this.videoEncoder,
    });

    const ffArgs = buildH264ToMjpegArgs({ fps: this.targetFps, quality: 6 });
    const ffProc = spawn(this.ffmpegPath, ffArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
    const adbProc = spawn(this.adbPath, serverArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
    this._ffmpegProc = ffProc;
    this._adbProc = adbProc;
    if (ffProc.stdin) {
      ffProc.stdin.on('error', () => {});
    }

    let gotAnyFrame = false;
    let adbErr = '';
    let ffErr = '';

    this._startupTimer = setTimeout(() => {
      if (gen === this._generation && !gotAnyFrame) {
        this._startFallback(
          adbErr.trim() || ffErr.trim() || 'scrcpy-server produced no frames within timeout'
        );
      }
    }, SCRCPY_STARTUP_TIMEOUT_MS);
    if (typeof this._startupTimer.unref === 'function') this._startupTimer.unref();

    ffProc.stdout.on('data', (chunk) => {
      if (gen !== this._generation) return;
      const combined =
        this._jpegRemainder.length > 0 ? Buffer.concat([this._jpegRemainder, chunk]) : chunk;
      const { frames, remainder } = extractJpegFrames(combined);
      this._jpegRemainder = remainder;
      for (const frame of frames) {
        if (!gotAnyFrame) {
          gotAnyFrame = true;
          if (this._startupTimer) {
            clearTimeout(this._startupTimer);
            this._startupTimer = null;
          }
        }
        this._recordFrame(frame);
      }
    });

    ffProc.stderr.on('data', (d) => {
      ffErr = (ffErr + d.toString()).slice(-500);
    });
    ffProc.on('error', (err) => {
      if (gen === this._generation) {
        this._startFallback(`ffmpeg error: ${err.message}`);
      }
    });
    ffProc.on('close', (code) => {
      if (gen === this._generation && this.clients.size > 0 && !gotAnyFrame) {
        this._startFallback(`ffmpeg exited (${code}): ${ffErr.trim()}`);
      }
    });

    adbProc.stderr.on('data', (d) => {
      adbErr = (adbErr + d.toString()).slice(-500);
    });
    adbProc.on('error', (err) => {
      if (gen === this._generation) {
        this._startFallback(`adb error: ${err.message}`);
      }
    });
    adbProc.on('close', (code) => {
      if (gen === this._generation && this.clients.size > 0) {
        this._startFallback(adbErr.trim() || `scrcpy-server exited (${code})`);
      }
    });

    let gotH264 = false;
    const connectSocket = () => {
      if (gen !== this._generation || gotH264) return;
      const sock = net.connect(port, '127.0.0.1');
      this._socket = sock;
      sock.on('data', (data) => {
        if (gen !== this._generation) return;
        gotH264 = true;
        if (ffProc.stdin && !ffProc.stdin.destroyed && ffProc.stdin.writable) {
          ffProc.stdin.write(data);
        }
      });
      sock.on('close', () => {
        if (gen === this._generation && !gotH264 && this.clients.size > 0) {
          this._retryTimer = setTimeout(connectSocket, 250);
          if (typeof this._retryTimer.unref === 'function') this._retryTimer.unref();
        }
      });
      sock.on('error', () => {
        // retry happens on close
      });
    };

    this._retryTimer = setTimeout(connectSocket, 350);
    if (typeof this._retryTimer.unref === 'function') this._retryTimer.unref();
  }

  _startFallback(reason) {
    this._clearActiveResources();
    this.mode = 'screencap-fallback';
    this.lastError = reason || null;
    if (!this.tv || typeof this.tv.screenshotJpeg !== 'function') return;

    const gen = this._generation;
    const fallbackFps = Math.max(0.5, Math.min(2, this.targetFps));
    const intervalMs = Math.round(1000 / fallbackFps);

    const tick = async () => {
      if (gen !== this._generation || this._fallbackBusy || this.clients.size === 0) return;
      this._fallbackBusy = true;
      try {
        const shot = await this.tv.screenshotJpeg({ width: this.width, quality: 6 });
        if (gen === this._generation && shot && shot.ok && shot.buffer) {
          this._recordFrame(shot.buffer);
        }
      } catch {
        // ignore transient capture error
      } finally {
        this._fallbackBusy = false;
      }
    };

    tick();
    this._fallbackTimer = setInterval(tick, intervalMs);
    if (typeof this._fallbackTimer.unref === 'function') this._fallbackTimer.unref();
  }

  stop() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    this._clearActiveResources();
    this.mode = 'idle';
  }
}

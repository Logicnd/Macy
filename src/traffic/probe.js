import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { ROOT_DIR } from '../config.js';
import { assertTargetAllowed } from './shaper.js';

function detectPythonBinary() {
  const candidates =
    process.platform === 'win32'
      ? [
          { bin: 'py', baseArgs: ['-3'] },
          { bin: 'python', baseArgs: [] },
          { bin: 'python3', baseArgs: [] },
        ]
      : [
          { bin: 'python3', baseArgs: [] },
          { bin: 'python', baseArgs: [] },
        ];

  for (const cand of candidates) {
    try {
      const res = spawnSync(cand.bin, [...cand.baseArgs, '--version'], {
        timeout: 2000,
        encoding: 'utf8',
        windowsHide: true,
      });
      const out = `${res.stdout || ''} ${res.stderr || ''}`.trim();
      if (res.status === 0 && /^Python\s+3\./i.test(out)) {
        return { ...cand, version: out.split(/\r?\n/)[0] };
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

function summarizePhase(samples) {
  if (!samples || samples.length === 0) return null;
  const pings = samples.map((s) => s.pingMs).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const jitters = samples.map((s) => s.jitterMs).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const bitrates = samples.map((s) => s.bitrateKbps).filter((v) => typeof v === 'number' && Number.isFinite(v));

  const avg = (arr) =>
    arr.length > 0 ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;

  return {
    count: samples.length,
    avgPingMs: avg(pings),
    avgJitterMs: avg(jitters),
    avgBitrateKbps: avg(bitrates),
  };
}

export class TvProbeSidecar extends EventEmitter {
  constructor(config, { scriptPath = path.join(ROOT_DIR, 'scripts', 'tv_probe.py'), maxSamples = 60, intervalSec = 2.0 } = {}) {
    super();
    this.config = config;
    this.scriptPath = scriptPath;
    this.maxSamples = maxSamples;
    this.intervalSec = intervalSec;
    this.getBitrateFn = () => 0;

    const checked = assertTargetAllowed(
      { targetIp: config.tvIp, targetMac: config.tvMac },
      { tvIp: config.tvIp, tvMac: config.tvMac }
    );
    this.targetIp = checked.ip;

    this.phase = 'before';
    this.samples = [];
    this.proc = null;
    this.pythonInfo = null;
    this.available = false;
    this.reason = 'Not started.';
    this._fallbackTimer = null;
  }

  setBitrateProvider(fn) {
    if (typeof fn === 'function') {
      this.getBitrateFn = fn;
    }
  }

  notifyPhase(nextPhase) {
    if (['before', 'during', 'after'].includes(nextPhase)) {
      this.phase = nextPhase;
    }
  }

  start() {
    if (this.proc || this._fallbackTimer) return;

    if (this.config.mockTv) {
      // Deterministic mock probe samples in MOCK_TV mode if Python isn't needed or for instant local demo
      const py = fs.existsSync(this.scriptPath) ? detectPythonBinary() : null;
      this.pythonInfo = py;
      this.available = Boolean(py);
      this.reason = py
        ? `${py.version} sidecar ready (MOCK_TV synthetic RTT + live MACY stream bitrate)`
        : 'Python 3 not found (graceful fallback: recording live MACY stream bitrate only).';
      this._startMockOrBitrateLoop(true);
      return;
    }

    if (!fs.existsSync(this.scriptPath)) {
      this.available = false;
      this.reason = 'scripts/tv_probe.py not present (graceful fallback: stream bitrate only).';
      this._startMockOrBitrateLoop(false);
      return;
    }

    const py = detectPythonBinary();
    if (!py) {
      this.available = false;
      this.reason = 'Python 3 not installed on host (graceful fallback: stream bitrate only).';
      this._startMockOrBitrateLoop(false);
      return;
    }

    this.pythonInfo = py;
    this.available = true;
    this.reason = `${py.version} sidecar active (${path.basename(this.scriptPath)} -> ${this.targetIp})`;

    const args = [...py.baseArgs, this.scriptPath, '--ip', this.targetIp, '--interval', String(this.intervalSec)];
    const child = spawn(py.bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = child;

    let stdoutBuf = '';
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let nl;
      while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          this._pushSample({
            ts: parsed.ts || Date.now(),
            phase: this.phase,
            reachable: Boolean(parsed.reachable),
            pingMs: typeof parsed.pingMs === 'number' ? parsed.pingMs : null,
            jitterMs: typeof parsed.jitterMs === 'number' ? parsed.jitterMs : null,
            bitrateKbps: this.getBitrateFn(),
            method: parsed.method || 'python',
          });
        } catch {
          // ignore malformed line
        }
      }
    });

    child.on('error', (err) => {
      this.available = false;
      this.reason = `Python sidecar failed (${err.message}); graceful fallback to stream bitrate.`;
      this.proc = null;
      this._startMockOrBitrateLoop(false);
    });

    child.on('close', () => {
      this.proc = null;
    });
  }

  _startMockOrBitrateLoop(syntheticPing) {
    if (this._fallbackTimer) return;
    let prevPing = 6.5;
    this._fallbackTimer = setInterval(() => {
      let pingMs = null;
      let jitterMs = null;
      if (syntheticPing) {
        const base = this.phase === 'during' ? 14.0 : 6.2;
        pingMs = Math.round((base + (Math.random() * 2.4 - 1.2)) * 10) / 10;
        jitterMs = Math.round(Math.abs(pingMs - prevPing) * 10) / 10;
        prevPing = pingMs;
      }
      this._pushSample({
        ts: Date.now(),
        phase: this.phase,
        reachable: syntheticPing ? true : null,
        pingMs,
        jitterMs,
        bitrateKbps: this.getBitrateFn(),
        method: syntheticPing ? 'mock-sidecar' : 'node-bitrate-fallback',
      });
    }, Math.round(this.intervalSec * 1000));
    if (typeof this._fallbackTimer.unref === 'function') {
      this._fallbackTimer.unref();
    }
  }

  _pushSample(sample) {
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) {
      this.samples = this.samples.slice(-this.maxSamples);
    }
    this.emit('sample', sample);
  }

  getStatus(currentBitrateKbps = 0) {
    const beforeSamples = this.samples.filter((s) => s.phase === 'before');
    const duringSamples = this.samples.filter((s) => s.phase === 'during');
    const afterSamples = this.samples.filter((s) => s.phase === 'after');
    const latest = this.samples.length > 0 ? this.samples[this.samples.length - 1] : null;

    return {
      available: this.available,
      pythonVersion: this.pythonInfo?.version || null,
      reason: this.reason,
      phase: this.phase,
      targetIp: this.targetIp,
      latest: latest || {
        ts: Date.now(),
        phase: this.phase,
        pingMs: null,
        jitterMs: null,
        bitrateKbps: currentBitrateKbps,
      },
      summary: {
        before: summarizePhase(beforeSamples),
        during: summarizePhase(duringSamples),
        after: summarizePhase(afterSamples),
      },
      samples: this.samples.slice(-45),
    };
  }

  stop() {
    if (this._fallbackTimer) {
      clearInterval(this._fallbackTimer);
      this._fallbackTimer = null;
    }
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
  }
}

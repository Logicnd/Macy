import { EventEmitter } from 'node:events';
import { Transform } from 'node:stream';
import { normalizeIp } from '../auth/pairing.js';

export const MIN_RATE_BPS = 128_000; // Hard safety floor: never below 128 kbps
export const DEFAULT_AUTO_OFF_MS = 10 * 60 * 1000; // 10 minutes
export const DEFAULT_SLICE_BYTES = 4096;

export const LAG_PRESETS = Object.freeze({
  mild: Object.freeze({
    id: 'mild',
    label: 'Mild',
    rateBps: 5_000_000,
    rateLabel: '5 Mbps',
    delayMs: 50,
    jitterMs: 12,
    lossRate: 0,
    lossStallMs: 0,
    description: '5 Mbps, +50ms latency',
  }),
  heavy: Object.freeze({
    id: 'heavy',
    label: 'Heavy',
    rateBps: 1_000_000,
    rateLabel: '1 Mbps',
    delayMs: 200,
    jitterMs: 35,
    lossRate: 0,
    lossStallMs: 0,
    description: '1 Mbps, +200ms latency',
  }),
  clog: Object.freeze({
    id: 'clog',
    label: 'Clog',
    rateBps: 256_000,
    rateLabel: '256 kbps',
    delayMs: 500,
    jitterMs: 80,
    lossRate: 0.05,
    lossStallMs: 650,
    description: '256 kbps, +500ms latency, 5% loss simulation (MACY streams only)',
  }),
});

export function normalizeMac(rawMac) {
  const cleaned = String(rawMac || '')
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '');
  if (cleaned.length !== 12) {
    return String(rawMac || '').trim().toLowerCase();
  }
  return cleaned.match(/.{1,2}/g).join(':');
}

export function clampRateBps(rateBps) {
  const num = Number(rateBps);
  if (!Number.isFinite(num) || num <= 0) {
    return MIN_RATE_BPS;
  }
  return Math.max(MIN_RATE_BPS, Math.round(num));
}

export function parseLagPreset(rawPreset) {
  const key = String(rawPreset ?? 'mild').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(LAG_PRESETS, key)) {
    throw new Error(`Invalid lag preset "${rawPreset}". Valid presets: mild, heavy, clog.`);
  }
  const preset = LAG_PRESETS[key];
  return {
    ...preset,
    rateBps: clampRateBps(preset.rateBps),
  };
}

export function assertTargetAllowed(candidate = {}, allowed = {}) {
  const allowedIp = normalizeIp(allowed.tvIp || '192.168.1.244');
  const allowedMac = normalizeMac(allowed.tvMac || '4c:6b:b8:e6:2c:75');

  if (!allowedIp || !allowedMac) {
    throw new Error('Target guard misconfigured: missing TV IP or MAC.');
  }

  const reqIp = candidate.targetIp !== undefined && candidate.targetIp !== null && candidate.targetIp !== ''
    ? normalizeIp(candidate.targetIp)
    : allowedIp;
  const reqMac = candidate.targetMac !== undefined && candidate.targetMac !== null && candidate.targetMac !== ''
    ? normalizeMac(candidate.targetMac)
    : allowedMac;

  if (reqIp !== allowedIp) {
    const err = new Error(`Target guard refused IP "${reqIp}". Lag Switch is hard-locked to Macy TV (${allowedIp} / ${allowedMac}) only.`);
    err.code = 'TARGET_FORBIDDEN';
    throw err;
  }
  if (reqMac !== allowedMac) {
    const err = new Error(`Target guard refused MAC "${reqMac}". Lag Switch is hard-locked to Macy TV (${allowedIp} / ${allowedMac}) only.`);
    err.code = 'TARGET_FORBIDDEN';
    throw err;
  }

  return { ip: allowedIp, mac: allowedMac };
}

export class TokenBucket {
  constructor({ rateBps = 1_000_000, burstMs = 250, nowFn = () => Date.now() } = {}) {
    this.nowFn = nowFn;
    this.burstMs = Math.max(50, Number(burstMs) || 250);
    this.setRateBps(rateBps);
    this.tokensBytes = this.capacityBytes;
    this.lastRefillMs = this.nowFn();
  }

  setRateBps(rateBps) {
    this.rateBps = clampRateBps(rateBps);
    this.bytesPerSec = this.rateBps / 8;
    this.capacityBytes = Math.max(1024, Math.ceil((this.bytesPerSec * this.burstMs) / 1000));
    if (this.tokensBytes === undefined || this.tokensBytes > this.capacityBytes) {
      this.tokensBytes = this.capacityBytes;
    }
  }

  refill(nowMs = this.nowFn()) {
    const elapsedMs = Math.max(0, nowMs - this.lastRefillMs);
    if (elapsedMs > 0) {
      const added = (elapsedMs / 1000) * this.bytesPerSec;
      this.tokensBytes = Math.min(this.capacityBytes, this.tokensBytes + added);
      this.lastRefillMs = nowMs;
    }
    return this.tokensBytes;
  }

  consume(bytes, nowMs = this.nowFn()) {
    const need = Math.max(0, Number(bytes) || 0);
    this.refill(nowMs);
    if (this.tokensBytes >= need) {
      this.tokensBytes -= need;
      return 0;
    }
    const deficit = need - this.tokensBytes;
    this.tokensBytes = 0;
    const waitMs = Math.ceil((deficit / this.bytesPerSec) * 1000);
    this.lastRefillMs = nowMs + waitMs;
    return waitMs;
  }
}

export function createShapedStream({
  getProfile,
  bucket = null,
  sliceBytes = DEFAULT_SLICE_BYTES,
  dropChunkMode = false,
  randomFn = Math.random,
  onBytes = null,
  onClose = null,
} = {}) {
  const maxSlice = Math.max(256, Number(sliceBytes) || DEFAULT_SLICE_BYTES);
  let closed = false;
  let initialDelayApplied = false;
  let activeTimer = null;

  const sleep = (ms) =>
    new Promise((resolve) => {
      if (closed || ms <= 0) {
        resolve();
        return;
      }
      activeTimer = setTimeout(() => {
        activeTimer = null;
        resolve();
      }, ms);
    });

  const stream = new Transform({
    async transform(chunk, _enc, callback) {
      try {
        let offset = 0;
        while (offset < chunk.length && !closed) {
          const end = Math.min(chunk.length, offset + maxSlice);
          const slice = chunk.subarray(offset, end);
          offset = end;

          const profile = typeof getProfile === 'function' ? getProfile() : null;
          if (!profile || !profile.enabled) {
            initialDelayApplied = false;
            if (onBytes) onBytes(slice.length, { shaped: false, lostSimulated: false });
            this.push(slice);
            continue;
          }

          let waitMs = 0;
          if (!initialDelayApplied) {
            initialDelayApplied = true;
            waitMs += Math.max(0, Number(profile.delayMs) || 0);
          }

          if (profile.jitterMs > 0) {
            const jitter = Math.round((randomFn() * 2 - 1) * profile.jitterMs);
            if (jitter > 0) waitMs += jitter;
          }

          const activeBucket = profile.bucket || bucket;
          if (activeBucket) {
            waitMs += activeBucket.consume(slice.length);
          }

          let lostSimulated = false;
          if (profile.lossRate > 0 && randomFn() < profile.lossRate) {
            lostSimulated = true;
            if (dropChunkMode) {
              if (waitMs > 0) await sleep(waitMs);
              if (onBytes) onBytes(0, { shaped: true, lostSimulated: true, droppedBytes: slice.length });
              continue;
            }
            // TCP/HTTP range-safe packet loss simulation: induce retransmit RTO stall
            waitMs += Math.max(150, Number(profile.lossStallMs) || 650);
          }

          if (waitMs > 0) {
            await sleep(waitMs);
          }
          if (closed) break;

          if (onBytes) onBytes(slice.length, { shaped: true, lostSimulated });
          this.push(slice);
        }
        callback();
      } catch (err) {
        callback(err);
      }
    },
    flush(callback) {
      cleanup();
      callback();
    },
  });

  function cleanup() {
    if (closed) return;
    closed = true;
    if (activeTimer) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    if (onClose) onClose();
  }

  stream.on('close', cleanup);
  stream.on('error', cleanup);
  return stream;
}

export class TrafficShaperService extends EventEmitter {
  constructor(config, store, { routerQos = null, probe = null, autoOffMs = DEFAULT_AUTO_OFF_MS, nowFn = () => Date.now() } = {}) {
    super();
    this.config = config;
    this.store = store;
    this.routerQos = routerQos;
    this.probe = probe;
    this.autoOffMs = Math.max(1000, Number(autoOffMs) || DEFAULT_AUTO_OFF_MS);
    this.nowFn = nowFn;

    this.target = {
      name: config.tvName || 'Macy TV',
      ip: normalizeIp(config.tvIp || '192.168.1.244'),
      mac: normalizeMac(config.tvMac || '4c:6b:b8:e6:2c:75'),
    };

    // Kill-switch on startup: always boot with Lag Switch OFF
    this.enabled = false;
    this.presetId = 'mild';
    this.preset = parseLagPreset('mild');
    this.bucket = new TokenBucket({ rateBps: this.preset.rateBps, nowFn: this.nowFn });
    this.enabledAt = null;
    this.expiresAt = null;
    this._autoOffTimer = null;

    this.activeStreams = 0;
    this.stats = {
      shapedBytes: 0,
      passthroughBytes: 0,
      simulatedLossEvents: 0,
      shapedRequests: 0,
    };

    // Rolling throughput window (last 10 seconds in 1-sec buckets)
    this._byteBuckets = new Map();

    const persisted = this.store ? this.store.readJson('traffic', null) : null;
    this.auditLog = Array.isArray(persisted?.auditLog) ? persisted.auditLog.slice(-100) : [];

    if (persisted?.activeOnShutdown) {
      this._recordAudit('restart_killswitch', {
        enabled: false,
        preset: persisted.lastPreset || 'mild',
        actorIp: 'server',
        reason: 'Server restart kill-switch restored normal traffic immediately.',
      });
    } else {
      this._persist();
    }

    if (this.routerQos && this.routerQos.isConfigured()) {
      this.routerQos.clearLimit(this.target).catch(() => {});
    }
  }

  _persist() {
    if (!this.store) return;
    this.store.writeJson('traffic', {
      target: this.target,
      activeOnShutdown: this.enabled,
      lastPreset: this.presetId,
      updatedAt: new Date(this.nowFn()).toISOString(),
      stats: this.stats,
      auditLog: this.auditLog.slice(-100),
    });
  }

  _recordAudit(action, details = {}) {
    const entry = {
      timestamp: new Date(this.nowFn()).toISOString(),
      action,
      enabled: this.enabled,
      preset: details.preset || this.presetId,
      rateBps: this.enabled ? this.preset.rateBps : null,
      targetIp: this.target.ip,
      targetMac: this.target.mac,
      actorIp: details.actorIp || 'local',
      routerQosApplied: Boolean(details.routerQosApplied),
      reason: details.reason || '',
    };
    this.auditLog.push(entry);
    if (this.auditLog.length > 100) {
      this.auditLog = this.auditLog.slice(-100);
    }
    this._persist();
    return entry;
  }

  _clearAutoOffTimer() {
    if (this._autoOffTimer) {
      clearTimeout(this._autoOffTimer);
      this._autoOffTimer = null;
    }
  }

  _recordThroughputBytes(bytes) {
    if (bytes <= 0) return;
    const sec = Math.floor(this.nowFn() / 1000);
    this._byteBuckets.set(sec, (this._byteBuckets.get(sec) || 0) + bytes);
    const cutoff = sec - 15;
    for (const key of this._byteBuckets.keys()) {
      if (key < cutoff) this._byteBuckets.delete(key);
    }
  }

  getCurrentBitrateKbps() {
    const nowSec = Math.floor(this.nowFn() / 1000);
    let totalBytes = 0;
    const windowSec = 3;
    for (let s = nowSec - windowSec + 1; s <= nowSec; s += 1) {
      totalBytes += this._byteBuckets.get(s) || 0;
    }
    return Math.round(((totalBytes * 8) / windowSec / 1000) * 10) / 10;
  }

  isTvClient(rawIp) {
    const ip = normalizeIp(rawIp || '');
    return Boolean(ip) && ip === this.target.ip;
  }

  isTargetMatch(candidate = {}) {
    try {
      assertTargetAllowed(candidate, { tvIp: this.target.ip, tvMac: this.target.mac });
      return true;
    } catch {
      return false;
    }
  }

  async setLag({ enabled, preset, targetIp, targetMac, actorIp = 'local', reason = '' } = {}) {
    assertTargetAllowed(
      { targetIp, targetMac },
      { tvIp: this.target.ip, tvMac: this.target.mac }
    );

    const nextPreset = preset !== undefined ? parseLagPreset(preset) : this.preset;
    const nextEnabled = Boolean(enabled);

    this.presetId = nextPreset.id;
    this.preset = nextPreset;
    this.bucket.setRateBps(nextPreset.rateBps);
    this._clearAutoOffTimer();

    let routerResult = this.routerQos
      ? this.routerQos.getStatus()
      : {
          configured: false,
          supported: false,
          active: false,
          message: 'Router QoS API not configured in .env; shaping applies only to MACY-served streams.',
        };

    if (nextEnabled) {
      const now = this.nowFn();
      const wasEnabled = this.enabled;
      this.enabled = true;
      this.enabledAt = new Date(now).toISOString();
      this.expiresAt = new Date(now + this.autoOffMs).toISOString();

      this._autoOffTimer = setTimeout(() => {
        this.setLag({
          enabled: false,
          preset: this.presetId,
          actorIp: 'auto-off-timer',
          reason: `Auto-off safety timer expired (${Math.round(this.autoOffMs / 60000)}m).`,
        }).catch(() => {});
      }, this.autoOffMs);
      if (typeof this._autoOffTimer.unref === 'function') {
        this._autoOffTimer.unref();
      }

      if (this.routerQos) {
        routerResult = await this.routerQos.applyLimit(this.target, this.preset);
      }
      if (this.probe) {
        this.probe.notifyPhase('during');
      }

      this._recordAudit(wasEnabled ? 'lag_preset_change' : 'lag_on', {
        preset: this.presetId,
        actorIp,
        routerQosApplied: Boolean(routerResult?.active),
        reason: reason || `Enabled ${this.preset.label} (${this.preset.description})`,
      });
    } else {
      const wasEnabled = this.enabled;
      this.enabled = false;
      this.enabledAt = null;
      this.expiresAt = null;

      if (this.routerQos) {
        routerResult = await this.routerQos.clearLimit(this.target);
      }
      if (this.probe && wasEnabled) {
        this.probe.notifyPhase('after');
      }

      this._recordAudit(actorIp === 'auto-off-timer' ? 'lag_auto_off' : 'lag_off', {
        preset: this.presetId,
        actorIp,
        routerQosApplied: false,
        reason: reason || 'Lag Switch disabled; normal stream speed restored.',
      });
    }

    const status = this.getStatus();
    this.emit('change', status);
    return status;
  }

  pipeMediaStream(req, sourceStream, res, { dropChunkMode = false } = {}) {
    const clientIp = normalizeIp(req?.socket?.remoteAddress || '');
    const isTv = this.isTvClient(clientIp);

    if (!isTv) {
      // Hard safety boundary: never shape or touch non-TV devices on the LAN
      sourceStream.on('data', (chunk) => {
        this.stats.passthroughBytes += chunk.length;
      });
      sourceStream.pipe(res);
      return sourceStream;
    }

    this.activeStreams += 1;
    if (this.enabled) {
      this.stats.shapedRequests += 1;
    }

    let closed = false;
    const onDone = () => {
      if (closed) return;
      closed = true;
      this.activeStreams = Math.max(0, this.activeStreams - 1);
    };

    const shaper = createShapedStream({
      bucket: this.bucket,
      dropChunkMode,
      getProfile: () => ({
        enabled: this.enabled,
        rateBps: this.preset.rateBps,
        delayMs: this.preset.delayMs,
        jitterMs: this.preset.jitterMs,
        lossRate: this.preset.lossRate,
        lossStallMs: this.preset.lossStallMs,
        bucket: this.bucket,
      }),
      onBytes: (bytes, meta) => {
        if (bytes > 0) {
          this._recordThroughputBytes(bytes);
          if (meta.shaped) this.stats.shapedBytes += bytes;
          else this.stats.passthroughBytes += bytes;
        }
        if (meta.lostSimulated) {
          this.stats.simulatedLossEvents += 1;
        }
      },
      onClose: onDone,
    });

    req.on('close', () => {
      onDone();
      shaper.destroy();
      if (typeof sourceStream.destroy === 'function') sourceStream.destroy();
    });
    res.on('close', onDone);
    sourceStream.on('error', () => {
      onDone();
      shaper.destroy();
    });

    sourceStream.pipe(shaper).pipe(res);
    return shaper;
  }

  getStatus() {
    const now = this.nowFn();
    const expMs = this.expiresAt ? Date.parse(this.expiresAt) : 0;
    const remainingSec = this.enabled && expMs > now ? Math.max(0, Math.ceil((expMs - now) / 1000)) : 0;
    const routerStatus = this.routerQos
      ? this.routerQos.getStatus()
      : {
          configured: false,
          supported: false,
          active: false,
          provider: 'none',
          message:
            'Router QoS API not configured in .env; shaping applies only to MACY-served streams (direct TV cloud apps bypass MACY).',
        };
    const probeStatus = this.probe
      ? this.probe.getStatus(this.getCurrentBitrateKbps())
      : {
          available: false,
          reason: 'Telemetry probe not attached.',
          samples: [],
          summary: { before: null, during: null, after: null },
        };

    return {
      ok: true,
      enabled: this.enabled,
      preset: this.presetId,
      presetDetail: this.preset,
      presets: Object.values(LAG_PRESETS),
      minRateBps: MIN_RATE_BPS,
      autoOffSec: Math.round(this.autoOffMs / 1000),
      enabledAt: this.enabledAt,
      expiresAt: this.expiresAt,
      remainingSec,
      target: this.target,
      activeTvStreams: this.activeStreams,
      currentBitrateKbps: this.getCurrentBitrateKbps(),
      stats: { ...this.stats },
      shapingScope: {
        macyStreamsLive: true,
        routerQosLive: Boolean(routerStatus.active),
        summary: routerStatus.active
          ? `LIVE shaping MACY streams + Router QoS per-MAC rule on ${this.target.mac}.`
          : `LIVE shaping MACY-served streams to ${this.target.ip} (/media/stream, /media/transcode, /media/proxy). Direct TV internet apps are unaffected (Router QoS fallback: ${routerStatus.message})`,
      },
      routerQos: routerStatus,
      probe: probeStatus,
      auditLog: this.auditLog.slice(-15).reverse(),
    };
  }

  async destroy() {
    this._clearAutoOffTimer();
    const wasEnabled = this.enabled;
    this.enabled = false;
    this.enabledAt = null;
    this.expiresAt = null;
    if (wasEnabled && this.routerQos && this.routerQos.isConfigured()) {
      await this.routerQos.clearLimit(this.target).catch(() => {});
    }
    this._persist();
  }
}

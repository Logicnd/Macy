import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import {
  MIN_RATE_BPS,
  TokenBucket,
  clampRateBps,
  normalizeMac,
  parseLagPreset,
  assertTargetAllowed,
  createShapedStream,
  TrafficShaperService,
} from '../src/traffic/shaper.js';
import { RouterQosAdapter } from '../src/traffic/router-qos.js';

function createMemoryStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    readJson(name, fallback) {
      return map.has(name) ? JSON.parse(JSON.stringify(map.get(name))) : fallback;
    },
    writeJson(name, data) {
      map.set(name, JSON.parse(JSON.stringify(data)));
      return data;
    },
  };
}

test('preset parsing returns Mild, Heavy, Clog specs and rejects invalid presets', () => {
  const mild = parseLagPreset('mild');
  assert.equal(mild.id, 'mild');
  assert.equal(mild.rateBps, 5_000_000);
  assert.equal(mild.delayMs, 50);
  assert.equal(mild.lossRate, 0);

  const heavy = parseLagPreset('HEAVY');
  assert.equal(heavy.id, 'heavy');
  assert.equal(heavy.rateBps, 1_000_000);
  assert.equal(heavy.delayMs, 200);
  assert.equal(heavy.lossRate, 0);

  const clog = parseLagPreset('clog');
  assert.equal(clog.id, 'clog');
  assert.equal(clog.rateBps, 256_000);
  assert.equal(clog.delayMs, 500);
  assert.equal(clog.lossRate, 0.05);

  assert.throws(() => parseLagPreset('nuclear'), /Invalid lag preset/);
  assert.throws(() => parseLagPreset('zero'), /Invalid lag preset/);
});

test('token bucket enforces rate limit and never drops below 128 kbps safety floor', () => {
  assert.equal(MIN_RATE_BPS, 128_000);
  assert.equal(clampRateBps(0), 128_000);
  assert.equal(clampRateBps(-500), 128_000);
  assert.equal(clampRateBps(32_000), 128_000);
  assert.equal(clampRateBps(256_000), 256_000);

  let fakeNow = 10_000;
  // Attempt to construct below 128 kbps -> clamped to 128_000 bps (16,000 bytes/sec)
  const bucket = new TokenBucket({
    rateBps: 10_000,
    burstMs: 250,
    nowFn: () => fakeNow,
  });

  assert.equal(bucket.rateBps, 128_000);
  assert.equal(bucket.bytesPerSec, 16_000);
  assert.equal(bucket.capacityBytes, 4000); // 16,000 * 0.25s

  // First 4000 bytes consume burst immediately with 0ms wait
  assert.equal(bucket.consume(4000), 0);

  // Next 8000 bytes at 16,000 B/s require 500ms wait
  const wait1 = bucket.consume(8000);
  assert.equal(wait1, 500);

  // Advance clock past scheduled refill + another 250ms
  fakeNow += 750;
  assert.equal(bucket.refill(), 4000);
  assert.equal(bucket.consume(2000), 0);
});

test('target guard allows only Macy TV (192.168.1.244 / 4c:6b:b8:e6:2c:75) and refuses all others', () => {
  const allowed = { tvIp: '192.168.1.244', tvMac: '4c:6b:b8:e6:2c:75' };

  assert.equal(normalizeMac('4C-6B-B8-E6-2C-75'), '4c:6b:b8:e6:2c:75');

  const okDefault = assertTargetAllowed({}, allowed);
  assert.deepEqual(okDefault, { ip: '192.168.1.244', mac: '4c:6b:b8:e6:2c:75' });

  const okExplicit = assertTargetAllowed(
    { targetIp: '::ffff:192.168.1.244', targetMac: '4C-6B-B8-E6-2C-75' },
    allowed
  );
  assert.deepEqual(okExplicit, { ip: '192.168.1.244', mac: '4c:6b:b8:e6:2c:75' });

  assert.throws(
    () => assertTargetAllowed({ targetIp: '192.168.1.1' }, allowed),
    (err) => err.code === 'TARGET_FORBIDDEN'
  );
  assert.throws(
    () => assertTargetAllowed({ targetIp: '192.168.1.50' }, allowed),
    (err) => err.code === 'TARGET_FORBIDDEN'
  );
  assert.throws(
    () => assertTargetAllowed({ targetMac: 'aa:bb:cc:dd:ee:ff' }, allowed),
    (err) => err.code === 'TARGET_FORBIDDEN'
  );
});

test('TrafficShaperService auto-off timer, audit log, restart kill-switch, and target guard', async () => {
  const store = createMemoryStore({
    traffic: {
      activeOnShutdown: true,
      lastPreset: 'heavy',
      auditLog: [],
    },
  });

  const config = {
    tvName: 'Macy TV',
    tvIp: '192.168.1.244',
    tvMac: '4c:6b:b8:e6:2c:75',
  };

  const routerQos = new RouterQosAdapter(config);
  const shaper = new TrafficShaperService(config, store, {
    routerQos,
    autoOffMs: 80, // Note: constructor min is 1000ms unless overridden; test 1100ms below
  });

  // Kill-switch on startup always boots OFF and logs restart_killswitch
  assert.equal(shaper.getStatus().enabled, false);
  assert.equal(shaper.auditLog[0].action, 'restart_killswitch');

  // Rejects non-TV target via setLag
  await assert.rejects(
    () => shaper.setLag({ enabled: true, preset: 'mild', targetIp: '192.168.1.99' }),
    (err) => err.code === 'TARGET_FORBIDDEN'
  );
  await assert.rejects(
    () => shaper.setLag({ enabled: true, preset: 'mild', targetMac: '11:22:33:44:55:66' }),
    (err) => err.code === 'TARGET_FORBIDDEN'
  );

  // Use 1000ms auto-off to verify server-side auto-off timer fires automatically
  const fastShaper = new TrafficShaperService(config, store, {
    routerQos,
    autoOffMs: 1000,
  });

  const onStatus = await fastShaper.setLag({
    enabled: true,
    preset: 'clog',
    actorIp: '127.0.0.1',
  });
  assert.equal(onStatus.enabled, true);
  assert.equal(onStatus.preset, 'clog');
  assert.equal(onStatus.routerQos.fallback, true);
  assert.ok(onStatus.remainingSec >= 1);

  // Wait for auto-off timer to trigger
  await new Promise((resolve) => setTimeout(resolve, 1180));

  const afterAutoOff = fastShaper.getStatus();
  assert.equal(afterAutoOff.enabled, false);
  assert.equal(afterAutoOff.remainingSec, 0);

  const saved = store.readJson('traffic', {});
  const actions = saved.auditLog.map((e) => e.action);
  assert.ok(actions.includes('lag_on'));
  assert.ok(actions.includes('lag_auto_off'));

  await shaper.destroy();
  await fastShaper.destroy();
});

test('stream pipeline shapes only Macy TV IP and leaves other LAN devices untouched', async () => {
  const store = createMemoryStore();
  const config = {
    tvName: 'Macy TV',
    tvIp: '192.168.1.244',
    tvMac: '4c:6b:b8:e6:2c:75',
  };
  const shaper = new TrafficShaperService(config, store);
  await shaper.setLag({ enabled: true, preset: 'mild' });

  const payload = Buffer.alloc(12_288, 0x41);

  // Non-TV LAN client (192.168.1.50) bypasses shaping completely
  const otherReq = Object.assign(new EventEmitter(), {
    socket: { remoteAddress: '192.168.1.50' },
  });
  const otherOut = new PassThrough();
  const otherChunks = [];
  otherOut.on('data', (c) => otherChunks.push(c));

  const t0Other = Date.now();
  shaper.pipeMediaStream(otherReq, Readable.from([payload]), otherOut);
  await new Promise((resolve) => otherOut.on('finish', resolve));
  const otherElapsed = Date.now() - t0Other;

  assert.equal(Buffer.concat(otherChunks).length, payload.length);
  assert.ok(otherElapsed < 45, `Expected non-TV stream untouched (<45ms), got ${otherElapsed}ms`);
  assert.equal(shaper.stats.shapedBytes, 0);
  assert.equal(shaper.stats.passthroughBytes, payload.length);

  // Macy TV client (192.168.1.244) gets artificial delay + token bucket shaping while preserving exact byte integrity
  const tvReq = Object.assign(new EventEmitter(), {
    socket: { remoteAddress: '::ffff:192.168.1.244' },
  });
  const tvOut = new PassThrough();
  const tvChunks = [];
  tvOut.on('data', (c) => tvChunks.push(c));

  const t0Tv = Date.now();
  shaper.pipeMediaStream(tvReq, Readable.from([payload]), tvOut);
  await new Promise((resolve) => tvOut.on('finish', resolve));
  const tvElapsed = Date.now() - t0Tv;

  assert.equal(Buffer.concat(tvChunks).length, payload.length);
  assert.ok(tvElapsed >= 35, `Expected TV stream delayed (>=35ms), got ${tvElapsed}ms`);
  assert.equal(shaper.stats.shapedBytes, payload.length);

  // Verify Clog loss simulation preserves byte count in HTTP Range-safe stall mode
  let lossEvents = 0;
  const lossStream = createShapedStream({
    sliceBytes: 1024,
    randomFn: () => 0.01, // Always < 0.05 lossRate
    getProfile: () => ({
      enabled: true,
      delayMs: 0,
      jitterMs: 0,
      lossRate: 0.05,
      lossStallMs: 150,
      bucket: null,
    }),
    onBytes: (_b, meta) => {
      if (meta.lostSimulated) lossEvents += 1;
    },
  });
  const lossOut = new PassThrough();
  const lossChunks = [];
  lossOut.on('data', (c) => lossChunks.push(c));
  Readable.from([Buffer.alloc(2048, 0x42)]).pipe(lossStream).pipe(lossOut);
  await new Promise((resolve) => lossOut.on('finish', resolve));
  assert.equal(Buffer.concat(lossChunks).length, 2048);
  assert.equal(lossEvents, 2);

  await shaper.destroy();
});

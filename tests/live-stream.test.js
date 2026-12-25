import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractJpegFrames,
  generateScid,
  buildScrcpyServerArgs,
  buildH264ToMjpegArgs,
  TvLiveStream,
} from '../src/tv/live-stream.js';

test('extractJpegFrames extracts single, multiple, and split JPEG frames', () => {
  const f1 = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
  const f2 = Buffer.from([0xff, 0xd8, 0xaa, 0xbb, 0xcc, 0xff, 0xd9]);

  // Single complete frame
  const r1 = extractJpegFrames(f1);
  assert.equal(r1.frames.length, 1);
  assert.deepEqual(r1.frames[0], f1);
  assert.equal(r1.remainder.length, 0);

  // Leading garbage + two frames + partial third frame
  const partial = Buffer.from([0xff, 0xd8, 0x11, 0x22]);
  const combo = Buffer.concat([Buffer.from([0x00, 0x12, 0x34]), f1, f2, partial]);
  const r2 = extractJpegFrames(combo);
  assert.equal(r2.frames.length, 2);
  assert.deepEqual(r2.frames[0], f1);
  assert.deepEqual(r2.frames[1], f2);
  assert.deepEqual(r2.remainder, partial);

  // Split across chunks, including trailing 0xFF
  const r3 = extractJpegFrames(Buffer.from([0x00, 0xff]));
  assert.equal(r3.frames.length, 0);
  assert.deepEqual(r3.remainder, Buffer.from([0xff]));
  const r4 = extractJpegFrames(Buffer.concat([r3.remainder, Buffer.from([0xd8, 0x55, 0xff, 0xd9])]));
  assert.equal(r4.frames.length, 1);
  assert.deepEqual(r4.frames[0], Buffer.from([0xff, 0xd8, 0x55, 0xff, 0xd9]));
  assert.equal(r4.remainder.length, 0);

  // Caps malformed remainder > 4 MB
  const huge = Buffer.alloc(4 * 1024 * 1024 + 64, 0x41);
  huge[0] = 0xff;
  huge[1] = 0xd8;
  const r5 = extractJpegFrames(huge);
  assert.equal(r5.frames.length, 0);
  assert.equal(r5.remainder.length, 0);
});

test('generateScid produces signed 31-bit 8-char hex string', () => {
  for (let i = 0; i < 20; i++) {
    const scid = generateScid();
    assert.match(scid, /^[0-7][0-9a-f]{7}$/);
  }
});

test('buildScrcpyServerArgs builds raw H.264 tunnel_forward args', () => {
  const args = buildScrcpyServerArgs({
    target: '192.168.1.244:5555',
    version: '5.2',
    scid: '1234abcd',
    maxSize: 960,
    maxFps: 15,
    bitRate: 2500000,
    videoEncoder: 'c2.android.avc.encoder',
  });
  assert.equal(args[0], '-s');
  assert.equal(args[1], '192.168.1.244:5555');
  assert.ok(args.includes('com.genymobile.scrcpy.Server'));
  assert.ok(args.includes('5.2'));
  assert.ok(args.includes('scid=1234abcd'));
  assert.ok(args.includes('tunnel_forward=true'));
  assert.ok(args.includes('raw_stream=true'));
  assert.ok(args.includes('audio=false'));
  assert.ok(args.includes('control=false'));
  assert.ok(args.includes('max_size=960'));
  assert.ok(args.includes('max_fps=15'));
  assert.ok(args.includes('video_encoder=c2.android.avc.encoder'));
});

test('buildH264ToMjpegArgs builds low-latency ffmpeg MJPEG pipe args', () => {
  const args = buildH264ToMjpegArgs({ fps: 15, quality: 6 });
  assert.ok(args.includes('-fflags'));
  assert.ok(args.includes('nobuffer'));
  assert.ok(args.includes('-probesize'));
  assert.ok(args.includes('32768'));
  assert.ok(args.includes('-threads'));
  assert.ok(args.includes('1'));
  assert.ok(args.includes('-f'));
  assert.ok(args.includes('h264'));
  assert.ok(args.includes('-strict'));
  assert.ok(args.includes('-1'));
  assert.ok(args.includes('-q:v'));
  assert.ok(args.includes('6'));
  assert.ok(args.includes('mjpeg'));
  assert.ok(args.includes('-flush_packets'));
  assert.ok(args.includes('1'));
  assert.equal(args[args.length - 1], 'pipe:1');
});

test('TvLiveStream works cleanly in mock mode and stops safely', () => {
  const mockTv = {
    mockTv: true,
    adb: null,
    screenshotJpeg: async () => ({ ok: false }),
  };
  const stream = new TvLiveStream({ tv: mockTv, scrcpyServerPath: null });
  const initial = stream.getStats();
  assert.equal(initial.active, false);
  assert.equal(initial.mode, 'idle');
  assert.equal(initial.clients, 0);
  assert.equal(initial.scrcpyAvailable, false);
  stream.stop();
  assert.equal(stream.getStats().mode, 'idle');
});

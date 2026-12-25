import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADB_KEYS,
  ADB_APPS,
  sanitizeAdbText,
  normalizeInputKey,
  validatePairArgs,
  parseAdbDevices,
  parseForegroundApp,
  extractPackageName,
  parseMediaVolume,
  buildYoutubeSearchUrl,
  parsePackageList,
  parseProcMemInfo,
  parseLoadAvg,
} from '../src/tv/adb.js';

test('maps friendly keys and apps cleanly', () => {
  assert.equal(ADB_KEYS.get('sleep'), 'KEYCODE_SLEEP');
  assert.equal(ADB_KEYS.get('hdmi2'), 'KEYCODE_TV_INPUT_HDMI_2');
  assert.equal(ADB_KEYS.get('ok'), 'KEYCODE_DPAD_CENTER');
  assert.equal(ADB_APPS.get('youtube'), 'com.google.android.youtube.tv');
  assert.equal(normalizeInputKey('HDMI 2'), 'hdmi2');
  assert.equal(normalizeInputKey('3'), 'hdmi3');
  assert.equal(normalizeInputKey('vga'), null);
});

test('sanitizes text safely for adb shell input text', () => {
  assert.equal(sanitizeAdbText('hello world'), 'hello%sworld');
  assert.equal(sanitizeAdbText('a & b; c'), 'a%s\\&%sb\\;%sc');
});

test('parses adb devices status', () => {
  const out = [
    'List of devices attached',
    '192.168.1.244:5555\tunauthorized',
    '192.168.1.250:5555\tdevice',
  ].join('\n');
  assert.equal(parseAdbDevices(out, '192.168.1.244:5555'), 'unauthorized');
  assert.equal(parseAdbDevices(out, '192.168.1.250:5555'), 'device');
  assert.equal(parseAdbDevices(out, '192.168.1.99:5555'), 'disconnected');
});

test('parses foreground app from dumpsys window output', () => {
  const out = '  mCurrentFocus=Window{abc123 u0 com.google.android.youtube.tv/dev.cobalt.app.MainActivity}';
  assert.equal(
    parseForegroundApp(out),
    'com.google.android.youtube.tv/dev.cobalt.app.MainActivity'
  );
  assert.equal(parseForegroundApp('no focus line here'), null);
});

test('validates wireless debugging pair port and PIN', () => {
  assert.deepEqual(validatePairArgs('37123', '482910'), {
    ok: true,
    port: 37123,
    code: '482910',
  });
  assert.deepEqual(validatePairArgs(41234, '123 456'), {
    ok: true,
    port: 41234,
    code: '123456',
  });
  assert.equal(validatePairArgs(0, '482910').ok, false);
  assert.equal(validatePairArgs('abc', '482910').ok, false);
  assert.equal(validatePairArgs(37123, '12').ok, false);
  assert.equal(validatePairArgs(37123, 'abcdef').ok, false);
});

test('parses media volume, package name, and YouTube search URL', () => {
  assert.deepEqual(parseMediaVolume('volume is 14 in range [0..100]'), {
    raw: 14,
    min: 0,
    max: 100,
    percent: 14,
  });
  assert.deepEqual(parseMediaVolume('volume is 8 in range [0..16]'), {
    raw: 8,
    min: 0,
    max: 16,
    percent: 50,
  });
  assert.equal(parseMediaVolume('no volume here'), null);

  assert.equal(
    extractPackageName('com.google.android.youtube.tv/dev.cobalt.app.MainActivity'),
    'com.google.android.youtube.tv'
  );
  assert.equal(extractPackageName(null), null);

  assert.equal(
    buildYoutubeSearchUrl('lofi beats 24/7'),
    'https://www.youtube.com/results?search_query=lofi%20beats%2024%2F7'
  );
});

test('parses package list, /proc/meminfo, and /proc/loadavg', () => {
  const pkgs = parsePackageList('package:com.netflix.ninja\r\npackage:com.google.android.youtube.tv\n\n');
  assert.deepEqual(pkgs, ['com.google.android.youtube.tv', 'com.netflix.ninja']);

  const mem = parseProcMemInfo('MemTotal:        2048000 kB\nMemFree:          204800 kB\nMemAvailable:    1024000 kB\n');
  assert.deepEqual(mem, { totalMb: 2000, usedMb: 1000, freeMb: 1000, percent: 50 });
  assert.equal(parseProcMemInfo('bad input'), null);

  assert.equal(parseLoadAvg('0.42 0.38 0.31 1/312 1421'), '0.42 0.38 0.31');
  assert.equal(parseLoadAvg('bad'), null);
});

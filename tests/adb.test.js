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
  parseMacroSteps,
  parseWmSize,
  normalizedTapCoords,
  normalizedSwipeCoords,
  parseUiBoundsXml,
} from '../src/tv/adb.js';

test('maps friendly keys and apps cleanly', () => {
  assert.equal(ADB_KEYS.get('sleep'), 'KEYCODE_SLEEP');
  assert.equal(ADB_KEYS.get('hdmi2'), 'KEYCODE_TV_INPUT_HDMI_2');
  assert.equal(ADB_KEYS.get('ok'), 'KEYCODE_DPAD_CENTER');
  assert.equal(ADB_APPS.get('youtube'), 'com.google.android.youtube.tv');
  assert.equal(ADB_APPS.get('twitch'), 'tv.twitch.android.app');
  assert.equal(ADB_APPS.get('f1tv'), 'com.formulaone.production');
  assert.equal(ADB_APPS.get('redbull'), 'com.nousguide.android.rbtv');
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

test('parses multi-step macro scripts safely and clamps waits', () => {
  const steps = parseMacroSteps('vol:15; bright:20\nwait:99999; key:home; badop:x; kill; softsleep; url:https://example.com');
  assert.equal(steps.length, 7);
  assert.deepEqual(steps[0], { type: 'vol', value: 15, raw: 'vol:15' });
  assert.deepEqual(steps[1], { type: 'bright', value: 20, raw: 'bright:20' });
  assert.deepEqual(steps[2], { type: 'wait', value: 5000, raw: 'wait:99999' });
  assert.deepEqual(steps[3], { type: 'key', value: 'home', raw: 'key:home' });
  assert.deepEqual(steps[4], { type: 'kill', value: '', raw: 'kill' });
  assert.deepEqual(steps[5], { type: 'softsleep', value: '', raw: 'softsleep' });
  assert.deepEqual(steps[6], { type: 'url', value: 'https://example.com', raw: 'url:https://example.com' });
});

test('parses wm size and normalizes tap coordinates', () => {
  assert.deepEqual(parseWmSize('Physical size: 1920x1080'), { width: 1920, height: 1080 });
  assert.deepEqual(parseWmSize('Physical size: 3840x2160\nOverride size: 1920x1080'), { width: 1920, height: 1080 });
  assert.equal(parseWmSize('unexpected'), null);

  assert.deepEqual(normalizedTapCoords(0.5, 0.5, 1920, 1080), { x: 960, y: 540 });
  assert.deepEqual(normalizedTapCoords(-1, 2, 1920, 1080), { x: 0, y: 1079 });
  assert.deepEqual(normalizedSwipeCoords(0.1, 0.8, 0.9, 0.2, 1920, 1080), {
    x1: 192,
    y1: 864,
    x2: 1728,
    y2: 216,
  });
});

test('parses uiautomator bounds XML into normalized interactive nodes', () => {
  const xml = `
    <hierarchy>
      <node text="" clickable="false" focusable="false" bounds="[0,0][1920,1080]"/>
      <node text="YouTube" clickable="true" focusable="true" bounds="[120,300][420,480]"/>
      <node content-desc="Settings" clickable="true" focusable="true" bounds="[1700,40][1800,120]"/>
      <node text="tiny" clickable="true" bounds="[0,0][10,10]"/>
    </hierarchy>
  `;
  const nodes = parseUiBoundsXml(xml, 1920, 1080);
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].label, 'YouTube');
  assert.deepEqual(nodes[0].px, { x1: 120, y1: 300, x2: 420, y2: 480 });
  assert.equal(nodes[1].label, 'Settings');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from '../src/commands/parser.js';

test('parses volume commands', () => {
  assert.deepEqual(parseCommand('volume up'), {
    intent: 'volume_up',
    params: { delta: 5 },
    raw: 'volume up',
    source: 'rules',
    confidence: 0.94,
  });

  const upBy = parseCommand('volume up by 10');
  assert.equal(upBy.intent, 'volume_up');
  assert.equal(upBy.params.delta, 10);

  const down = parseCommand('turn down');
  assert.equal(down.intent, 'volume_down');
  assert.equal(down.params.delta, 5);

  const set = parseCommand('set volume to 42');
  assert.equal(set.intent, 'volume_set');
  assert.equal(set.params.level, 42);

  const clamped = parseCommand('volume 150');
  assert.equal(clamped.intent, 'volume_set');
  assert.equal(clamped.params.level, 100);
});

test('parses mute commands', () => {
  assert.equal(parseCommand('mute').intent, 'mute');
  assert.equal(parseCommand('unmute').intent, 'unmute');
  assert.equal(parseCommand('toggle mute').intent, 'mute_toggle');
  assert.equal(parseCommand('hey macy, silence').intent, 'mute');
});

test('parses transport and seek commands', () => {
  assert.equal(parseCommand('play').intent, 'play');
  assert.equal(parseCommand('pause').intent, 'pause');
  assert.equal(parseCommand('stop').intent, 'stop');
  assert.equal(parseCommand('next').intent, 'next');
  assert.equal(parseCommand('previous').intent, 'previous');

  const seekMs = parseCommand('seek 1:30');
  assert.equal(seekMs.intent, 'seek');
  assert.equal(seekMs.params.seconds, 90);

  const seekHms = parseCommand('seek to 00:02:10');
  assert.equal(seekHms.intent, 'seek');
  assert.equal(seekHms.params.seconds, 130);

  const seekSec = parseCommand('seek 45s');
  assert.equal(seekSec.intent, 'seek');
  assert.equal(seekSec.params.seconds, 45);

  const relBack = parseCommand('rewind 15s');
  assert.equal(relBack.intent, 'seek_relative');
  assert.equal(relBack.params.deltaSeconds, -15);
});

test('parses play media, cast URL, and queue commands', () => {
  const playMedia = parseCommand('play Blade Runner 2049');
  assert.equal(playMedia.intent, 'play_media');
  assert.equal(playMedia.params.query, 'Blade Runner 2049');

  const castUrl = parseCommand('cast https://example.com/movie.mp4');
  assert.equal(castUrl.intent, 'cast_url');
  assert.equal(castUrl.params.url, 'https://example.com/movie.mp4');

  const queue = parseCommand('queue Interstellar');
  assert.equal(queue.intent, 'queue_media');
  assert.equal(queue.params.query, 'Interstellar');
});

test('parses power, input, discovery, and scenes', () => {
  assert.equal(parseCommand('wake tv').intent, 'power_on');
  assert.equal(parseCommand('turn on the tv').intent, 'power_on');
  assert.equal(parseCommand('turn off tv').intent, 'power_off');
  assert.equal(parseCommand('discover tv').intent, 'discover_tv');

  const input = parseCommand('switch input to hdmi 2');
  assert.equal(input.intent, 'input_switch');
  assert.equal(input.params.input, 'hdmi 2');

  const movieNight = parseCommand('movie night');
  assert.equal(movieNight.intent, 'scene_run');
  assert.equal(movieNight.params.scene, 'movie-night');

  assert.equal(parseCommand('morning').params.scene, 'morning');
  assert.equal(parseCommand('run sleep scene').params.scene, 'sleep');
});

test('parses dashboard info intents and unknown fallback', () => {
  assert.equal(parseCommand('show weather').intent, 'show_weather');
  assert.equal(parseCommand('pc stats').intent, 'system_stats');
  assert.equal(parseCommand('network devices').intent, 'network_devices');
  assert.equal(parseCommand('open library').intent, 'show_library');
  assert.equal(parseCommand('show automations').intent, 'show_automations');
  assert.equal(parseCommand('screensaver').intent, 'show_screensaver');
  assert.equal(parseCommand('what time is it').intent, 'show_time');
  assert.equal(parseCommand('tell me a joke about bananas').intent, 'unknown');
});

test('parses ADB app launch, typing, D-pad keys, and screenshot', () => {
  const yt = parseCommand('open youtube');
  assert.equal(yt.intent, 'app_launch');
  assert.equal(yt.params.app, 'youtube');

  const macy = parseCommand('launch macy');
  assert.equal(macy.intent, 'app_launch');
  assert.equal(macy.params.app, 'macy');

  const type = parseCommand('type interstellar');
  assert.equal(type.intent, 'tv_type');
  assert.equal(type.params.text, 'interstellar');
  assert.equal(type.params.submit, false);

  const search = parseCommand('search tv blade runner');
  assert.equal(search.intent, 'tv_type');
  assert.equal(search.params.text, 'blade runner');
  assert.equal(search.params.submit, true);

  const key = parseCommand('press home');
  assert.equal(key.intent, 'tv_key');
  assert.equal(key.params.key, 'home');

  assert.equal(parseCommand('screenshot').intent, 'tv_screenshot');

  const ytSearch = parseCommand('youtube lofi beats');
  assert.equal(ytSearch.intent, 'youtube_search');
  assert.equal(ytSearch.params.query, 'lofi beats');

  assert.equal(parseCommand('kill app').intent, 'tv_kill_app');
  assert.equal(parseCommand('reboot tv').intent, 'tv_reboot');

  const br = parseCommand('brightness 65');
  assert.equal(br.intent, 'tv_brightness');
  assert.equal(br.params.level, 65);

  assert.equal(parseCommand('soft sleep').intent, 'tv_soft_sleep');

  const n1 = parseCommand('notify Dinner is ready');
  assert.equal(n1.intent, 'tv_notify');
  assert.equal(n1.params.message, 'Dinner is ready');
  assert.equal(parseCommand('popup Check the door').intent, 'tv_notify');
  assert.equal(parseCommand('alert tv Stream starting').intent, 'tv_notify');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { needsTranscode, buildFfmpegArgs } from '../src/media/transcode.js';

test('detects containers/codecs needing live transcoding', () => {
  assert.equal(needsTranscode({ fileName: 'movie.mkv', mediaType: 'video' }), true);
  assert.equal(needsTranscode({ fileName: 'clip.avi', mediaType: 'video' }), true);
  assert.equal(needsTranscode({ fileName: 'track.flac', mediaType: 'audio' }), true);
  assert.equal(needsTranscode({ fileName: 'movie.mp4', mediaType: 'video' }), false);
  assert.equal(needsTranscode({ fileName: 'song.mp3', mediaType: 'audio' }), false);
  assert.equal(needsTranscode({ fileName: 'photo.mkv', mediaType: 'image' }), false);
});

test('builds safe ffmpeg H.264/AAC video and AAC audio args', () => {
  const vArgs = buildFfmpegArgs('C:\\Videos\\test.mkv', { mediaType: 'video', startSec: 45 });
  assert.ok(vArgs.includes('-ss'));
  assert.ok(vArgs.includes('45'));
  assert.ok(vArgs.includes('libx264'));
  assert.ok(vArgs.includes('yuv420p'));
  assert.ok(vArgs.includes('aac'));
  assert.ok(vArgs.includes('frag_keyframe+empty_moov+faststart'));
  assert.equal(vArgs[vArgs.length - 1], 'pipe:1');

  const aArgs = buildFfmpegArgs('C:\\Music\\track.flac', { mediaType: 'audio', startSec: 0 });
  assert.equal(aArgs.includes('-ss'), false);
  assert.ok(aArgs.includes('-vn'));
  assert.ok(aArgs.includes('adts'));
  assert.equal(aArgs[aArgs.length - 1], 'pipe:1');
});

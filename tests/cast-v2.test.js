import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NS_RECEIVER,
  NS_MEDIA,
  encodeVarint,
  decodeVarint,
  encodeCastMessage,
  decodeCastMessage,
} from '../src/tv/cast-v2.js';

test('encodes and decodes protobuf varints cleanly', () => {
  for (const n of [0, 1, 127, 128, 300, 16384, 65535]) {
    const enc = encodeVarint(n);
    const dec = decodeVarint(enc, 0);
    assert.equal(dec.value, n);
    assert.equal(dec.nextOffset, enc.length);
  }
});

test('round-trips CastMessage with 4-byte length prefix framing', () => {
  const payload = { type: 'SET_VOLUME', volume: { level: 0.42 }, requestId: 7 };
  const frame = encodeCastMessage({
    sourceId: 'sender-0',
    destinationId: 'receiver-0',
    namespace: NS_RECEIVER,
    payload,
  });

  const bodyLen = frame.readUInt32BE(0);
  assert.equal(bodyLen, frame.length - 4);

  const decoded = decodeCastMessage(frame.subarray(4));
  assert.equal(decoded.protocolVersion, 0);
  assert.equal(decoded.sourceId, 'sender-0');
  assert.equal(decoded.destinationId, 'receiver-0');
  assert.equal(decoded.namespace, NS_RECEIVER);
  assert.deepEqual(decoded.payload, payload);
});

test('encodes media LOAD payload accurately', () => {
  const frame = encodeCastMessage({
    sourceId: 'sender-0',
    destinationId: 'app-transport-1',
    namespace: NS_MEDIA,
    payload: {
      type: 'LOAD',
      autoplay: true,
      media: {
        contentId: 'http://192.168.1.194:8765/media/stream/abc',
        contentType: 'video/mp4',
      },
    },
  });
  const decoded = decodeCastMessage(frame.subarray(4));
  assert.equal(decoded.namespace, NS_MEDIA);
  assert.equal(decoded.payload.type, 'LOAD');
  assert.equal(decoded.payload.media.contentType, 'video/mp4');
});

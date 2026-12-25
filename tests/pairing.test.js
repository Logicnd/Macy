import test from 'node:test';
import assert from 'node:assert/strict';
import { PairingService } from '../src/auth/pairing.js';

function createMemoryStore() {
  const map = new Map();
  return {
    readJson(name, fallback) {
      return map.has(name) ? map.get(name) : fallback;
    },
    writeJson(name, data) {
      map.set(name, data);
      return data;
    },
  };
}

function fakeReq(remoteAddress, headers = {}, url = '/api/tv/state') {
  return { socket: { remoteAddress }, headers, url };
}

test('auto-trusts localhost only and exposes PIN to localhost', () => {
  const store = createMemoryStore();
  const pairing = new PairingService({ tvIp: '192.168.1.244', pairPin: '654321' }, store);

  const localStatus = pairing.getAuthStatus(fakeReq('127.0.0.1'));
  assert.equal(localStatus.isLocalhost, true);
  assert.equal(localStatus.authorized, true);
  assert.equal(localStatus.pin, '654321');
});

test('requires anonymous PIN pairing for all non-localhost LAN devices including TV_IP', () => {
  const store = createMemoryStore();
  const pairing = new PairingService({ tvIp: '192.168.1.244', pairPin: '654321' }, store);

  const tvBefore = pairing.getAuthStatus(fakeReq('::ffff:192.168.1.244'));
  assert.equal(tvBefore.isLan, true);
  assert.equal(tvBefore.authorized, false);
  assert.equal(tvBefore.pin, null);

  const phoneBefore = pairing.getAuthStatus(fakeReq('192.168.1.50'));
  assert.equal(phoneBefore.isLan, true);
  assert.equal(phoneBefore.authorized, false);
  assert.equal(phoneBefore.pin, null);

  const badPair = pairing.pairWithPin('000000');
  assert.equal(badPair.ok, false);

  const goodPair = pairing.pairWithPin('654321');
  assert.equal(goodPair.ok, true);
  assert.equal(goodPair.deviceName, 'LAN Session');
  assert.ok(goodPair.token);

  const phoneHeader = pairing.getAuthStatus(
    fakeReq('192.168.1.50', { 'x-macy-token': goodPair.token })
  );
  assert.equal(phoneHeader.paired, true);
  assert.equal(phoneHeader.authorized, true);

  const sseQuery = pairing.getAuthStatus(
    fakeReq('192.168.1.50', {}, `/api/events?token=${goodPair.token}`)
  );
  assert.equal(sseQuery.authorized, true);

  const publicStatus = pairing.getAuthStatus(fakeReq('8.8.8.8', { 'x-macy-token': goodPair.token }));
  assert.equal(publicStatus.isLan, false);
  assert.equal(publicStatus.authorized, false);
  assert.equal(publicStatus.pin, null);
});

test('supports PIN rotation and revoking all sessions', () => {
  const store = createMemoryStore();
  const pairing = new PairingService({ pairPin: '112233' }, store);

  const p1 = pairing.pairWithPin('112233');
  const p2 = pairing.pairWithPin('112233');
  assert.equal(p1.ok, true);
  assert.equal(p2.ok, true);

  const newPin = pairing.rotatePin();
  assert.match(newPin, /^\d{6}$/);
  assert.equal(pairing.getPin(), newPin);
  assert.equal(pairing.pairWithPin('112233').ok, newPin === '112233');

  const revokedCount = pairing.revokeAll();
  assert.equal(revokedCount, 2);
  assert.equal(pairing.hasValidToken(p1.token), false);
  assert.equal(pairing.hasValidToken(p2.token), false);
});

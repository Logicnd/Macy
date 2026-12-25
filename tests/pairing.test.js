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

function fakeReq(remoteAddress, headers = {}) {
  return { socket: { remoteAddress }, headers };
}

test('auto-trusts localhost and configured TV_IP without PIN', () => {
  const store = createMemoryStore();
  const pairing = new PairingService({ tvIp: '192.168.1.244', pairPin: '654321' }, store);

  const localStatus = pairing.getAuthStatus(fakeReq('127.0.0.1'));
  assert.equal(localStatus.isLocalhost, true);
  assert.equal(localStatus.authorized, true);
  assert.equal(localStatus.pin, '654321');

  const tvStatus = pairing.getAuthStatus(fakeReq('::ffff:192.168.1.244'));
  assert.equal(tvStatus.isTvConsole, true);
  assert.equal(tvStatus.authorized, true);
  assert.equal(tvStatus.pin, '654321');
});

test('requires PIN pairing for other LAN devices and rejects public IPs', () => {
  const store = createMemoryStore();
  const pairing = new PairingService({ tvIp: '192.168.1.244', pairPin: '654321' }, store);

  const phoneBefore = pairing.getAuthStatus(fakeReq('192.168.1.50'));
  assert.equal(phoneBefore.isLan, true);
  assert.equal(phoneBefore.isTvConsole, false);
  assert.equal(phoneBefore.authorized, false);
  assert.equal(phoneBefore.pin, null);

  const badPair = pairing.pairWithPin('000000', 'Phone');
  assert.equal(badPair.ok, false);

  const goodPair = pairing.pairWithPin('654321', 'Phone');
  assert.equal(goodPair.ok, true);
  assert.ok(goodPair.token);

  const phoneAfter = pairing.getAuthStatus(
    fakeReq('192.168.1.50', { 'x-macy-token': goodPair.token })
  );
  assert.equal(phoneAfter.paired, true);
  assert.equal(phoneAfter.authorized, true);

  const publicStatus = pairing.getAuthStatus(fakeReq('8.8.8.8'));
  assert.equal(publicStatus.isLan, false);
  assert.equal(publicStatus.authorized, false);
  assert.equal(publicStatus.pin, null);
});

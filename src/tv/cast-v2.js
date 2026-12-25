import { EventEmitter } from 'node:events';
import tls from 'node:tls';

export const NS_CONNECTION = 'urn:x-cast:com.google.cast.tp.connection';
export const NS_HEARTBEAT = 'urn:x-cast:com.google.cast.tp.heartbeat';
export const NS_RECEIVER = 'urn:x-cast:com.google.cast.receiver';
export const NS_MEDIA = 'urn:x-cast:com.google.cast.media';
export const DEFAULT_MEDIA_RECEIVER_ID = 'CC1AD845';

const SENDER_ID = 'sender-0';
const RECEIVER_ID = 'receiver-0';

export function encodeVarint(value) {
  let v = Math.floor(Number(value) || 0) >>> 0;
  const bytes = [];
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

export function decodeVarint(buf, offset = 0) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, nextOffset: pos };
    }
    shift += 7;
    if (shift > 35) throw new Error('Varint overflow');
  }
  throw new Error('Truncated varint');
}

function encodeStringField(fieldNum, str) {
  const data = Buffer.from(String(str ?? ''), 'utf8');
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(data.length), data]);
}

function encodeVarintField(fieldNum, num) {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(num)]);
}

/**
 * Encodes a CastMessage protobuf with a 4-byte big-endian length prefix.
 * Fields:
 *   1: protocol_version (varint, 0 = CASTV2_1_0)
 *   2: source_id (string)
 *   3: destination_id (string)
 *   4: namespace (string)
 *   5: payload_type (varint, 0 = STRING)
 *   6: payload_utf8 (string)
 */
export function encodeCastMessage({
  protocolVersion = 0,
  sourceId = SENDER_ID,
  destinationId = RECEIVER_ID,
  namespace,
  payload,
}) {
  const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const body = Buffer.concat([
    encodeVarintField(1, protocolVersion),
    encodeStringField(2, sourceId),
    encodeStringField(3, destinationId),
    encodeStringField(4, namespace),
    encodeVarintField(5, 0),
    encodeStringField(6, payloadStr),
  ]);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

/**
 * Decodes a single unframed CastMessage protobuf body into a JS object.
 */
export function decodeCastMessage(body) {
  let pos = 0;
  let protocolVersion = 0;
  let sourceId = '';
  let destinationId = '';
  let namespace = '';
  let payloadType = 0;
  let payload = '';

  while (pos < body.length) {
    const tagRes = decodeVarint(body, pos);
    const fieldNum = tagRes.value >>> 3;
    const wireType = tagRes.value & 0x07;
    pos = tagRes.nextOffset;

    if (wireType === 0) {
      const valRes = decodeVarint(body, pos);
      pos = valRes.nextOffset;
      if (fieldNum === 1) protocolVersion = valRes.value;
      else if (fieldNum === 5) payloadType = valRes.value;
    } else if (wireType === 2) {
      const lenRes = decodeVarint(body, pos);
      pos = lenRes.nextOffset;
      const chunk = body.subarray(pos, pos + lenRes.value);
      pos += lenRes.value;
      if (fieldNum === 2) sourceId = chunk.toString('utf8');
      else if (fieldNum === 3) destinationId = chunk.toString('utf8');
      else if (fieldNum === 4) namespace = chunk.toString('utf8');
      else if (fieldNum === 6) payload = chunk.toString('utf8');
    } else {
      throw new Error(`Unsupported protobuf wire type: ${wireType}`);
    }
  }

  let parsedPayload = payload;
  if (payloadType === 0 && payload) {
    try {
      parsedPayload = JSON.parse(payload);
    } catch {
      parsedPayload = payload;
    }
  }

  return { protocolVersion, sourceId, destinationId, namespace, payload: parsedPayload };
}

export class CastV2Client extends EventEmitter {
  constructor({ ip, port = 8009 } = {}) {
    super();
    this.ip = ip;
    this.port = port;
    this.socket = null;
    this.rxBuf = Buffer.alloc(0);
    this.connected = false;
    this.requestId = 1;
    this.pending = new Map();
    this.heartbeat = null;

    this.volume = 0;
    this.muted = false;
    this.appName = null;
    this.appId = null;
    this.transportId = null;
    this.mediaSessionId = null;
    this.playerState = 'IDLE';
    this.currentTime = 0;
    this.duration = 0;
    this.title = null;
    this.lastError = null;
    this._connectedApps = new Set();
  }

  getStatus() {
    return {
      target: `${this.ip}:${this.port}`,
      connected: this.connected,
      status: this.connected ? 'connected' : 'disconnected',
      volume: this.volume,
      muted: this.muted,
      appName: this.appName,
      appId: this.appId,
      transportId: this.transportId,
      mediaSessionId: this.mediaSessionId,
      playerState: this.playerState,
      currentTime: this.currentTime,
      duration: this.duration,
      title: this.title,
      lastError: this.lastError,
    };
  }

  _send(destinationId, namespace, payload) {
    if (!this.socket || !this.connected) {
      throw new Error('Google Cast socket is not connected.');
    }
    const frame = encodeCastMessage({
      sourceId: SENDER_ID,
      destinationId,
      namespace,
      payload,
    });
    this.socket.write(frame);
  }

  _request(destinationId, namespace, payload, timeoutMs = 5000) {
    const id = this.requestId++;
    const body = { ...payload, requestId: id };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Cast ${payload.type} timed out.`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      try {
        this._send(destinationId, namespace, body);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  _onData(chunk) {
    this.rxBuf = Buffer.concat([this.rxBuf, chunk]);
    while (this.rxBuf.length >= 4) {
      const msgLen = this.rxBuf.readUInt32BE(0);
      if (msgLen > 1024 * 1024) {
        this.rxBuf = Buffer.alloc(0);
        return;
      }
      if (this.rxBuf.length < 4 + msgLen) return;
      const body = this.rxBuf.subarray(4, 4 + msgLen);
      this.rxBuf = this.rxBuf.subarray(4 + msgLen);
      try {
        this._handleMessage(decodeCastMessage(body));
      } catch {
        // ignore malformed frame
      }
    }
  }

  _handleMessage(msg) {
    const p = msg.payload;
    if (!p || typeof p !== 'object') return;

    if (msg.namespace === NS_HEARTBEAT && p.type === 'PING') {
      try {
        this._send(RECEIVER_ID, NS_HEARTBEAT, { type: 'PONG' });
      } catch {
        // ignore
      }
      return;
    }

    if (msg.namespace === NS_RECEIVER && p.type === 'RECEIVER_STATUS' && p.status) {
      if (p.status.volume) {
        if (typeof p.status.volume.level === 'number') {
          this.volume = Math.round(Math.max(0, Math.min(1, p.status.volume.level)) * 100);
        }
        if (typeof p.status.volume.muted === 'boolean') {
          this.muted = p.status.volume.muted;
        }
      }
      const app = Array.isArray(p.status.applications) ? p.status.applications[0] : null;
      if (app) {
        this.appName = app.displayName || null;
        this.appId = app.appId || null;
        this.transportId = app.transportId || null;
      } else {
        this.appName = null;
        this.appId = null;
        this.transportId = null;
        this.mediaSessionId = null;
      }
      this.emit('status', this.getStatus());
    }

    if (msg.namespace === NS_MEDIA && p.type === 'MEDIA_STATUS' && Array.isArray(p.status)) {
      const m = p.status[0];
      if (m) {
        this.mediaSessionId = m.mediaSessionId ?? this.mediaSessionId;
        this.playerState = m.playerState || this.playerState;
        this.currentTime = Math.floor(Number(m.currentTime) || 0);
        this.duration = Math.floor(Number(m.media?.duration) || this.duration || 0);
        this.title = m.media?.metadata?.title || this.title;
        this.emit('status', this.getStatus());
      }
    }

    if (p.requestId && this.pending.has(p.requestId)) {
      const waiter = this.pending.get(p.requestId);
      this.pending.delete(p.requestId);
      if (p.type === 'LOAD_FAILED' || p.type === 'INVALID_REQUEST' || p.type === 'LAUNCH_ERROR') {
        waiter.reject(new Error(`Cast error: ${p.type} ${p.reason || ''}`.trim()));
      } else {
        waiter.resolve(p);
      }
    }
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this.heartbeat = setInterval(() => {
      if (!this.connected) return;
      try {
        this._send(RECEIVER_ID, NS_HEARTBEAT, { type: 'PING' });
      } catch {
        // ignore
      }
    }, 5000);
    if (typeof this.heartbeat.unref === 'function') this.heartbeat.unref();
  }

  _stopHeartbeat() {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  async connect({ timeoutMs = 4000 } = {}) {
    if (this.connected && this.socket) {
      return { ok: true, ...this.getStatus(), message: `Google Cast connected (${this.ip}:${this.port}).` };
    }
    this.disconnect();
    this.lastError = null;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      const socket = tls.connect({
        host: this.ip,
        port: this.port,
        rejectUnauthorized: false,
      });
      this.socket = socket;

      const timer = setTimeout(() => {
        this.lastError = `Connection to ${this.ip}:${this.port} timed out.`;
        this.disconnect();
        finish({ ok: false, status: 'disconnected', message: this.lastError });
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      socket.on('secureConnect', async () => {
        clearTimeout(timer);
        this.connected = true;
        this._connectedApps.clear();
        try {
          this._send(RECEIVER_ID, NS_CONNECTION, { type: 'CONNECT', origin: {} });
          this._startHeartbeat();
          await this._request(RECEIVER_ID, NS_RECEIVER, { type: 'GET_STATUS' }, 3000).catch(() => {});
          this.emit('status', this.getStatus());
          finish({ ok: true, ...this.getStatus(), message: `Google Cast connected (${this.ip}:${this.port}).` });
        } catch (err) {
          this.lastError = err.message;
          this.disconnect();
          finish({ ok: false, status: 'disconnected', message: err.message });
        }
      });

      socket.on('data', (chunk) => this._onData(chunk));

      socket.on('error', (err) => {
        clearTimeout(timer);
        this.lastError = err.message;
        this.connected = false;
        this._stopHeartbeat();
        this.emit('status', this.getStatus());
        finish({ ok: false, status: 'disconnected', message: `Cast error: ${err.message}` });
      });

      socket.on('close', () => {
        clearTimeout(timer);
        this.connected = false;
        this._stopHeartbeat();
        for (const waiter of this.pending.values()) {
          waiter.reject(new Error('Cast connection closed.'));
        }
        this.pending.clear();
        this.emit('status', this.getStatus());
      });
    });
  }

  _ensureAppConnection(transportId) {
    if (!transportId) throw new Error('No Cast receiver transportId available.');
    if (!this._connectedApps.has(transportId)) {
      this._send(transportId, NS_CONNECTION, { type: 'CONNECT', origin: {} });
      this._connectedApps.add(transportId);
    }
  }

  async setVolume(level) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
    await this._request(RECEIVER_ID, NS_RECEIVER, {
      type: 'SET_VOLUME',
      volume: { level: clamped / 100 },
    });
    this.volume = clamped;
    this.emit('status', this.getStatus());
    return { ok: true, method: 'cast-v2', volume: clamped };
  }

  async setMute(muted) {
    const flag = Boolean(muted);
    await this._request(RECEIVER_ID, NS_RECEIVER, {
      type: 'SET_VOLUME',
      volume: { muted: flag },
    });
    this.muted = flag;
    this.emit('status', this.getStatus());
    return { ok: true, method: 'cast-v2', muted: flag };
  }

  async castMedia({ url, title = 'MACY Stream', mimeType = 'video/mp4', startSec = 0 }) {
    if (!this.connected) {
      const conn = await this.connect();
      if (!conn.ok) return conn;
    }

    if (this.appId !== DEFAULT_MEDIA_RECEIVER_ID || !this.transportId) {
      await this._request(
        RECEIVER_ID,
        NS_RECEIVER,
        { type: 'LAUNCH', appId: DEFAULT_MEDIA_RECEIVER_ID },
        8000
      );
      if (!this.transportId) {
        await this._request(RECEIVER_ID, NS_RECEIVER, { type: 'GET_STATUS' }, 4000);
      }
    }

    if (!this.transportId) {
      throw new Error('Failed to launch Google Cast Default Media Receiver.');
    }

    this._ensureAppConnection(this.transportId);
    const loadRes = await this._request(
      this.transportId,
      NS_MEDIA,
      {
        type: 'LOAD',
        autoplay: true,
        currentTime: Math.max(0, Number(startSec) || 0),
        media: {
          contentId: url,
          streamType: 'BUFFERED',
          contentType: mimeType,
          metadata: {
            metadataType: 0,
            title,
          },
        },
      },
      10000
    );

    const statusEntry = Array.isArray(loadRes.status) ? loadRes.status[0] : null;
    if (statusEntry) {
      this.mediaSessionId = statusEntry.mediaSessionId ?? this.mediaSessionId;
      this.playerState = statusEntry.playerState || 'PLAYING';
    }
    this.title = title;
    this.emit('status', this.getStatus());
    return { ok: true, method: 'cast-v2', status: this.getStatus() };
  }

  async _mediaControl(type, extra = {}) {
    if (!this.transportId || this.mediaSessionId === null) {
      return { ok: false, message: 'No active Google Cast media session.' };
    }
    this._ensureAppConnection(this.transportId);
    await this._request(this.transportId, NS_MEDIA, {
      type,
      mediaSessionId: this.mediaSessionId,
      ...extra,
    });
    return { ok: true, method: 'cast-v2', status: this.getStatus() };
  }

  async play() {
    return this._mediaControl('PLAY');
  }

  async pause() {
    return this._mediaControl('PAUSE');
  }

  async stop() {
    return this._mediaControl('STOP');
  }

  async seek(seconds) {
    return this._mediaControl('SEEK', { currentTime: Math.max(0, Number(seconds) || 0) });
  }

  disconnect() {
    this._stopHeartbeat();
    this.connected = false;
    this._connectedApps.clear();
    if (this.socket) {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
      this.socket = null;
    }
  }

  destroy() {
    this.disconnect();
  }
}

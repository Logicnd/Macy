import crypto from 'node:crypto';

export function normalizeIp(rawIp) {
  const ip = String(rawIp || '').trim();
  if (ip.startsWith('::ffff:')) return ip.slice(7);
  return ip;
}

export function isLoopbackAddress(rawIp) {
  const ip = normalizeIp(rawIp);
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

export function isLanAddress(rawIp) {
  const ip = normalizeIp(rawIp);
  if (isLoopbackAddress(ip)) return true;
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true;
  if (/^fe80:/i.test(ip) || /^fc00:/i.test(ip) || /^fd[0-9a-f]{2}:/i.test(ip)) return true;
  return false;
}

export class PairingService {
  constructor(config, store) {
    this.config = config;
    this.store = store;
    const configuredPin = String(config.pairPin || '').replace(/\D/g, '');
    this.pin = configuredPin.length >= 4 ? configuredPin : String(crypto.randomInt(100000, 999999));
    this.tokens = this.store.readJson('tokens', []);
    if (!Array.isArray(this.tokens)) this.tokens = [];
  }

  _save() {
    this.store.writeJson('tokens', this.tokens);
  }

  getPin() {
    return this.pin;
  }

  rotatePin() {
    this.pin = String(crypto.randomInt(100000, 999999));
    return this.pin;
  }

  pairWithPin(pin, deviceName = 'LAN Session') {
    const provided = String(pin || '').trim();
    const a = Buffer.from(provided.padEnd(16, '\0'));
    const b = Buffer.from(this.pin.padEnd(16, '\0'));
    if (provided.length !== this.pin.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, message: 'Invalid pairing PIN.' };
    }

    const token = crypto.randomBytes(32).toString('hex');
    const record = {
      id: crypto.randomBytes(6).toString('hex'),
      token,
      deviceName: String(deviceName || 'LAN Session').trim().slice(0, 48) || 'LAN Session',
      pairedAt: new Date().toISOString(),
    };
    this.tokens.push(record);
    this._save();
    return {
      ok: true,
      token,
      deviceName: record.deviceName,
      id: record.id,
    };
  }

  revokeToken(token) {
    const idx = this.tokens.findIndex((t) => t.token === token);
    if (idx === -1) return false;
    this.tokens.splice(idx, 1);
    this._save();
    return true;
  }

  revokeAll() {
    const count = this.tokens.length;
    this.tokens = [];
    this._save();
    return count;
  }

  hasValidToken(token) {
    if (!token || typeof token !== 'string') return false;
    return this.tokens.some((t) => t.token === token);
  }

  extractToken(req) {
    const header = req.headers?.['x-macy-token'];
    if (typeof header === 'string' && header.trim()) return header.trim();
    const auth = req.headers?.authorization;
    if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
      return auth.slice(7).trim();
    }
    if (req.url) {
      try {
        const parsed = new URL(req.url, 'http://localhost');
        const qToken = parsed.searchParams.get('token');
        if (qToken && qToken.trim()) return qToken.trim();
      } catch {
        // ignore malformed url
      }
    }
    return null;
  }

  getAuthStatus(req) {
    const ip = normalizeIp(req.socket?.remoteAddress || '');
    const isLocalhost = isLoopbackAddress(ip);
    const isLan = isLanAddress(ip);
    const token = this.extractToken(req);
    const paired = this.hasValidToken(token);
    return {
      isLocalhost,
      isLan,
      paired,
      authorized: isLocalhost || (isLan && paired),
      pin: isLocalhost ? this.pin : null,
      activeSessions: this.tokens.length,
    };
  }

  isAuthorized(req) {
    return this.getAuthStatus(req).authorized;
  }
}

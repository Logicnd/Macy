import { assertTargetAllowed, clampRateBps } from './shaper.js';

const SUPPORTED_PROVIDERS = new Set(['webhook', 'openwrt-ubus']);

export class RouterQosAdapter {
  constructor(config, { fetchFn = globalThis.fetch } = {}) {
    this.config = config;
    this.fetchFn = fetchFn;
    this.provider = String(config.routerQosProvider || '').trim().toLowerCase();
    this.url = String(config.routerQosUrl || '').trim();
    this.token = String(config.routerQosToken || '').trim();
    this.user = String(config.routerQosUser || '').trim();
    this.pass = String(config.routerQosPass || '').trim();

    this.active = false;
    this.lastError = null;
    this.lastMessage = this._defaultMessage();
  }

  _defaultMessage() {
    if (!this.provider && !this.url) {
      return 'Router QoS API not configured in .env; shaping MACY-served streams only (honest fallback).';
    }
    if (!SUPPORTED_PROVIDERS.has(this.provider)) {
      return `Unsupported ROUTER_QOS_PROVIDER "${this.provider || 'unset'}". Supported: webhook, openwrt-ubus. Falling back to MACY-served streams only.`;
    }
    if (!this.url) {
      return 'ROUTER_QOS_URL is empty in .env; falling back to MACY-served streams only.';
    }
    return `Router QoS configured (${this.provider}) for Macy TV MAC ${this.config.tvMac} only.`;
  }

  isConfigured() {
    return SUPPORTED_PROVIDERS.has(this.provider) && Boolean(this.url);
  }

  getStatus() {
    const configured = Boolean(this.provider || this.url);
    const supported = this.isConfigured() && !this.lastError;
    return {
      configured,
      supported,
      active: this.active,
      provider: this.provider || 'none',
      fallback: !this.active,
      message: this.lastMessage,
      error: this.lastError,
    };
  }

  _buildAuthHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    } else if (this.user || this.pass) {
      const b64 = Buffer.from(`${this.user}:${this.pass}`).toString('base64');
      headers.Authorization = `Basic ${b64}`;
    }
    return headers;
  }

  async applyLimit(target, preset) {
    // Hard target guard before touching any router API
    const checked = assertTargetAllowed(
      { targetIp: target?.ip, targetMac: target?.mac },
      { tvIp: this.config.tvIp, tvMac: this.config.tvMac }
    );

    if (!this.isConfigured()) {
      this.active = false;
      this.lastMessage = this._defaultMessage();
      return this.getStatus();
    }

    const safeRateBps = clampRateBps(preset?.rateBps);
    const rateKbps = Math.round(safeRateBps / 1000);

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);

      let payload;
      if (this.provider === 'openwrt-ubus') {
        payload = {
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'call',
          params: [
            this.token || '00000000000000000000000000000000',
            'qos_mac',
            'set_limit',
            {
              mac: checked.mac,
              ip: checked.ip,
              download_kbps: rateKbps,
              upload_kbps: rateKbps,
              delay_ms: Number(preset?.delayMs) || 0,
            },
          ],
        };
      } else {
        payload = {
          action: 'apply_mac_qos',
          targetMac: checked.mac,
          targetIp: checked.ip,
          preset: preset?.id || 'mild',
          rateBps: safeRateBps,
          rateKbps,
          delayMs: Number(preset?.delayMs) || 0,
        };
      }

      const res = await this.fetchFn(this.url, {
        method: 'POST',
        headers: this._buildAuthHeaders(),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`Router QoS HTTP ${res.status}`);
      }

      this.active = true;
      this.lastError = null;
      this.lastMessage = `Router QoS per-MAC limit active on ${checked.mac} (${rateKbps} kbps).`;
      return this.getStatus();
    } catch (err) {
      this.active = false;
      this.lastError = err.message || 'Router QoS request failed.';
      this.lastMessage = `Router QoS unsupported or unreachable (${this.lastError}). Honest fallback: shaping MACY-served streams only.`;
      return this.getStatus();
    }
  }

  async clearLimit(target) {
    const checked = assertTargetAllowed(
      { targetIp: target?.ip, targetMac: target?.mac },
      { tvIp: this.config.tvIp, tvMac: this.config.tvMac }
    );

    if (!this.isConfigured()) {
      this.active = false;
      this.lastMessage = this._defaultMessage();
      return this.getStatus();
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);

      const payload =
        this.provider === 'openwrt-ubus'
          ? {
              jsonrpc: '2.0',
              id: Date.now(),
              method: 'call',
              params: [
                this.token || '00000000000000000000000000000000',
                'qos_mac',
                'clear_limit',
                { mac: checked.mac, ip: checked.ip },
              ],
            }
          : {
              action: 'remove_mac_qos',
              targetMac: checked.mac,
              targetIp: checked.ip,
            };

      const res = await this.fetchFn(this.url, {
        method: 'POST',
        headers: this._buildAuthHeaders(),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`Router QoS clear HTTP ${res.status}`);
      }

      this.active = false;
      this.lastError = null;
      this.lastMessage = `Router QoS per-MAC rule removed for ${checked.mac}.`;
      return this.getStatus();
    } catch (err) {
      this.active = false;
      this.lastError = err.message || 'Router QoS clear failed.';
      this.lastMessage = `Router QoS clear returned error (${this.lastError}); MACY stream shaping is OFF.`;
      return this.getStatus();
    }
  }
}

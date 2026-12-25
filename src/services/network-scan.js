import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function normalizeMac(mac) {
  return String(mac || '')
    .trim()
    .toLowerCase()
    .replace(/-/g, ':');
}

export function parseArpTable(output, config = {}) {
  const targetIp = config.tvIp || '';
  const targetMac = normalizeMac(config.tvMac || '');
  const devices = [];
  const seen = new Set();

  const lines = String(output || '').split(/\r?\n/);
  for (const line of lines) {
    // Matches Windows `192.168.1.244   4c-6b-b8-e6-2c-75   dynamic` and Unix `(192.168.1.244) at 4c:6b:b8:e6:2c:75`
    const winMatch = line.match(/^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F-]{17})\s+(\w+)/);
    const unixMatch = line.match(/\((\d{1,3}(?:\.\d{1,3}){3})\)\s+at\s+([0-9a-fA-F:]{11,17})/);
    const match = winMatch || unixMatch;
    if (!match) continue;

    const ip = match[1];
    const mac = normalizeMac(match[2]);
    if (ip.startsWith('224.') || ip.startsWith('239.') || ip.endsWith('.255') || mac === 'ff:ff:ff:ff:ff:ff') {
      continue;
    }
    if (seen.has(ip)) continue;
    seen.add(ip);

    const isTv = ip === targetIp || (targetMac && mac === targetMac);
    devices.push({
      ip,
      mac,
      type: winMatch ? winMatch[3].toLowerCase() : 'dynamic',
      label: isTv ? config.tvName || 'Macy TV' : 'LAN Device',
      isTv,
      isHost: false,
    });
  }

  return devices;
}

export class NetworkScanService {
  constructor(config) {
    this.config = config;
    this.cache = [];
    this.cacheExpiresAt = 0;
  }

  async scan({ force = false } = {}) {
    const now = Date.now();
    if (!force && this.cache.length > 0 && now < this.cacheExpiresAt) {
      return this.cache;
    }

    let parsed = [];
    try {
      const { stdout } = await execFileAsync('arp', ['-a'], { timeout: 4000 });
      parsed = parseArpTable(stdout, this.config);
    } catch {
      parsed = [];
    }

    const hostEntry = {
      ip: this.config.publicHost,
      mac: 'local',
      type: 'host',
      label: `${os.hostname()} (MACY Host)`,
      isTv: false,
      isHost: true,
    };

    const result = [hostEntry, ...parsed];
    if (this.config.mockTv && !result.some((d) => d.isTv)) {
      result.push({
        ip: this.config.tvIp,
        mac: normalizeMac(this.config.tvMac),
        type: 'mock',
        label: `${this.config.tvName} (Mock)`,
        isTv: true,
        isHost: false,
      });
    }

    result.sort((a, b) => {
      if (a.isTv !== b.isTv) return a.isTv ? -1 : 1;
      if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
      return a.ip.localeCompare(b.ip, undefined, { numeric: true });
    });

    this.cache = result;
    this.cacheExpiresAt = now + 30 * 1000;
    return result;
  }
}

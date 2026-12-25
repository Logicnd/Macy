import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_VERSION = '0.1.1.0';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

export function parseEnvContent(content) {
  const result = {};
  const lines = String(content || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export function loadDotEnv(envPath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(envPath)) return false;
  const content = fs.readFileSync(envPath, 'utf8');
  const parsed = parseEnvContent(content);
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
  return true;
}

export function detectLanIp() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue;
      let priority = 3;
      if (addr.address.startsWith('192.168.')) priority = 0;
      else if (addr.address.startsWith('10.')) priority = 1;
      else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(addr.address)) priority = 2;
      if (/vEthernet|WSL|Docker|VirtualBox|VMware/i.test(name)) priority += 5;
      candidates.push({ address: addr.address, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates.length > 0 ? candidates[0].address : '127.0.0.1';
}

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function parseNumber(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function parseDirList(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => path.resolve(entry));
}

export function loadConfig(overrides = {}) {
  loadDotEnv();
  const env = process.env;
  const detectedIp = detectLanIp();

  const config = {
    version: APP_VERSION,
    port: parseNumber(overrides.port ?? env.PORT, 8765),
    host: overrides.host ?? env.HOST ?? '0.0.0.0',
    publicHost: (overrides.publicHost ?? env.PUBLIC_HOST ?? '').trim() || detectedIp,
    tvName: overrides.tvName ?? env.TV_NAME ?? 'Macy TV',
    tvIp: overrides.tvIp ?? env.TV_IP ?? '192.168.1.244',
    tvMac: overrides.tvMac ?? env.TV_MAC ?? '4c:6b:b8:e6:2c:75',
    mockTv: overrides.mockTv !== undefined ? Boolean(overrides.mockTv) : parseBool(env.MOCK_TV, false),
    pairPin: String(overrides.pairPin ?? env.PAIR_PIN ?? '').trim(),
    mediaDirs: overrides.mediaDirs ?? parseDirList(env.MEDIA_DIRS),
    screensaverDir: (overrides.screensaverDir ?? env.SCREENSAVER_DIR ?? '').trim(),
    screensaverIdleSec: parseNumber(overrides.screensaverIdleSec ?? env.SCREENSAVER_IDLE_SEC, 300),
    weatherLat: parseNumber(overrides.weatherLat ?? env.WEATHER_LAT, 51.5074),
    weatherLon: parseNumber(overrides.weatherLon ?? env.WEATHER_LON, -0.1278),
    weatherLocation: overrides.weatherLocation ?? env.WEATHER_LOCATION ?? 'London',
    ollamaEnabled:
      overrides.ollamaEnabled !== undefined
        ? Boolean(overrides.ollamaEnabled)
        : parseBool(env.OLLAMA_ENABLED, false),
    ollamaUrl: (overrides.ollamaUrl ?? env.OLLAMA_URL ?? 'http://127.0.0.1:11434').replace(/\/+$/, ''),
    ollamaModel: overrides.ollamaModel ?? env.OLLAMA_MODEL ?? 'qwen2.5:1.5b',
    routerQosProvider: String(overrides.routerQosProvider ?? env.ROUTER_QOS_PROVIDER ?? '').trim().toLowerCase(),
    routerQosUrl: String(overrides.routerQosUrl ?? env.ROUTER_QOS_URL ?? '').trim(),
    routerQosToken: String(overrides.routerQosToken ?? env.ROUTER_QOS_TOKEN ?? '').trim(),
    routerQosUser: String(overrides.routerQosUser ?? env.ROUTER_QOS_USER ?? '').trim(),
    routerQosPass: String(overrides.routerQosPass ?? env.ROUTER_QOS_PASS ?? '').trim(),
    rootDir: ROOT_DIR,
    dataDir: overrides.dataDir ?? DATA_DIR,
    publicDir: PUBLIC_DIR,
  };

  return config;
}

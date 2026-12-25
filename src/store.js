import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export function createStore(baseDir = DATA_DIR) {
  function ensureDir(dir = baseDir) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  function filePath(name) {
    const safeName = name.endsWith('.json') ? name : `${name}.json`;
    return path.join(baseDir, safeName);
  }

  function readJson(name, fallback) {
    const target = filePath(name);
    if (!fs.existsSync(target)) return fallback;
    try {
      const raw = fs.readFileSync(target, 'utf8');
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function writeJson(name, data) {
    ensureDir(baseDir);
    const target = filePath(name);
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(temp, target);
    return data;
  }

  return {
    baseDir,
    ensureDir,
    filePath,
    readJson,
    writeJson,
  };
}

const defaultStore = createStore();
export const ensureDir = defaultStore.ensureDir;
export const readJson = defaultStore.readJson;
export const writeJson = defaultStore.writeJson;

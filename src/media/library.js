import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const VIDEO_EXTS = new Map([
  ['.mp4', 'video/mp4'],
  ['.mkv', 'video/x-matroska'],
  ['.webm', 'video/webm'],
  ['.avi', 'video/x-msvideo'],
  ['.mov', 'video/quicktime'],
  ['.m4v', 'video/mp4'],
  ['.ts', 'video/mp2t'],
]);

const AUDIO_EXTS = new Map([
  ['.mp3', 'audio/mpeg'],
  ['.flac', 'audio/flac'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.m4a', 'audio/mp4'],
  ['.aac', 'audio/aac'],
  ['.opus', 'audio/opus'],
]);

const IMAGE_EXTS = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
]);

const SKIP_DIRS = new Set(['node_modules', '.git', '$RECYCLE.BIN', 'System Volume Information', '.cache']);

export function classifyMediaFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return { mediaType: 'video', mimeType: VIDEO_EXTS.get(ext) };
  if (AUDIO_EXTS.has(ext)) return { mediaType: 'audio', mimeType: AUDIO_EXTS.get(ext) };
  if (IMAGE_EXTS.has(ext)) return { mediaType: 'image', mimeType: IMAGE_EXTS.get(ext) };
  return null;
}

export function mediaIdForPath(filePath) {
  return crypto.createHash('sha1').update(path.resolve(filePath).toLowerCase()).digest('hex').slice(0, 12);
}

export function srtToVtt(srtText) {
  const normalized = String(srtText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const converted = normalized.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${converted.trim()}\n`;
}

function findSidecarSubtitle(filePath) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  const candidates = [
    path.join(dir, `${base}.srt`),
    path.join(dir, `${base}.vtt`),
    path.join(dir, `${base}.en.srt`),
    path.join(dir, `${base}.en.vtt`),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function walkDirectory(rootDir, results = [], maxFiles = 5000) {
  if (results.length >= maxFiles || !fs.existsSync(rootDir)) return results;
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (results.length >= maxFiles) break;
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkDirectory(fullPath, results, maxFiles);
    } else if (entry.isFile()) {
      const classified = classifyMediaFile(fullPath);
      if (classified) {
        results.push({ fullPath, ...classified });
      }
    }
  }
  return results;
}

export class MediaLibrary {
  constructor(config, store) {
    this.config = config;
    this.store = store;
    this.thumbsDir = path.join(config.dataDir, 'thumbs');
    this.data = this.store.readJson('library', {
      lastScannedAt: null,
      items: [],
    });
    this.itemsById = new Map();
    for (const item of this.data.items) {
      this.itemsById.set(item.id, item);
    }
  }

  _save() {
    this.data.items = Array.from(this.itemsById.values()).sort((a, b) =>
      a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' })
    );
    this.store.writeJson('library', this.data);
  }

  scan(extraDirs = []) {
    const dirs = Array.from(new Set([...(this.config.mediaDirs || []), ...extraDirs].filter(Boolean)));
    const found = [];
    for (const dir of dirs) {
      walkDirectory(dir, found);
    }

    const nextMap = new Map();
    for (const entry of found) {
      const id = mediaIdForPath(entry.fullPath);
      const existing = this.itemsById.get(id);
      let stat;
      try {
        stat = fs.statSync(entry.fullPath);
      } catch {
        continue;
      }
      const subtitlePath = entry.mediaType === 'video' ? findSidecarSubtitle(entry.fullPath) : null;
      const title = path.basename(entry.fullPath, path.extname(entry.fullPath));

      nextMap.set(id, {
        id,
        title,
        fileName: path.basename(entry.fullPath),
        path: path.resolve(entry.fullPath),
        mediaType: entry.mediaType,
        mimeType: entry.mimeType,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        subtitlePath: subtitlePath ? path.resolve(subtitlePath) : null,
        subtitleFormat: subtitlePath ? path.extname(subtitlePath).slice(1).toLowerCase() : null,
        resumeSec: existing?.resumeSec || 0,
        durationSec: existing?.durationSec || 0,
        lastPlayedAt: existing?.lastPlayedAt || null,
      });
    }

    this.itemsById = nextMap;
    this.data.lastScannedAt = new Date().toISOString();
    this._save();

    return {
      ok: true,
      scannedDirs: dirs,
      count: this.itemsById.size,
      lastScannedAt: this.data.lastScannedAt,
    };
  }

  list({ q = '', type = 'all', limit = 250 } = {}) {
    const query = String(q || '').trim().toLowerCase();
    const filterType = String(type || 'all').toLowerCase();
    let items = this.data.items;

    if (filterType && filterType !== 'all') {
      items = items.filter((item) => item.mediaType === filterType);
    }
    if (query) {
      items = items.filter(
        (item) =>
          item.title.toLowerCase().includes(query) ||
          item.fileName.toLowerCase().includes(query)
      );
    }

    return {
      lastScannedAt: this.data.lastScannedAt,
      mediaDirs: this.config.mediaDirs,
      total: items.length,
      items: items.slice(0, limit).map((item) => this.toPublic(item)),
    };
  }

  toPublic(item) {
    return {
      id: item.id,
      title: item.title,
      fileName: item.fileName,
      mediaType: item.mediaType,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      modifiedAt: item.modifiedAt,
      hasSubtitle: Boolean(item.subtitlePath),
      subtitleFormat: item.subtitleFormat,
      resumeSec: item.resumeSec || 0,
      durationSec: item.durationSec || 0,
      lastPlayedAt: item.lastPlayedAt || null,
      streamUrl: `/media/stream/${item.id}`,
      thumbUrl: `/media/thumb/${item.id}`,
      subtitleUrl: item.subtitlePath ? `/media/subtitle/${item.id}` : null,
    };
  }

  getById(id) {
    return this.itemsById.get(id) || null;
  }

  search(query, type = 'all') {
    return this.list({ q: query, type }).items;
  }

  getScreensaverPhotos() {
    if (this.config.screensaverDir && fs.existsSync(this.config.screensaverDir)) {
      const photos = [];
      walkDirectory(this.config.screensaverDir, photos, 500);
      return photos
        .filter((p) => p.mediaType === 'image')
        .map((p, idx) => ({
          id: mediaIdForPath(p.fullPath),
          title: path.basename(p.fullPath, path.extname(p.fullPath)),
          url: `/media/screensaver/${idx}`,
          filePath: p.fullPath,
          mimeType: p.mimeType,
        }));
    }

    return this.data.items
      .filter((item) => item.mediaType === 'image')
      .map((item) => ({
        id: item.id,
        title: item.title,
        url: `/media/stream/${item.id}`,
        filePath: item.path,
        mimeType: item.mimeType,
      }));
  }

  updateResume(id, positionSec, durationSec = 0) {
    const item = this.itemsById.get(id);
    if (!item) return null;
    const pos = Math.max(0, Math.floor(Number(positionSec) || 0));
    const dur = Math.max(0, Math.floor(Number(durationSec) || item.durationSec || 0));
    item.resumeSec = dur > 0 && pos >= dur - 5 ? 0 : pos;
    if (dur > 0) item.durationSec = dur;
    item.lastPlayedAt = new Date().toISOString();
    this._save();
    return this.toPublic(item);
  }

  async ensureThumbnail(item) {
    if (!item || !fs.existsSync(item.path)) return null;
    if (item.mediaType === 'image') {
      return { filePath: item.path, mimeType: item.mimeType };
    }
    if (item.mediaType !== 'video') return null;

    this.store.ensureDir(this.thumbsDir);
    const thumbPath = path.join(this.thumbsDir, `${item.id}.jpg`);
    if (fs.existsSync(thumbPath)) {
      return { filePath: thumbPath, mimeType: 'image/jpeg' };
    }

    const attempts = ['00:00:05', '00:00:01'];
    for (const timestamp of attempts) {
      try {
        await execFileAsync(
          'ffmpeg',
          ['-y', '-ss', timestamp, '-i', item.path, '-vframes', '1', '-vf', 'scale=320:-1', thumbPath],
          { timeout: 10000 }
        );
        if (fs.existsSync(thumbPath)) {
          return { filePath: thumbPath, mimeType: 'image/jpeg' };
        }
      } catch {
        // Try fallback timestamp or return null if ffmpeg unavailable
      }
    }
    return null;
  }
}

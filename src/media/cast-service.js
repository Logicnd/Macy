import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { needsTranscode } from './transcode.js';

function guessMimeFromUrl(url, mediaType = 'video') {
  const clean = String(url || '').split('?')[0].toLowerCase();
  if (clean.endsWith('.mp4') || clean.endsWith('.m4v')) return { mimeType: 'video/mp4', mediaType: 'video' };
  if (clean.endsWith('.mkv')) return { mimeType: 'video/x-matroska', mediaType: 'video' };
  if (clean.endsWith('.webm')) return { mimeType: 'video/webm', mediaType: 'video' };
  if (clean.endsWith('.mp3')) return { mimeType: 'audio/mpeg', mediaType: 'audio' };
  if (clean.endsWith('.flac')) return { mimeType: 'audio/flac', mediaType: 'audio' };
  if (clean.endsWith('.wav')) return { mimeType: 'audio/wav', mediaType: 'audio' };
  if (clean.endsWith('.ogg')) return { mimeType: 'audio/ogg', mediaType: 'audio' };
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return { mimeType: 'image/jpeg', mediaType: 'image' };
  if (clean.endsWith('.png')) return { mimeType: 'image/png', mediaType: 'image' };
  if (clean.endsWith('.webp')) return { mimeType: 'image/webp', mediaType: 'image' };
  if (mediaType === 'audio') return { mimeType: 'audio/mpeg', mediaType: 'audio' };
  if (mediaType === 'image') return { mimeType: 'image/jpeg', mediaType: 'image' };
  return { mimeType: 'video/mp4', mediaType: 'video' };
}

export class CastService extends EventEmitter {
  constructor(config, tv, library) {
    super();
    this.config = config;
    this.tv = tv;
    this.library = library;
    this.queue = [];
    this.currentIndex = -1;

    this.tv.on('ended', async (media) => {
      if (media?.id) {
        this.library.updateResume(media.id, 0, this.tv.getState().durationSec);
      }
      if (this.currentIndex >= 0 && this.currentIndex + 1 < this.queue.length) {
        try {
          await this.next();
        } catch {
          // Ignore auto-advance errors
        }
      }
    });
  }

  getLanBaseUrl() {
    return `http://${this.config.publicHost}:${this.config.port}`;
  }

  buildQueueEntryFromLibrary(item, { forceTranscode = false } = {}) {
    const base = this.getLanBaseUrl();
    const transcode = Boolean(forceTranscode) || needsTranscode(item);
    const startSec = item.resumeSec || 0;
    const url = transcode
      ? `${base}/media/transcode/${item.id}${startSec > 0 ? `?start=${startSec}` : ''}`
      : `${base}/media/stream/${item.id}`;
    return {
      source: 'library',
      id: item.id,
      title: item.title,
      url,
      mediaType: item.mediaType,
      mimeType: transcode ? (item.mediaType === 'audio' ? 'audio/aac' : 'video/mp4') : item.mimeType,
      transcoded: transcode,
      subtitleUrl: item.subtitlePath ? `${base}/media/subtitle/${item.id}?format=raw` : null,
      durationSec: item.durationSec || 0,
      resumeSec: startSec,
    };
  }

  buildQueueEntryFromUrl(url, { title = '', mediaType = 'video' } = {}) {
    const trimmed = String(url || '').trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error('Only http:// and https:// URLs can be cast.');
    }
    const guessed = guessMimeFromUrl(trimmed, mediaType);
    let derivedTitle = title;
    if (!derivedTitle) {
      try {
        derivedTitle = path.basename(new URL(trimmed).pathname) || trimmed;
      } catch {
        derivedTitle = trimmed;
      }
    }
    return {
      source: 'url',
      id: null,
      title: derivedTitle,
      url: trimmed,
      mediaType: guessed.mediaType,
      mimeType: guessed.mimeType,
      subtitleUrl: null,
      durationSec: 0,
      resumeSec: 0,
    };
  }

  getQueueState() {
    return {
      currentIndex: this.currentIndex,
      items: this.queue.map((item, index) => ({ ...item, index })),
    };
  }

  _emitQueue() {
    this.emit('queue', this.getQueueState());
  }

  saveCurrentResume() {
    const state = this.tv.getState();
    if (state.currentMedia?.id && state.positionSec > 0) {
      this.library.updateResume(state.currentMedia.id, state.positionSec, state.durationSec);
    }
  }

  async castLibraryItem(id, { resume = true, enqueue = true, forceTranscode = false } = {}) {
    const item = this.library.getById(id);
    if (!item) {
      throw new Error(`Media item not found: ${id}`);
    }
    this.saveCurrentResume();
    const entry = this.buildQueueEntryFromLibrary(item, { forceTranscode });
    const startSec = resume ? item.resumeSec || 0 : 0;

    if (enqueue) {
      const existingIdx = this.queue.findIndex((q) => q.id === id);
      if (existingIdx >= 0) {
        this.currentIndex = existingIdx;
      } else {
        this.queue.push(entry);
        this.currentIndex = this.queue.length - 1;
      }
      this._emitQueue();
    }

    const result = await this.tv.cast({ ...entry, startSec });
    this.library.updateResume(id, startSec, item.durationSec || 0);
    return { ...result, item: entry, startSec, queue: this.getQueueState() };
  }

  async castUrl(url, { title = '', mediaType = 'video', enqueue = true } = {}) {
    this.saveCurrentResume();
    const entry = this.buildQueueEntryFromUrl(url, { title, mediaType });
    if (enqueue) {
      this.queue.push(entry);
      this.currentIndex = this.queue.length - 1;
      this._emitQueue();
    }
    const result = await this.tv.cast(entry);
    return { ...result, item: entry, queue: this.getQueueState() };
  }

  addToQueue({ id = null, url = '', title = '', mediaType = 'video' } = {}) {
    let entry;
    if (id) {
      const item = this.library.getById(id);
      if (!item) throw new Error(`Media item not found: ${id}`);
      entry = this.buildQueueEntryFromLibrary(item);
    } else if (url) {
      entry = this.buildQueueEntryFromUrl(url, { title, mediaType });
    } else {
      throw new Error('Provide either id or url to enqueue.');
    }
    this.queue.push(entry);
    if (this.currentIndex === -1) this.currentIndex = 0;
    this._emitQueue();
    return this.getQueueState();
  }

  removeFromQueue(index) {
    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.queue.length) {
      throw new Error(`Invalid queue index: ${index}`);
    }
    this.queue.splice(idx, 1);
    if (this.queue.length === 0) {
      this.currentIndex = -1;
    } else if (idx < this.currentIndex) {
      this.currentIndex -= 1;
    } else if (this.currentIndex >= this.queue.length) {
      this.currentIndex = this.queue.length - 1;
    }
    this._emitQueue();
    return this.getQueueState();
  }

  clearQueue() {
    this.queue = [];
    this.currentIndex = -1;
    this._emitQueue();
    return this.getQueueState();
  }

  async playIndex(index) {
    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.queue.length) {
      throw new Error(`Invalid queue index: ${index}`);
    }
    this.saveCurrentResume();
    this.currentIndex = idx;
    const entry = this.queue[idx];
    this._emitQueue();
    const result = await this.tv.cast(entry);
    return { ...result, item: entry, queue: this.getQueueState() };
  }

  async next() {
    if (this.queue.length === 0) return { ok: false, message: 'Queue is empty.' };
    const nextIdx = this.currentIndex + 1;
    if (nextIdx >= this.queue.length) {
      return { ok: false, message: 'Already at the end of the queue.' };
    }
    return this.playIndex(nextIdx);
  }

  async prev() {
    if (this.queue.length === 0) return { ok: false, message: 'Queue is empty.' };
    const prevIdx = Math.max(0, this.currentIndex - 1);
    return this.playIndex(prevIdx);
  }
}

export function streamFile(req, res, filePath, mimeType = 'application/octet-stream') {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('File not found');
    return;
  }

  const total = stat.size;
  const rangeHeader = req.headers.range;
  const baseHeaders = {
    'Content-Type': mimeType,
    'Accept-Ranges': 'bytes',
    'transferMode.dlna.org': 'Streaming',
    'contentFeatures.dlna.org': 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000',
  };

  if (rangeHeader) {
    const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Length': total,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

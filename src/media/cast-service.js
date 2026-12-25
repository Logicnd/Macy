import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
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
    const base = this.getLanBaseUrl();
    const proxiedUrl = `${base}/media/proxy?src=${encodeURIComponent(trimmed)}`;
    return {
      source: 'url',
      id: null,
      title: derivedTitle,
      url: proxiedUrl,
      upstreamUrl: trimmed,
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

export function streamFile(req, res, filePath, mimeType = 'application/octet-stream', { pipeFn = null } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('File not found');
    return;
  }

  const pipeOut = (source) => (typeof pipeFn === 'function' ? pipeFn(req, source, res) : source.pipe(res));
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
    pipeOut(fs.createReadStream(filePath, { start, end }));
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
  pipeOut(fs.createReadStream(filePath));
}

function isBlockedProxyHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  if (!host) return true;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return true;
  if (host === '0.0.0.0' || host.startsWith('169.254.')) return true;
  return false;
}

export function streamProxiedUrl(req, res, targetUrl, { pipeFn = null, redirectDepth = 0 } = {}) {
  if (redirectDepth > 4) {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Too many upstream redirects');
    return;
  }

  let parsed;
  try {
    parsed = new URL(String(targetUrl || '').trim());
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Invalid proxy URL');
    return;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Only http/https proxy URLs are supported');
    return;
  }

  if (isBlockedProxyHost(parsed.hostname)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Proxy to loopback or link-local metadata host is forbidden');
    return;
  }

  const client = parsed.protocol === 'https:' ? https : http;
  const forwardHeaders = {
    'User-Agent': 'MACY-StreamProxy/0.1.1',
  };
  if (req.headers.range) {
    forwardHeaders.Range = req.headers.range;
  }

  const upstreamReq = client.request(
    parsed,
    {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: forwardHeaders,
      timeout: 15000,
    },
    (upstreamRes) => {
      const status = upstreamRes.statusCode || 502;
      if ([301, 302, 303, 307, 308].includes(status) && upstreamRes.headers.location) {
        upstreamRes.resume();
        const nextUrl = new URL(upstreamRes.headers.location, parsed).toString();
        streamProxiedUrl(req, res, nextUrl, { pipeFn, redirectDepth: redirectDepth + 1 });
        return;
      }

      const headers = {
        'Content-Type': upstreamRes.headers['content-type'] || guessMimeFromUrl(parsed.toString()).mimeType,
        'Cache-Control': 'no-store',
        'transferMode.dlna.org': 'Streaming',
      };
      if (upstreamRes.headers['content-length']) {
        headers['Content-Length'] = upstreamRes.headers['content-length'];
      }
      if (upstreamRes.headers['content-range']) {
        headers['Content-Range'] = upstreamRes.headers['content-range'];
      }
      if (upstreamRes.headers['accept-ranges']) {
        headers['Accept-Ranges'] = upstreamRes.headers['accept-ranges'];
      }

      res.writeHead(status, headers);
      if (req.method === 'HEAD') {
        upstreamRes.resume();
        res.end();
        return;
      }

      if (typeof pipeFn === 'function') {
        pipeFn(req, upstreamRes, res);
      } else {
        upstreamRes.pipe(res);
      }
    }
  );

  upstreamReq.on('timeout', () => {
    upstreamReq.destroy(new Error('Upstream proxy timeout'));
  });

  upstreamReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('Upstream media stream unreachable');
  });

  req.on('close', () => {
    if (!upstreamReq.destroyed) upstreamReq.destroy();
  });

  upstreamReq.end();
}

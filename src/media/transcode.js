import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const TRANSCODE_EXTS = new Set([
  '.mkv',
  '.avi',
  '.mov',
  '.ts',
  '.wmv',
  '.flv',
  '.m2ts',
  '.flac',
  '.opus',
]);

export function needsTranscode(item) {
  if (!item) return false;
  if (item.mediaType === 'image') return false;
  const target = item.path || item.fileName || '';
  const ext = path.extname(String(target)).toLowerCase();
  return TRANSCODE_EXTS.has(ext);
}

export function buildFfmpegArgs(inputPath, { mediaType = 'video', startSec = 0 } = {}) {
  const args = ['-hide_banner', '-loglevel', 'error'];
  const start = Math.max(0, Math.floor(Number(startSec) || 0));
  if (start > 0) {
    args.push('-ss', String(start));
  }
  args.push('-i', String(inputPath));

  if (mediaType === 'audio') {
    args.push('-vn', '-c:a', 'aac', '-b:a', '192k', '-f', 'adts', 'pipe:1');
  } else {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ac',
      '2',
      '-movflags',
      'frag_keyframe+empty_moov+faststart',
      '-f',
      'mp4',
      'pipe:1'
    );
  }
  return args;
}

export function streamTranscoded(req, res, filePath, { mediaType = 'video', startSec = 0, pipeFn = null } = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('File not found');
    return;
  }

  const contentType = mediaType === 'audio' ? 'audio/aac' : 'video/mp4';
  const args = buildFfmpegArgs(filePath, { mediaType, startSec });

  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'transferMode.dlna.org': 'Streaming',
    'contentFeatures.dlna.org': 'DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01700000000000000000000000000000',
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'ignore'] });

  const killProc = () => {
    if (!proc.killed) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  };

  proc.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('ffmpeg transcode unavailable');
  });

  req.on('close', killProc);
  res.on('close', killProc);
  if (typeof pipeFn === 'function') {
    pipeFn(req, proc.stdout, res);
  } else {
    proc.stdout.pipe(res);
  }
}

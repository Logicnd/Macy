import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_VERSION, loadConfig } from './config.js';
import { createStore } from './store.js';
import { TvController } from './tv/controller.js';
import { TvLiveStream } from './tv/live-stream.js';
import { MediaLibrary, srtToVtt } from './media/library.js';
import { CastService, streamFile, streamProxiedUrl } from './media/cast-service.js';
import { streamTranscoded } from './media/transcode.js';
import { executeCommand } from './commands/executor.js';
import { WeatherService } from './services/weather.js';
import { SystemStatsService } from './services/system-stats.js';
import { NetworkScanService } from './services/network-scan.js';
import { speakOnHost } from './services/tts.js';
import { AutomationsEngine } from './automations/engine.js';
import { PairingService, isLanAddress, normalizeIp } from './auth/pairing.js';
import { TrafficShaperService } from './traffic/shaper.js';
import { RouterQosAdapter } from './traffic/router-qos.js';
import { TvProbeSidecar } from './traffic/probe.js';

const STATIC_MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.webmanifest', 'application/manifest+json'],
]);

const FOLDER_ROUTES = new Map([
  ['/', 'dashboard/index.html'],
  ['/dashboard/', 'dashboard/index.html'],
  ['/tv-view/', 'tv-view/index.html'],
  ['/library/', 'library/index.html'],
  ['/automations/', 'automations/index.html'],
  ['/remote/', 'remote/index.html'],
  ['/screensaver/', 'screensaver/index.html'],
]);

const FOLDER_REDIRECTS = new Set(['/dashboard', '/tv-view', '/library', '/automations', '/remote', '/screensaver']);

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': contentType });
  res.end(text);
}

async function readJsonBody(req, limitBytes = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) {
      throw new Error('Request body too large.');
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function safeStaticPath(publicDir, urlPath) {
  const decoded = decodeURIComponent(urlPath);
  const rel = decoded.replace(/^\/+/, '');
  const resolved = path.resolve(publicDir, rel);
  const base = path.resolve(publicDir);
  if (!resolved.startsWith(base + path.sep) && resolved !== base) {
    return null;
  }
  return resolved;
}

export function createMacyServer(configOverrides = {}) {
  const config = loadConfig(configOverrides);
  const store = createStore(config.dataDir);
  store.ensureDir();

  const tv = new TvController(config, store);
  const liveStream = new TvLiveStream({ tv });
  const library = new MediaLibrary(config, store);
  const cast = new CastService(config, tv, library);
  const weather = new WeatherService(config);
  const systemStats = new SystemStatsService(config);
  const networkScan = new NetworkScanService(config);
  const pairing = new PairingService(config, store);
  const routerQos = new RouterQosAdapter(config);
  const tvProbe = new TvProbeSidecar(config);
  const traffic = new TrafficShaperService(config, store, { routerQos, probe: tvProbe });
  tvProbe.setBitrateProvider(() => traffic.getCurrentBitrateKbps());
  if (config.startProbe !== false) {
    tvProbe.start();
  }

  const sseClients = new Set();
  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  let automations;
  const runCommand = (text) =>
    executeCommand(text, {
      config,
      tv,
      cast,
      library,
      automations,
      weather,
      systemStats,
      networkScan,
      broadcast,
    });

  automations = new AutomationsEngine(config, store, {
    tv,
    cast,
    library,
    broadcast,
    runCommand,
  });

  tv.on('state', (state) => broadcast('tv_state', state));
  tv.on('notify', (payload) => broadcast('tv_notify', payload));
  cast.on('queue', (queue) => broadcast('queue', queue));
  traffic.on('change', (state) => broadcast('traffic_state', state));
  tvProbe.on('sample', () => broadcast('traffic_state', traffic.getStatus()));

  function requireAuth(req, res) {
    if (!isLanAddress(req.socket?.remoteAddress || '')) {
      sendJson(res, 403, { ok: false, error: 'LAN access only.' });
      return false;
    }
    if (!pairing.isAuthorized(req)) {
      sendJson(res, 401, { ok: false, error: 'Pairing required. Enter the 6-digit PIN in the remote app.' });
      return false;
    }
    return true;
  }

  function serveFile(res, filePath, contentType) {
    if (!filePath || !fs.existsSync(filePath)) {
      sendText(res, 404, 'Not found');
      return;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      sendText(res, 404, 'Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': contentType.startsWith('text/html') ? 'no-cache' : 'public, max-age=60',
    });
    fs.createReadStream(filePath).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const host = req.headers.host || `${config.publicHost}:${config.port}`;
    const url = new URL(req.url || '/', `http://${host}`);
    const pathname = url.pathname;
    const clientIp = normalizeIp(req.socket?.remoteAddress || '');

    try {
      // Allow same-LAN access; block external public IPs for safety
      if (!isLanAddress(clientIp)) {
        sendJson(res, 403, { ok: false, error: 'Access restricted to local network.' });
        return;
      }

      // Folder redirects for clean trailing slashes
      if (method === 'GET' && FOLDER_REDIRECTS.has(pathname)) {
        res.writeHead(302, { Location: `${pathname}/` });
        res.end();
        return;
      }

      // Media streaming endpoints (unauthenticated on LAN so TV DLNA renderer can pull files)
      const pipeShaped = (r, source, out) => traffic.pipeMediaStream(r, source, out);

      if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/media/stream/')) {
        const id = pathname.slice('/media/stream/'.length);
        const item = library.getById(id);
        if (!item) return sendText(res, 404, 'Media item not found');
        return streamFile(req, res, item.path, item.mimeType, { pipeFn: pipeShaped });
      }

      if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/media/transcode/')) {
        const id = pathname.slice('/media/transcode/'.length);
        const item = library.getById(id);
        if (!item) return sendText(res, 404, 'Media item not found');
        const startSec = Math.max(0, Number(url.searchParams.get('start')) || 0);
        return streamTranscoded(req, res, item.path, { mediaType: item.mediaType, startSec, pipeFn: pipeShaped });
      }

      if ((method === 'GET' || method === 'HEAD') && pathname === '/media/proxy') {
        const src = url.searchParams.get('src') || '';
        if (!src) return sendText(res, 400, 'Missing src query parameter');
        return streamProxiedUrl(req, res, src, { pipeFn: pipeShaped });
      }

      if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/media/subtitle/')) {
        const id = pathname.slice('/media/subtitle/'.length);
        const item = library.getById(id);
        if (!item || !item.subtitlePath || !fs.existsSync(item.subtitlePath)) {
          return sendText(res, 404, 'Subtitle not found');
        }
        const raw = fs.readFileSync(item.subtitlePath, 'utf8');
        const format = url.searchParams.get('format');
        if (format === 'raw' || item.subtitleFormat === 'vtt') {
          const mime = item.subtitleFormat === 'vtt' ? 'text/vtt; charset=utf-8' : 'application/x-subrip; charset=utf-8';
          return sendText(res, 200, raw, mime);
        }
        return sendText(res, 200, srtToVtt(raw), 'text/vtt; charset=utf-8');
      }

      if (method === 'GET' && pathname.startsWith('/media/thumb/')) {
        const id = pathname.slice('/media/thumb/'.length);
        const item = library.getById(id);
        if (!item) return sendText(res, 404, 'Media item not found');
        const thumb = await library.ensureThumbnail(item);
        if (!thumb) return sendText(res, 404, 'Thumbnail unavailable');
        return serveFile(res, thumb.filePath, thumb.mimeType);
      }

      if (method === 'GET' && pathname.startsWith('/media/screensaver/')) {
        const idx = Number(pathname.slice('/media/screensaver/'.length));
        const photos = library.getScreensaverPhotos();
        if (!Number.isInteger(idx) || !photos[idx]) {
          return sendText(res, 404, 'Photo not found');
        }
        return serveFile(res, photos[idx].filePath, photos[idx].mimeType);
      }

      // Health check (minimal non-sensitive info for LAN reachability)
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          name: 'MACY',
          version: APP_VERSION,
          mockTv: config.mockTv,
          pinRequired: true,
          uptimeSec: Math.floor(process.uptime()),
        });
      }

      // Pairing / auth status & PIN submit
      if (method === 'GET' && pathname === '/api/auth/status') {
        return sendJson(res, 200, pairing.getAuthStatus(req));
      }

      if (method === 'POST' && pathname === '/api/auth/pair') {
        const body = await readJsonBody(req);
        const result = pairing.pairWithPin(body.pin, body.deviceName);
        return sendJson(res, result.ok ? 200 : 401, result);
      }

      // All remaining /api/* endpoints (including SSE events, telemetry, and controls) require PIN auth
      if (pathname.startsWith('/api/')) {
        if (!requireAuth(req, res)) return;

        if (method === 'GET' && pathname === '/api/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write(`event: tv_state\ndata: ${JSON.stringify(tv.getState())}\n\n`);
          res.write(`event: queue\ndata: ${JSON.stringify(cast.getQueueState())}\n\n`);
          res.write(`event: traffic_state\ndata: ${JSON.stringify(traffic.getStatus())}\n\n`);
          sseClients.add(res);
          const heartbeat = setInterval(() => {
            try {
              res.write(': ping\n\n');
            } catch {
              clearInterval(heartbeat);
              sseClients.delete(res);
            }
          }, 20000);
          if (typeof heartbeat.unref === 'function') heartbeat.unref();
          req.on('close', () => {
            clearInterval(heartbeat);
            sseClients.delete(res);
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/auth/revoke') {
          const token = pairing.extractToken(req);
          const revoked = token ? pairing.revokeToken(token) : false;
          return sendJson(res, 200, { ok: revoked });
        }

        if (method === 'POST' && pathname === '/api/auth/rotate-pin') {
          const newPin = pairing.rotatePin();
          return sendJson(res, 200, { ok: true, pin: newPin });
        }

        if (method === 'POST' && pathname === '/api/auth/revoke-all') {
          const count = pairing.revokeAll();
          return sendJson(res, 200, { ok: true, revokedCount: count });
        }

        // Read endpoints (now PIN-protected on LAN)
        if (method === 'GET' && pathname === '/api/tv/state') {
          return sendJson(res, 200, tv.getState());
        }
        if (method === 'GET' && pathname === '/api/queue') {
          return sendJson(res, 200, cast.getQueueState());
        }
        if (method === 'GET' && pathname === '/api/weather') {
          const force = url.searchParams.get('force') === '1';
          return sendJson(res, 200, await weather.getWeather({ force }));
        }
        if (method === 'GET' && pathname === '/api/system') {
          return sendJson(res, 200, await systemStats.getStats());
        }
        if (method === 'GET' && pathname === '/api/network') {
          const force = url.searchParams.get('force') === '1';
          return sendJson(res, 200, { devices: await networkScan.scan({ force }) });
        }
        if (method === 'GET' && pathname === '/api/screensaver/photos') {
          const photos = library.getScreensaverPhotos().map((p) => ({
            id: p.id,
            title: p.title,
            url: p.url,
          }));
          return sendJson(res, 200, { config: automations.getScreensaverConfig(), photos });
        }
        if (method === 'GET' && pathname === '/api/library') {
          const q = url.searchParams.get('q') || '';
          const type = url.searchParams.get('type') || 'all';
          return sendJson(res, 200, library.list({ q, type }));
        }
        if (method === 'GET' && pathname === '/api/automations') {
          return sendJson(res, 200, automations.getAll());
        }

        // Traffic shaping / 1-button Lag Switch (Macy TV 192.168.1.244 / 4c:6b:b8:e6:2c:75 only)
        if (method === 'GET' && pathname === '/api/traffic/status') {
          return sendJson(res, 200, traffic.getStatus());
        }
        if (method === 'POST' && pathname === '/api/traffic/lag') {
          const body = await readJsonBody(req);
          try {
            const status = await traffic.setLag({
              enabled: Boolean(body.enabled),
              preset: body.preset,
              targetIp: body.targetIp,
              targetMac: body.targetMac,
              actorIp: clientIp || 'local',
              reason: typeof body.reason === 'string' ? body.reason.slice(0, 160) : '',
            });
            return sendJson(res, 200, status);
          } catch (err) {
            const code = err.code === 'TARGET_FORBIDDEN' ? 403 : 400;
            return sendJson(res, code, { ok: false, error: err.message });
          }
        }

        if (method === 'POST' && pathname === '/api/tv/discover') {
          return sendJson(res, 200, await tv.discover());
        }
        if (method === 'POST' && pathname === '/api/tv/wake') {
          return sendJson(res, 200, await tv.wake());
        }
        if (method === 'POST' && pathname === '/api/tv/power-off') {
          return sendJson(res, 200, await tv.powerOff());
        }
        if (method === 'POST' && pathname === '/api/tv/input') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.switchInput(body.input));
        }
        if (method === 'POST' && pathname === '/api/tv/volume') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.setVolume(body.level));
        }
        if (method === 'POST' && pathname === '/api/tv/volume-step') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.volumeStep(body.direction));
        }
        if (method === 'POST' && pathname === '/api/tv/mute') {
          const body = await readJsonBody(req);
          const muted = body.muted !== undefined ? Boolean(body.muted) : !tv.getState().muted;
          return sendJson(res, 200, await tv.setMute(muted));
        }
        if (method === 'POST' && pathname === '/api/tv/play') {
          return sendJson(res, 200, await tv.play());
        }
        if (method === 'POST' && pathname === '/api/tv/pause') {
          return sendJson(res, 200, await tv.pause());
        }
        if (method === 'POST' && pathname === '/api/tv/stop') {
          cast.saveCurrentResume();
          return sendJson(res, 200, await tv.stop());
        }
        if (method === 'POST' && pathname === '/api/tv/seek') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.seek(body.seconds));
        }

        // ADB TV control routes
        if (method === 'POST' && pathname === '/api/tv/adb/connect') {
          return sendJson(res, 200, await tv.connectAdb());
        }
        if (method === 'POST' && pathname === '/api/tv/adb/pair') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.pairAdb(body.port, body.code));
        }
        if (method === 'POST' && pathname === '/api/tv/atv/pair-start') {
          return sendJson(res, 200, await tv.startAtvPairing());
        }
        if (method === 'POST' && pathname === '/api/tv/atv/pair-code') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.submitAtvPairCode(body.code));
        }
        if (method === 'POST' && pathname === '/api/tv/cast/connect') {
          return sendJson(res, 200, await tv.connectCast());
        }
        if (method === 'GET' && pathname === '/api/tv/adb/status') {
          return sendJson(res, 200, await tv.getAdbStatus());
        }
        if (method === 'POST' && pathname === '/api/tv/key') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.sendKey(body.key));
        }
        if (method === 'POST' && pathname === '/api/tv/type') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.typeText(body.text, Boolean(body.submit)));
        }
        if (method === 'POST' && pathname === '/api/tv/app') {
          const body = await readJsonBody(req);
          if (body.url) {
            return sendJson(res, 200, await tv.openUrlOnTv(body.url));
          }
          return sendJson(res, 200, await tv.launchApp(body.app));
        }
        if (method === 'GET' && pathname === '/api/tv/screenshot') {
          const shot = await tv.screenshot();
          if (!shot.ok) {
            return sendJson(res, 503, shot);
          }
          res.writeHead(200, {
            'Content-Type': shot.mimeType || 'image/png',
            'Content-Length': shot.buffer.length,
            'Cache-Control': 'no-store',
          });
          res.end(shot.buffer);
          return;
        }
        if (method === 'GET' && pathname === '/api/tv/info') {
          return sendJson(res, 200, await tv.getTvInfo());
        }
        if (method === 'POST' && pathname === '/api/tv/brightness') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.setBrightness(body.level));
        }
        if (method === 'POST' && pathname === '/api/tv/stay-awake') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.setStayAwake(Boolean(body.enabled)));
        }
        if (method === 'POST' && pathname === '/api/tv/youtube') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.searchYoutube(body.query));
        }
        if (method === 'POST' && pathname === '/api/tv/kill-app') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.forceStopApp(body.pkg));
        }
        if (method === 'POST' && pathname === '/api/tv/soft-sleep') {
          return sendJson(res, 200, await tv.softSleep());
        }
        if (method === 'POST' && pathname === '/api/tv/reboot') {
          return sendJson(res, 200, await tv.rebootTv());
        }
        if (method === 'GET' && pathname === '/api/tv/adb/packages') {
          const all = url.searchParams.get('all') === '1';
          return sendJson(res, 200, await tv.listPackages({ thirdPartyOnly: !all }));
        }
        if (method === 'POST' && pathname === '/api/tv/adb/shell') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.runAdbShell(body.command));
        }
        if (method === 'GET' && pathname === '/api/tv/adb/logcat') {
          const lines = Number(url.searchParams.get('lines')) || 80;
          const filter = url.searchParams.get('filter') || '';
          return sendJson(res, 200, await tv.getLogcat({ lines, filter }));
        }
        if (method === 'GET' && pathname === '/api/tv/adb/top') {
          return sendJson(res, 200, await tv.getTopProcesses());
        }
        if (method === 'POST' && pathname === '/api/tv/macro') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.runMacro(body.script ?? body.steps));
        }
        if (method === 'POST' && pathname === '/api/tv/tap') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.tapScreen(body.x, body.y));
        }
        if (method === 'POST' && pathname === '/api/tv/swipe') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.swipeScreen(body.x1, body.y1, body.x2, body.y2, body.durationMs));
        }
        if (method === 'POST' && pathname === '/api/tv/notify') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await tv.notify({ title: body.title, message: body.message, level: body.level }));
        }
        if (method === 'GET' && pathname === '/api/tv/testlab/profile') {
          return sendJson(res, 200, tv.getTestLabProfile());
        }
        if (method === 'POST' && pathname === '/api/tv/testlab/capture') {
          return sendJson(res, 200, await tv.captureTestLab());
        }
        if (method === 'GET' && pathname === '/api/tv/testlab/snapshot') {
          const snapPath = tv.getTestLabSnapshotPath();
          if (!snapPath) return sendJson(res, 404, { ok: false, error: 'No captured TV snapshot yet.' });
          return serveFile(res, snapPath, 'image/jpeg');
        }
        if (method === 'GET' && pathname === '/api/tv/live/status') {
          return sendJson(res, 200, liveStream.getStats());
        }
        if (method === 'GET' && pathname === '/api/tv/live.mjpeg') {
          const fps = Math.max(1, Math.min(30, Number(url.searchParams.get('fps')) || 15));
          const width = Math.max(480, Math.min(1280, Math.round(Number(url.searchParams.get('width')) || 960)));
          liveStream.subscribe(res, req, { fps, width });
          return;
        }

        // Queue
        if (method === 'POST' && pathname === '/api/queue') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, cast.addToQueue(body));
        }
        if (method === 'POST' && pathname === '/api/queue/next') {
          return sendJson(res, 200, await cast.next());
        }
        if (method === 'POST' && pathname === '/api/queue/prev') {
          return sendJson(res, 200, await cast.prev());
        }
        if (method === 'POST' && pathname === '/api/queue/clear') {
          return sendJson(res, 200, cast.clearQueue());
        }
        if (method === 'POST' && pathname.startsWith('/api/queue/play/')) {
          const idx = pathname.slice('/api/queue/play/'.length);
          return sendJson(res, 200, await cast.playIndex(idx));
        }
        if (method === 'DELETE' && pathname.startsWith('/api/queue/')) {
          const idx = pathname.slice('/api/queue/'.length);
          return sendJson(res, 200, cast.removeFromQueue(idx));
        }

        // Cast
        if (method === 'POST' && pathname === '/api/cast/library') {
          const body = await readJsonBody(req);
          return sendJson(
            res,
            200,
            await cast.castLibraryItem(body.id, {
              resume: body.resume !== false,
              forceTranscode: Boolean(body.transcode),
            })
          );
        }
        if (method === 'POST' && pathname === '/api/cast/url') {
          const body = await readJsonBody(req);
          return sendJson(
            res,
            200,
            await cast.castUrl(body.url, { title: body.title, mediaType: body.mediaType })
          );
        }

        // Library scan & resume
        if (method === 'POST' && pathname === '/api/library/scan') {
          const body = await readJsonBody(req);
          const extraDirs = Array.isArray(body.dirs) ? body.dirs : [];
          return sendJson(res, 200, library.scan(extraDirs));
        }
        if (method === 'POST' && /^\/api\/library\/[^/]+\/resume$/.test(pathname)) {
          const id = pathname.split('/')[3];
          const body = await readJsonBody(req);
          const updated = library.updateResume(id, body.positionSec, body.durationSec);
          if (!updated) return sendJson(res, 404, { ok: false, error: 'Media item not found.' });
          return sendJson(res, 200, { ok: true, item: updated });
        }

        // Commands
        if (method === 'POST' && pathname === '/api/command') {
          const body = await readJsonBody(req);
          const result = await runCommand(body.text || '');
          return sendJson(res, 200, result);
        }
        if (method === 'POST' && pathname === '/api/tts/speak') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await speakOnHost(body.text || ''));
        }

        // Automations
        if (method === 'POST' && /^\/api\/automations\/scenes\/[^/]+\/run$/.test(pathname)) {
          const id = pathname.split('/')[4];
          return sendJson(res, 200, await automations.runScene(id));
        }
        if (method === 'POST' && pathname === '/api/automations/schedules') {
          const body = await readJsonBody(req);
          return sendJson(res, 201, automations.addSchedule(body));
        }
        if (method === 'PATCH' && pathname.startsWith('/api/automations/schedules/')) {
          const id = pathname.slice('/api/automations/schedules/'.length);
          const body = await readJsonBody(req);
          return sendJson(res, 200, automations.updateSchedule(id, body));
        }
        if (method === 'DELETE' && pathname.startsWith('/api/automations/schedules/')) {
          const id = pathname.slice('/api/automations/schedules/'.length);
          return sendJson(res, 200, automations.deleteSchedule(id));
        }
        if (method === 'PUT' && pathname === '/api/automations/screensaver') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, automations.updateScreensaverConfig(body));
        }

        return sendJson(res, 404, { ok: false, error: `Unknown API endpoint: ${method} ${pathname}` });
      }

      // Folder routing for pages
      if (method === 'GET' && FOLDER_ROUTES.has(pathname)) {
        const rel = FOLDER_ROUTES.get(pathname);
        return serveFile(res, path.join(config.publicDir, rel), 'text/html; charset=utf-8');
      }

      // Static files under public/
      if (method === 'GET' || method === 'HEAD') {
        const target = safeStaticPath(config.publicDir, pathname);
        if (target && fs.existsSync(target) && fs.statSync(target).isFile()) {
          const ext = path.extname(target).toLowerCase();
          const mime = STATIC_MIME.get(ext) || 'application/octet-stream';
          return serveFile(res, target, mime);
        }
      }

      sendText(res, 404, 'Not found');
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message || 'Internal server error.' });
    }
  });

  if (config.mediaDirs.length > 0 && library.list().total === 0) {
    library.scan();
  }
  automations.startScheduler();

  const close = () =>
    new Promise((resolve) => {
      automations.stopScheduler();
      liveStream.stop();
      tvProbe.stop();
      traffic.destroy().catch(() => {});
      tv.destroy();
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      server.close(() => resolve());
    });

  return { server, config, tv, library, cast, pairing, automations, traffic, tvProbe, close };
}

const isDirectRun =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  const macy = createMacyServer();
  const { server, config, pairing, tv } = macy;
  server.listen(config.port, config.host, () => {
    const modeLabel = config.mockTv ? 'MOCK TV' : 'LIVE ADB+DLNA';
    console.log('====================================================');
    console.log(`MACY v${APP_VERSION} [${modeLabel}]`);
    console.log(`Dashboard (local): http://127.0.0.1:${config.port}/`);
    console.log(`Dashboard (LAN):   http://${config.publicHost}:${config.port}/`);
    console.log(`Phone Remote LAN:  http://${config.publicHost}:${config.port}/remote/`);
    console.log(`Target TV:         ${config.tvName} (${config.tvIp}, ${config.tvMac})`);
    console.log(`Pairing PIN:       ${pairing.getPin()}`);
    console.log(`Ollama fallback:   ${config.ollamaEnabled ? `${config.ollamaUrl} (${config.ollamaModel})` : 'disabled (rules only)'}`);
    console.log('====================================================');

    if (!config.mockTv) {
      tv.connectCast()
        .then((res) => console.log(`[Cast v2 8009] ${res.connected ? 'connected' : 'offline'}: ${res.message || ''}`))
        .catch(() => {});
      tv.connectAtvIfPaired()
        .then((res) => {
          if (res.status !== 'unpaired') {
            console.log(`[Remote v2 6466] ${res.status}: ${res.message || ''}`);
          } else {
            console.log('[Remote v2 6466] unpaired (click "Show Code on TV" to pair once)');
          }
        })
        .catch(() => {});
      tv.connectAdb()
        .then((res) => console.log(`[ADB 5555] ${res.status}: ${res.message}`))
        .catch(() => {});
    }
  });

  const shutdown = async () => {
    await macy.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

# MACY v0.1.0.0

Raw, local-first JARVIS dashboard, DLNA caster, media library, and installable phone remote for **Macy TV** (TCL Smart TV Pro, `192.168.1.244`, MAC `4c:6b:b8:e6:2c:75`).

Zero Jellyfin dependency. Zero npm dependencies. Zero build step. Vanilla HTML/CSS/JS frontend (flat Vencord-dark, inline SVG only, no purple gradients, no glassmorphism, no pills, no emojis) backed by pure Node.js built-ins.

## Features

1. **TV Discovery & Control (`src/tv/`)**
   - SSDP `M-SEARCH` discovery for UPnP `MediaRenderer` / `AVTransport` endpoints.
   - Wake-on-LAN magic packet (`102` bytes UDP broadcast) targeting `4c:6b:b8:e6:2c:75`.
   - DLNA SOAP controls: `SetAVTransportURI`, `Play`, `Pause`, `Stop`, `Seek`, `GetVolume`, `SetVolume`, `GetMute`, `SetMute`.
   - Built-in **Mock TV mode** (`MOCK_TV=true`) so every flow works without a physical TV.
   - Honest fallbacks for features standard TCL DLNA does not expose.

2. **Direct Cast & Queue (`src/media/cast-service.js`)**
   - Cast local videos, audio, images (via HTTP `Range` / `206 Partial Content` streaming with DLNA headers) or direct `http://`/`https://` URLs.
   - Full playback queue with play/pause/stop/next/prev/seek and auto-advance.

3. **JARVIS Dashboard (`/`, `/dashboard/`)**
   - Big readable clock/date, Open-Meteo weather (no API key required), PC telemetry (CPU, RAM, disk, uptime), LAN ARP device scan highlighting Macy TV, now-playing transport, queue, command console, and TV-remote spatial arrow-key focus (`3px` amber outline).

4. **Voice / Text Commands (`src/commands/`)**
   - Deterministic rule-based parser first (`volume up`, `volume 40`, `mute`, `play <title>`, `cast <url>`, `seek 1:30`, `wake tv`, `turn off tv`, `show weather`, `movie night`, `morning`, `sleep`, `pc stats`, `network devices`).
   - Optional local Ollama fallback (`qwen2.5:1.5b`) when `OLLAMA_ENABLED=true`. Never cloud-required.

5. **Local Media Library (`/library/`)**
   - Scans `MEDIA_DIRS` recursively, indexes video/audio/image files, search + type filters, sidecar `.srt`/`.vtt` subtitle detection (serves raw SRT to DLNA and WebVTT to browsers), `ffmpeg` video thumbnails with graceful fallback, and persistent resume positions.

6. **Automations & Idle Screensaver (`/automations/`, `/screensaver/`)**
   - Built-in scenes (`Movie Night`, `Morning`, `Sleep`), 24h cron-like schedules persisted in `data/automations.json`, and fullscreen photo/clock/weather idle screensaver.

7. **Installable Phone Remote PWA (`/remote/`)**
   - Same-LAN access with 6-digit PIN pairing (`PAIR_PIN` or auto-generated at startup).
   - No accounts, no tracking.

## Honest TCL Smart TV Pro DLNA Capability Matrix

| Feature | Status | Method / Note |
|---|---|---|
| Wake / Power On | Supported | UDP Wake-on-LAN (`4c:6b:b8:e6:2c:75`) |
| Cast local files & URLs | Supported | DLNA `AVTransport` + HTTP Range stream |
| Play / Pause / Stop / Seek | Supported | DLNA `AVTransport` |
| Volume / Mute | Supported | DLNA `RenderingControl` |
| Power Off | **Unsupported (Honest Fallback)** | Standard DLNA/UPnP on TCL Smart TV Pro does not expose power-off without ADB or IR. Returns `{ ok: false, supported: false, fallback: true }`. |
| HDMI / Input Switch | **Unsupported (Honest Fallback)** | HDMI/input switching is not exposed over standard DLNA/UPnP. Returns `{ ok: false, supported: false, fallback: true }`. |

## Setup

1. Requires **Node.js >= 20** (tested on `v26.3.0`). Optional: `ffmpeg` in `PATH` for video thumbnails.
2. Copy `.env.example` to `.env` (never commit `.env`):
   ```powershell
   Copy-Item .env.example .env
   ```
3. Edit `.env` to set `MEDIA_DIRS`, `WEATHER_LAT`, `WEATHER_LON`, `WEATHER_LOCATION`, and optionally `PAIR_PIN` or `OLLAMA_ENABLED=true`.

## Run Commands

Run normally (live DLNA + Wake-on-LAN against `192.168.1.244`):
```powershell
npm start
```

Run in **Mock TV mode** (works without the physical TV):
```powershell
npm run start:mock
```
(Or: `$env:MOCK_TV='true'; node src/server.js`)

Run unit tests (command parser + DLNA/WoL payloads):
```powershell
npm test
```

## Routes

- `/` and `/dashboard/` — TV + PC JARVIS dashboard
- `/library/` — Local media index, thumbnails, direct URL cast
- `/automations/` — Scenes, schedules, screensaver settings
- `/remote/` — Installable phone remote PWA (PIN paired on LAN)
- `/screensaver/` — Fullscreen clock, weather, and photo slideshow

## Optional Local Ollama Fallback

1. Install and run Ollama locally on `http://127.0.0.1:11434`.
2. Pull the model: `ollama pull qwen2.5:1.5b`.
3. Set `OLLAMA_ENABLED=true` in `.env`.

If Ollama is offline or disabled, MACY runs purely on deterministic rules.

## Security Notes

- All secrets and local overrides belong in `.env` (ignored by `.gitignore`).
- Runtime data (`data/`) is ignored by `.gitignore`.
- Non-LAN (public) IP requests are rejected with `403`.
- Mutating `/api/*` endpoints allow `localhost` directly for the TV browser console and require a paired `X-Macy-Token` header for other LAN devices.

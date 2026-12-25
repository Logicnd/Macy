import { parseCommand } from './parser.js';
import { parseWithOllama } from './ollama.js';

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export async function executeCommand(rawText, ctx) {
  const { config, tv, cast, library, automations, weather, systemStats, networkScan, broadcast } = ctx;
  let parsed = parseCommand(rawText);

  if (parsed.intent === 'unknown' && config.ollamaEnabled) {
    const ollamaParsed = await parseWithOllama(rawText, config);
    if (ollamaParsed && ollamaParsed.intent !== 'unknown') {
      parsed = ollamaParsed;
    }
  }

  const base = {
    intent: parsed.intent,
    source: parsed.source,
    raw: parsed.raw,
  };

  try {
    switch (parsed.intent) {
      case 'volume_up': {
        const current = tv.getState().volume || 0;
        const nextVol = Math.min(100, current + (Number(parsed.params.delta) || 5));
        const res = await tv.setVolume(nextVol);
        return { ...base, ok: res.ok, reply: `Volume set to ${nextVol}%.`, data: res };
      }
      case 'volume_down': {
        const current = tv.getState().volume || 0;
        const nextVol = Math.max(0, current - (Number(parsed.params.delta) || 5));
        const res = await tv.setVolume(nextVol);
        return { ...base, ok: res.ok, reply: `Volume set to ${nextVol}%.`, data: res };
      }
      case 'volume_set': {
        const level = Math.max(0, Math.min(100, Number(parsed.params.level) || 0));
        const res = await tv.setVolume(level);
        return { ...base, ok: res.ok, reply: `Volume set to ${level}%.`, data: res };
      }
      case 'mute': {
        const res = await tv.setMute(true);
        return { ...base, ok: res.ok, reply: 'TV audio muted.', data: res };
      }
      case 'unmute': {
        const res = await tv.setMute(false);
        return { ...base, ok: res.ok, reply: 'TV audio unmuted.', data: res };
      }
      case 'mute_toggle': {
        const muted = !tv.getState().muted;
        const res = await tv.setMute(muted);
        return { ...base, ok: res.ok, reply: muted ? 'TV audio muted.' : 'TV audio unmuted.', data: res };
      }
      case 'power_on': {
        const res = await tv.wake();
        return { ...base, ok: res.ok, reply: res.message || 'Wake-on-LAN packet sent.', data: res };
      }
      case 'power_off': {
        const res = await tv.powerOff();
        return {
          ...base,
          ok: Boolean(res.ok),
          fallback: Boolean(res.fallback),
          supported: res.supported !== false,
          reply: res.message,
          data: res,
        };
      }
      case 'input_switch': {
        const res = await tv.switchInput(parsed.params.input);
        return {
          ...base,
          ok: Boolean(res.ok),
          fallback: Boolean(res.fallback),
          supported: res.supported !== false,
          reply: res.message,
          data: res,
        };
      }
      case 'app_launch': {
        if (parsed.params.app === 'macy') {
          const dashboardUrl = `http://${config.publicHost}:${config.port}/`;
          const res = await tv.openUrlOnTv(dashboardUrl);
          return { ...base, ok: Boolean(res.ok), fallback: Boolean(res.fallback), reply: res.message, data: res };
        }
        const res = await tv.launchApp(parsed.params.app);
        return { ...base, ok: Boolean(res.ok), fallback: Boolean(res.fallback), reply: res.message, data: res };
      }
      case 'tv_type': {
        const res = await tv.typeText(parsed.params.text, parsed.params.submit);
        return { ...base, ok: Boolean(res.ok), fallback: Boolean(res.fallback), reply: res.message, data: res };
      }
      case 'tv_key': {
        const res = await tv.sendKey(parsed.params.key);
        return { ...base, ok: Boolean(res.ok), fallback: Boolean(res.fallback), reply: res.message, data: res };
      }
      case 'tv_screenshot': {
        return {
          ...base,
          ok: true,
          reply: 'Use the Screenshot button on the TV Deck or GET /api/tv/screenshot.',
          data: { url: '/api/tv/screenshot' },
        };
      }
      case 'youtube_search': {
        const res = await tv.searchYoutube(parsed.params.query);
        return { ...base, ok: Boolean(res.ok), fallback: Boolean(res.fallback), reply: res.message, data: res };
      }
      case 'tv_kill_app': {
        const res = await tv.forceStopApp();
        return { ...base, ok: Boolean(res.ok), fallback: Boolean(res.fallback), reply: res.message, data: res };
      }
      case 'tv_reboot': {
        const res = await tv.rebootTv();
        return { ...base, ok: Boolean(res.ok), fallback: Boolean(res.fallback), reply: res.message, data: res };
      }
      case 'tv_brightness': {
        const res = await tv.setBrightness(parsed.params.level);
        return { ...base, ok: Boolean(res.ok), fallback: Boolean(res.fallback), reply: res.message, data: res };
      }
      case 'tv_soft_sleep': {
        const res = await tv.softSleep();
        return { ...base, ok: Boolean(res.ok), fallback: Boolean(res.fallback), reply: res.message, data: res };
      }
      case 'tv_notify': {
        const res = await tv.notify({ title: 'MACY', message: parsed.params.message });
        return {
          ...base,
          ok: Boolean(res.ok),
          fallback: Boolean(res.fallback),
          reply: res.detail || res.message,
          data: res,
        };
      }
      case 'discover_tv': {
        const res = await tv.discover();
        return {
          ...base,
          ok: res.ok,
          reply: res.ok
            ? `Found ${res.devices.length} renderer(s). Active: ${res.activeDevice?.friendlyName || res.activeDevice?.ip}.`
            : res.message || 'No DLNA renderer found.',
          data: res,
        };
      }
      case 'tv_status': {
        const state = tv.getState();
        const playing = state.currentMedia?.title || 'nothing';
        return {
          ...base,
          ok: true,
          reply: `${state.name}: ${state.transportState}, volume ${state.volume}%${state.muted ? ' (muted)' : ''}, media: ${playing}.`,
          data: state,
        };
      }
      case 'play': {
        const res = await tv.play();
        return { ...base, ok: res.ok, reply: res.ok ? 'Playback resumed.' : res.message || 'Nothing loaded to play.', data: res };
      }
      case 'pause': {
        const res = await tv.pause();
        return { ...base, ok: res.ok, reply: 'Playback paused.', data: res };
      }
      case 'stop': {
        cast.saveCurrentResume();
        const res = await tv.stop();
        return { ...base, ok: res.ok, reply: 'Playback stopped.', data: res };
      }
      case 'next': {
        const res = await cast.next();
        return { ...base, ok: res.ok, reply: res.ok ? `Playing next: ${res.item?.title}.` : res.message, data: res };
      }
      case 'previous': {
        const res = await cast.prev();
        return { ...base, ok: res.ok, reply: res.ok ? `Playing previous: ${res.item?.title}.` : res.message, data: res };
      }
      case 'seek': {
        const sec = Math.max(0, Number(parsed.params.seconds) || 0);
        const res = await tv.seek(sec);
        return { ...base, ok: res.ok, reply: `Seeked to ${formatDuration(sec)}.`, data: res };
      }
      case 'seek_relative': {
        const current = tv.getState().positionSec || 0;
        const target = Math.max(0, current + (Number(parsed.params.deltaSeconds) || 0));
        const res = await tv.seek(target);
        return { ...base, ok: res.ok, reply: `Seeked to ${formatDuration(target)}.`, data: res };
      }
      case 'cast_url': {
        const res = await cast.castUrl(parsed.params.url);
        return { ...base, ok: res.ok, reply: `Casting URL: ${res.item.title}.`, data: res };
      }
      case 'play_media': {
        const query = String(parsed.params.query || '').trim();
        const matches = library.search(query);
        if (matches.length === 0) {
          return {
            ...base,
            ok: false,
            reply: `No local media matched "${query}". Check MEDIA_DIRS and run Library Scan.`,
          };
        }
        const res = await cast.castLibraryItem(matches[0].id);
        return { ...base, ok: res.ok, reply: `Playing "${matches[0].title}" on ${tv.getState().name}.`, data: res };
      }
      case 'queue_media': {
        const query = String(parsed.params.query || '').trim();
        const matches = library.search(query);
        if (matches.length === 0) {
          return { ...base, ok: false, reply: `No local media matched "${query}".` };
        }
        const queue = cast.addToQueue({ id: matches[0].id });
        return { ...base, ok: true, reply: `Queued "${matches[0].title}".`, data: queue };
      }
      case 'scene_run': {
        const result = await automations.runScene(parsed.params.scene);
        return {
          ...base,
          ok: result.ok,
          reply: result.ok
            ? `Scene "${result.scene.name}" ran: ${result.results.map((r) => r.detail).join(' | ')}`
            : result.message,
          navigate: result.navigate || null,
          data: result,
        };
      }
      case 'show_weather': {
        const w = await weather.getWeather();
        const reply = w.offline
          ? `Weather offline (${w.location}): ${w.error || 'Open-Meteo unreachable'}.`
          : `${w.location}: ${w.current.temperatureC}C, ${w.current.label}, humidity ${w.current.humidity}%, wind ${w.current.windKph} km/h.`;
        return { ...base, ok: true, reply, navigate: '/', data: w };
      }
      case 'show_time': {
        return { ...base, ok: true, reply: `Local time is ${new Date().toLocaleTimeString()}.` };
      }
      case 'system_stats': {
        const stats = await systemStats.getStats();
        return {
          ...base,
          ok: true,
          reply: `PC ${stats.hostname}: CPU ${stats.cpuPercent}%, RAM ${stats.memory.percent}% (${stats.memory.usedGb}/${stats.memory.totalGb} GB).`,
          data: stats,
        };
      }
      case 'network_devices': {
        const devices = await networkScan.scan();
        return {
          ...base,
          ok: true,
          reply: `Detected ${devices.length} LAN device(s) in ARP table.`,
          data: devices,
        };
      }
      case 'show_dashboard':
        if (broadcast) broadcast('navigate', { path: '/' });
        return { ...base, ok: true, reply: 'Opening dashboard.', navigate: '/' };
      case 'show_library':
        if (broadcast) broadcast('navigate', { path: '/library/' });
        return { ...base, ok: true, reply: 'Opening media library.', navigate: '/library/' };
      case 'show_automations':
        if (broadcast) broadcast('navigate', { path: '/automations/' });
        return { ...base, ok: true, reply: 'Opening automations.', navigate: '/automations/' };
      case 'show_screensaver':
        if (broadcast) broadcast('navigate', { path: '/screensaver/' });
        return { ...base, ok: true, reply: 'Launching screensaver.', navigate: '/screensaver/' };
      default:
        return {
          ...base,
          ok: false,
          reply: `Unrecognized command: "${rawText}". Try "volume 30", "play <title>", "show weather", or "movie night".`,
        };
    }
  } catch (err) {
    return {
      ...base,
      ok: false,
      reply: err.message || 'Command execution failed.',
    };
  }
}

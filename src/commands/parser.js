function parseSeekSeconds(raw) {
  const value = String(raw || '').trim().toLowerCase();
  const hms = value.match(/^(\d+):(\d{1,2}):(\d{1,2})$/);
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);

  const ms = value.match(/^(\d+):(\d{1,2})$/);
  if (ms) return Number(ms[1]) * 60 + Number(ms[2]);

  const compound = value.match(/^(?:(\d+)\s*h(?:ours?|r)?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?\s*(?:(\d+)\s*s(?:ec(?:onds?)?)?)?$/);
  if (compound && (compound[1] || compound[2] || compound[3])) {
    return Number(compound[1] || 0) * 3600 + Number(compound[2] || 0) * 60 + Number(compound[3] || 0);
  }

  const plainNum = value.match(/^(\d+)$/);
  if (plainNum) return Number(plainNum[1]);

  return null;
}

function slugifyScene(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\b(scene|mode)\b/g, '')
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function parseCommand(rawText) {
  const raw = String(rawText || '').trim();
  const text = raw.toLowerCase().replace(/\s+/g, ' ');
  if (!text) {
    return { intent: 'unknown', params: {}, raw, source: 'rules', confidence: 0 };
  }

  const cleaned = text.replace(/^(?:hey\s+|ok\s+|okay\s+)?macy[,:\s]+/, '').trim();
  const normalized = cleaned || text;

  // Exact scene names / triggers
  if (/^(?:run|start|activate|trigger)\s+(.+?)(?:\s+scene)?$/.test(normalized)) {
    const m = normalized.match(/^(?:run|start|activate|trigger)\s+(.+?)(?:\s+scene)?$/);
    const slug = slugifyScene(m[1]);
    if (slug) {
      return { intent: 'scene_run', params: { scene: slug }, raw, source: 'rules', confidence: 0.92 };
    }
  }
  if (/^(?:movie\s*night|morning|sleep)(?:\s+(?:scene|mode))?$/.test(normalized)) {
    return {
      intent: 'scene_run',
      params: { scene: slugifyScene(normalized) },
      raw,
      source: 'rules',
      confidence: 0.95,
    };
  }

  // Power & Wake-on-LAN
  if (/^(?:wake(?:\s+up)?(?:\s+(?:the\s+)?tv)?|turn\s+(?:on\s+(?:the\s+)?tv|(?:the\s+)?tv\s+on)|power\s+on(?:\s+(?:the\s+)?tv)?)$/.test(normalized)) {
    return { intent: 'power_on', params: {}, raw, source: 'rules', confidence: 0.95 };
  }
  if (/^(?:turn\s+(?:off\s+(?:the\s+)?tv|(?:the\s+)?tv\s+off)|power\s+off(?:\s+(?:the\s+)?tv)?|shut\s*down\s+(?:the\s+)?tv)$/.test(normalized)) {
    return { intent: 'power_off', params: {}, raw, source: 'rules', confidence: 0.95 };
  }

  // Input switching (uses ADB when connected, honest fallback otherwise)
  const inputMatch = normalized.match(/^(?:switch|change|set)\s+(?:the\s+)?(?:tv\s+)?input(?:\s+to)?\s+(.+)$/);
  if (inputMatch) {
    return { intent: 'input_switch', params: { input: inputMatch[1].trim() }, raw, source: 'rules', confidence: 0.9 };
  }

  // ADB App launcher, typing, D-pad keys, screenshot
  const appMatch = normalized.match(/^(?:open|launch|start)\s+(youtube|netflix|spotify|prime|smarttube|settings|macy)$/);
  if (appMatch) {
    return { intent: 'app_launch', params: { app: appMatch[1] }, raw, source: 'rules', confidence: 0.94 };
  }

  const typeMatch = raw.match(/^(?:(?:hey\s+|ok\s+|okay\s+)?macy[,:\s]+)?(?:type|search\s+tv)\s+(.+)$/i);
  if (typeMatch) {
    return {
      intent: 'tv_type',
      params: { text: typeMatch[1].trim(), submit: /^search\s+tv/i.test(normalized) },
      raw,
      source: 'rules',
      confidence: 0.91,
    };
  }

  const keyMatch = normalized.match(/^(?:press|dpad|remote)\s+(up|down|left|right|ok|enter|back|home|menu)$/);
  if (keyMatch) {
    return { intent: 'tv_key', params: { key: keyMatch[1] }, raw, source: 'rules', confidence: 0.92 };
  }

  if (/^(?:screenshot|capture\s+tv|tv\s+screenshot|snap\s+tv)$/.test(normalized)) {
    return { intent: 'tv_screenshot', params: {}, raw, source: 'rules', confidence: 0.92 };
  }

  // Direct OS-level ADB actions
  const ytSearchMatch = raw.match(/^(?:(?:hey\s+|ok\s+|okay\s+)?macy[,:\s]+)?(?:search\s+youtube|youtube(?:\s+search)?)\s+(.+)$/i);
  if (ytSearchMatch) {
    return { intent: 'youtube_search', params: { query: ytSearchMatch[1].trim() }, raw, source: 'rules', confidence: 0.93 };
  }
  if (/^(?:kill\s+(?:the\s+)?app|force\s*stop(?:\s+app)?|close\s+(?:the\s+)?app)$/.test(normalized)) {
    return { intent: 'tv_kill_app', params: {}, raw, source: 'rules', confidence: 0.93 };
  }
  if (/^(?:reboot|restart)(?:\s+(?:the\s+)?)?tv$/.test(normalized)) {
    return { intent: 'tv_reboot', params: {}, raw, source: 'rules', confidence: 0.93 };
  }
  const brightMatch = normalized.match(/^(?:set\s+)?brightness(?:\s+to)?\s+(\d{1,3})\s*%?$/);
  if (brightMatch) {
    return {
      intent: 'tv_brightness',
      params: { level: Math.max(0, Math.min(100, Number(brightMatch[1]))) },
      raw,
      source: 'rules',
      confidence: 0.94,
    };
  }
  if (/^(?:soft\s*sleep|ambient(?:\s+mode)?|screen\s*off)$/.test(normalized)) {
    return { intent: 'tv_soft_sleep', params: {}, raw, source: 'rules', confidence: 0.92 };
  }
  const notifyMatch = raw.match(/^(?:(?:hey\s+|ok\s+|okay\s+)?macy[,:\s]+)?(?:notify(?:\s+tv)?|popup(?:\s+tv)?|alert\s+tv|toast(?:\s+tv)?)\s+(.+)$/i);
  if (notifyMatch) {
    return { intent: 'tv_notify', params: { message: notifyMatch[1].trim() }, raw, source: 'rules', confidence: 0.93 };
  }

  // Discovery / status
  if (/^(?:discover|find|scan)(?:\s+(?:the\s+)?)?(?:tv|dlna|devices?)$/.test(normalized)) {
    return { intent: 'discover_tv', params: {}, raw, source: 'rules', confidence: 0.9 };
  }
  if (/^(?:tv\s+status|status|now\s+playing|what(?:'s| is)\s+playing)$/.test(normalized)) {
    return { intent: 'tv_status', params: {}, raw, source: 'rules', confidence: 0.9 };
  }

  // Volume
  const volSetMatch = normalized.match(/^(?:set\s+)?(?:tv\s+)?(?:volume|vol)(?:\s+to)?\s+(\d{1,3})\s*%?$/);
  if (volSetMatch) {
    const level = Math.max(0, Math.min(100, Number(volSetMatch[1])));
    return { intent: 'volume_set', params: { level }, raw, source: 'rules', confidence: 0.96 };
  }
  const volUpMatch = normalized.match(/^(?:(?:turn|volume|vol)\s+up|louder|raise\s+volume|increase\s+volume)(?:\s+(?:by\s+)?(\d{1,2}))?$/);
  if (volUpMatch) {
    return { intent: 'volume_up', params: { delta: volUpMatch[1] ? Number(volUpMatch[1]) : 5 }, raw, source: 'rules', confidence: 0.94 };
  }
  const volDownMatch = normalized.match(/^(?:(?:turn|volume|vol)\s+down|quieter|softer|lower\s+volume|decrease\s+volume)(?:\s+(?:by\s+)?(\d{1,2}))?$/);
  if (volDownMatch) {
    return { intent: 'volume_down', params: { delta: volDownMatch[1] ? Number(volDownMatch[1]) : 5 }, raw, source: 'rules', confidence: 0.94 };
  }

  // Mute
  if (/^(?:unmute|sound\s+on|audio\s+on)$/.test(normalized)) {
    return { intent: 'unmute', params: {}, raw, source: 'rules', confidence: 0.95 };
  }
  if (/^(?:mute|silence|sound\s+off|audio\s+off)$/.test(normalized)) {
    return { intent: 'mute', params: {}, raw, source: 'rules', confidence: 0.95 };
  }
  if (/^(?:toggle\s+mute|mute\s+toggle)$/.test(normalized)) {
    return { intent: 'mute_toggle', params: {}, raw, source: 'rules', confidence: 0.95 };
  }

  // Cast URL
  const castUrlMatch = raw.match(/^(?:(?:hey\s+|ok\s+|okay\s+)?macy[,:\s]+)?(?:cast|play|stream|open)\s+(https?:\/\/\S+)/i);
  if (castUrlMatch) {
    return { intent: 'cast_url', params: { url: castUrlMatch[1] }, raw, source: 'rules', confidence: 0.97 };
  }

  // Queue media
  const queueMatch = raw.match(/^(?:(?:hey\s+|ok\s+|okay\s+)?macy[,:\s]+)?(?:queue|enqueue|add\s+to\s+queue)\s+(.+)$/i);
  if (queueMatch) {
    return { intent: 'queue_media', params: { query: queueMatch[1].trim() }, raw, source: 'rules', confidence: 0.9 };
  }

  // Seek relative
  const seekRelMatch = normalized.match(/^(?:skip|jump|seek|fast\s*forward|rewind|back)(?:\s+(forward|ahead|backward|back))?\s+(.+)$/);
  if (seekRelMatch && /^(?:skip|fast\s*forward|rewind|back)$/.test(normalized.split(' ')[0])) {
    const dir = seekRelMatch[1] || (normalized.startsWith('rewind') || normalized.startsWith('back') ? 'back' : 'forward');
    const sec = parseSeekSeconds(seekRelMatch[2]);
    if (sec !== null) {
      const sign = dir === 'back' || dir === 'backward' ? -1 : 1;
      return { intent: 'seek_relative', params: { deltaSeconds: sign * sec }, raw, source: 'rules', confidence: 0.9 };
    }
  }

  // Seek absolute
  const seekAbsMatch = normalized.match(/^(?:seek|jump|skip|go)\s+(?:to\s+)?(.+)$/);
  if (seekAbsMatch) {
    const sec = parseSeekSeconds(seekAbsMatch[1]);
    if (sec !== null) {
      return { intent: 'seek', params: { seconds: sec }, raw, source: 'rules', confidence: 0.92 };
    }
  }

  // Basic transport
  if (/^(?:pause|hold)$/.test(normalized)) {
    return { intent: 'pause', params: {}, raw, source: 'rules', confidence: 0.95 };
  }
  if (/^(?:stop|stop\s+playback)$/.test(normalized)) {
    return { intent: 'stop', params: {}, raw, source: 'rules', confidence: 0.95 };
  }
  if (/^(?:next|skip|next\s+track|next\s+video)$/.test(normalized)) {
    return { intent: 'next', params: {}, raw, source: 'rules', confidence: 0.94 };
  }
  if (/^(?:previous|prev|last\s+track|previous\s+track)$/.test(normalized)) {
    return { intent: 'previous', params: {}, raw, source: 'rules', confidence: 0.94 };
  }
  if (/^(?:play|resume|unpause)$/.test(normalized)) {
    return { intent: 'play', params: {}, raw, source: 'rules', confidence: 0.95 };
  }

  // Play specific media query
  const playMatch = raw.match(/^(?:(?:hey\s+|ok\s+|okay\s+)?macy[,:\s]+)?(?:play|watch|listen\s+to|cast)\s+(.+)$/i);
  if (playMatch) {
    return { intent: 'play_media', params: { query: playMatch[1].trim() }, raw, source: 'rules', confidence: 0.88 };
  }

  // Info & navigation
  if (/(?:weather|forecast|temperature)/.test(normalized)) {
    return { intent: 'show_weather', params: {}, raw, source: 'rules', confidence: 0.9 };
  }
  if (/^(?:show\s+)?(?:time|clock|what\s+time(?:\s+is\s+it)?)$/.test(normalized)) {
    return { intent: 'show_time', params: {}, raw, source: 'rules', confidence: 0.9 };
  }
  if (/(?:pc\s+stats|system\s+stats|cpu|ram|memory|disk\s+usage|stats)/.test(normalized)) {
    return { intent: 'system_stats', params: {}, raw, source: 'rules', confidence: 0.88 };
  }
  if (/(?:network\s+devices|lan\s+devices|who(?:'s| is)\s+on\s+(?:the\s+)?network|arp)/.test(normalized)) {
    return { intent: 'network_devices', params: {}, raw, source: 'rules', confidence: 0.88 };
  }
  if (/(?:screensaver|screen\s+saver|photo\s+frame|idle\s+mode)/.test(normalized)) {
    return { intent: 'show_screensaver', params: {}, raw, source: 'rules', confidence: 0.9 };
  }
  if (/(?:show\s+library|open\s+library|media\s+library|my\s+media|library)/.test(normalized)) {
    return { intent: 'show_library', params: {}, raw, source: 'rules', confidence: 0.88 };
  }
  if (/(?:show\s+automations|open\s+automations|scenes|schedules|automations)/.test(normalized)) {
    return { intent: 'show_automations', params: {}, raw, source: 'rules', confidence: 0.88 };
  }
  if (/(?:show\s+dashboard|open\s+dashboard|go\s+home|dashboard|home)/.test(normalized)) {
    return { intent: 'show_dashboard', params: {}, raw, source: 'rules', confidence: 0.88 };
  }

  return { intent: 'unknown', params: {}, raw, source: 'rules', confidence: 0 };
}

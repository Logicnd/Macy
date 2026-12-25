const ALLOWED_INTENTS = new Set([
  'volume_up',
  'volume_down',
  'volume_set',
  'mute',
  'unmute',
  'mute_toggle',
  'play',
  'play_media',
  'cast_url',
  'queue_media',
  'pause',
  'stop',
  'next',
  'previous',
  'seek',
  'seek_relative',
  'power_on',
  'power_off',
  'input_switch',
  'discover_tv',
  'tv_status',
  'scene_run',
  'show_weather',
  'show_dashboard',
  'show_library',
  'show_automations',
  'show_screensaver',
  'system_stats',
  'network_devices',
  'show_time',
  'unknown',
]);

export async function parseWithOllama(text, config) {
  if (!config.ollamaEnabled) return null;
  const endpoint = `${config.ollamaUrl}/api/generate`;
  const prompt = [
    'You are a strict local JSON intent router for a Smart TV dashboard.',
    'Return ONLY JSON: {"intent":"<intent>","params":{}}',
    `Allowed intents: ${Array.from(ALLOWED_INTENTS).join(', ')}`,
    'Params examples: volume_set -> {"level":40}, play_media -> {"query":"name"}, cast_url -> {"url":"http://..."}, scene_run -> {"scene":"movie-night"}, seek -> {"seconds":90}, input_switch -> {"input":"hdmi 2"}',
    `User command: ${JSON.stringify(String(text || ''))}`,
  ].join('\n');

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.ollamaModel || 'qwen2.5:1.5b',
        prompt,
        stream: false,
        format: 'json',
        options: { temperature: 0 },
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const payload = await res.json();
    const parsed = JSON.parse(payload.response || '{}');
    if (!ALLOWED_INTENTS.has(parsed.intent)) return null;
    return {
      intent: parsed.intent,
      params: parsed.params && typeof parsed.params === 'object' ? parsed.params : {},
      raw: String(text || ''),
      source: `ollama:${config.ollamaModel}`,
      confidence: 0.7,
    };
  } catch {
    return null;
  }
}

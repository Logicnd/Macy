const WMO_CODES = new Map([
  [0, { label: 'Clear sky', icon: 'sun' }],
  [1, { label: 'Mostly clear', icon: 'sun' }],
  [2, { label: 'Partly cloudy', icon: 'cloud' }],
  [3, { label: 'Overcast', icon: 'cloud' }],
  [45, { label: 'Fog', icon: 'cloud' }],
  [48, { label: 'Rime fog', icon: 'cloud' }],
  [51, { label: 'Light drizzle', icon: 'rain' }],
  [53, { label: 'Drizzle', icon: 'rain' }],
  [55, { label: 'Dense drizzle', icon: 'rain' }],
  [61, { label: 'Light rain', icon: 'rain' }],
  [63, { label: 'Rain', icon: 'rain' }],
  [65, { label: 'Heavy rain', icon: 'rain' }],
  [71, { label: 'Light snow', icon: 'snow' }],
  [73, { label: 'Snow', icon: 'snow' }],
  [75, { label: 'Heavy snow', icon: 'snow' }],
  [80, { label: 'Rain showers', icon: 'rain' }],
  [81, { label: 'Heavy showers', icon: 'rain' }],
  [95, { label: 'Thunderstorm', icon: 'storm' }],
]);

export function wmoMeta(code) {
  return WMO_CODES.get(Number(code)) || { label: `Code ${code}`, icon: 'cloud' };
}

export class WeatherService {
  constructor(config) {
    this.config = config;
    this.cache = null;
    this.cacheExpiresAt = 0;
    this.cacheTtlMs = 15 * 60 * 1000;
  }

  async getWeather({ force = false } = {}) {
    const now = Date.now();
    if (!force && this.cache && now < this.cacheExpiresAt) {
      return { ...this.cache, cached: true };
    }

    const params = new URLSearchParams({
      latitude: String(this.config.weatherLat),
      longitude: String(this.config.weatherLon),
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code',
      daily: 'temperature_2m_max,temperature_2m_min,weather_code',
      forecast_days: '3',
      timezone: 'auto',
    });

    const url = `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const current = json.current || {};
      const meta = wmoMeta(current.weather_code);
      const daily = json.daily || {};
      const forecast = (daily.time || []).map((date, idx) => {
        const dMeta = wmoMeta(daily.weather_code?.[idx]);
        return {
          date,
          highC: Math.round(daily.temperature_2m_max?.[idx] ?? 0),
          lowC: Math.round(daily.temperature_2m_min?.[idx] ?? 0),
          label: dMeta.label,
          icon: dMeta.icon,
        };
      });

      this.cache = {
        offline: false,
        source: 'open-meteo',
        location: this.config.weatherLocation,
        latitude: this.config.weatherLat,
        longitude: this.config.weatherLon,
        updatedAt: new Date().toISOString(),
        current: {
          temperatureC: Math.round(current.temperature_2m ?? 0),
          feelsLikeC: Math.round(current.apparent_temperature ?? 0),
          humidity: Math.round(current.relative_humidity_2m ?? 0),
          windKph: Math.round(current.wind_speed_10m ?? 0),
          weatherCode: current.weather_code ?? 0,
          label: meta.label,
          icon: meta.icon,
        },
        forecast,
      };
      this.cacheExpiresAt = now + this.cacheTtlMs;
      return { ...this.cache, cached: false };
    } catch (err) {
      if (this.cache) {
        return { ...this.cache, stale: true, error: err.message };
      }
      return {
        offline: true,
        source: 'open-meteo',
        location: this.config.weatherLocation,
        updatedAt: new Date().toISOString(),
        error: err.message,
        current: null,
        forecast: [],
      };
    }
  }
}

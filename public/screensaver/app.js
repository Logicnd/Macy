import { api } from '/shared/api.js';
import { ensureUnlocked } from '/shared/auth-gate.js';

function tickClock() {
  const now = new Date();
  document.getElementById('ss-time').textContent = now.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  document.getElementById('ss-date').textContent = now.toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}

async function init() {
  tickClock();
  setInterval(tickClock, 1000);
  await ensureUnlocked();

  let intervalSec = 15;
  try {
    const data = await api('/api/screensaver/photos');
    const cfg = data.config || {};
    intervalSec = Number(cfg.slideIntervalSec) || 15;
    if (cfg.showClock === false) {
      document.getElementById('ss-clock-card').classList.add('hidden');
    }
    if (cfg.showWeather !== false) {
      const w = await api('/api/weather');
      if (!w.offline && w.current) {
        document.getElementById('ss-weather-card').classList.remove('hidden');
        document.getElementById('ss-weather-temp').textContent = `${w.current.temperatureC}C`;
        document.getElementById('ss-weather-label').textContent = `${w.location} - ${w.current.label}`;
      }
    }

    const photos = data.photos || [];
    if (photos.length > 0) {
      let idx = 0;
      const stage = document.getElementById('ss-stage');
      const showSlide = () => {
        stage.style.backgroundImage = `url("${photos[idx].url}")`;
        idx = (idx + 1) % photos.length;
      };
      showSlide();
      if (photos.length > 1) {
        setInterval(showSlide, intervalSec * 1000);
      }
    }
  } catch {
    // Minimal clock screensaver still works offline
  }

  // Delay listener slightly so navigation click doesn't instantly exit
  setTimeout(() => {
    const exit = () => {
      window.location.href = '/';
    };
    window.addEventListener('keydown', exit, { once: true });
    window.addEventListener('mousedown', exit, { once: true });
    window.addEventListener('touchstart', exit, { once: true });
  }, 500);
}

init();

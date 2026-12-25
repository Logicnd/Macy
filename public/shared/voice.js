const TTS_KEY = 'macy_tts';

export function isTtsEnabled() {
  try {
    return localStorage.getItem(TTS_KEY) === '1';
  } catch {
    return false;
  }
}

export function setTtsEnabled(enabled) {
  try {
    localStorage.setItem(TTS_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function speakBrowser(text) {
  if (!text || typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(String(text));
    utter.rate = 1.02;
    utter.pitch = 1.0;
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export function extractWakeCommand(transcript) {
  const raw = String(transcript || '').trim();
  const match = raw.match(/\b(?:hey\s+|ok\s+|okay\s+)?macy[,:\s]+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function createWakeWordListener({ onCommand, onState } = {}) {
  const SpeechRec =
    typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
  if (!SpeechRec) {
    return {
      supported: false,
      start: () => {
        if (onState) onState('unsupported');
        return false;
      },
      stop: () => {},
      isActive: () => false,
    };
  }

  let rec = null;
  let active = false;

  function startInternal() {
    if (!active) return;
    rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = false;

    rec.onstart = () => {
      if (onState) onState('listening');
    };
    rec.onresult = (ev) => {
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        if (!ev.results[i].isFinal) continue;
        const transcript = ev.results[i][0]?.transcript || '';
        const cmd = extractWakeCommand(transcript);
        if (cmd && onCommand) {
          onCommand(cmd, transcript);
        }
      }
    };
    rec.onerror = (ev) => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        active = false;
        if (onState) onState('denied');
      }
    };
    rec.onend = () => {
      if (active) {
        setTimeout(startInternal, 400);
      } else if (onState) {
        onState('off');
      }
    };
    try {
      rec.start();
    } catch {
      active = false;
      if (onState) onState('off');
    }
  }

  return {
    supported: true,
    start: () => {
      active = true;
      startInternal();
      return true;
    },
    stop: () => {
      active = false;
      if (rec) {
        try {
          rec.stop();
        } catch {
          // ignore
        }
      }
      if (onState) onState('off');
    },
    isActive: () => active,
  };
}

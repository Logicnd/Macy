import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function speakOnHost(text) {
  const safeText = String(text || '').trim().slice(0, 400);
  if (!safeText) {
    return { ok: false, message: 'Nothing to speak.' };
  }
  if (process.platform !== 'win32') {
    return { ok: false, supported: false, message: 'Host SAPI TTS is currently Windows-only.' };
  }
  const script =
    'Add-Type -AssemblyName System.Speech; ' +
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ' +
    '$s.Speak($env:MACY_TTS_TEXT)';

  try {
    await execFileAsync('powershell.exe', ['-NoProfile', '-Command', script], {
      env: { ...process.env, MACY_TTS_TEXT: safeText },
      timeout: 15000,
    });
    return { ok: true, method: 'sapi', text: safeText, message: 'Spoke reply on host speakers.' };
  } catch (err) {
    return { ok: false, message: `Host TTS failed: ${err.message}` };
  }
}

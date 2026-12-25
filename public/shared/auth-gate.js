import { api, setToken, getToken } from './api.js';
import { icon } from './icons.js';

export async function ensureUnlocked() {
  let status;
  try {
    status = await api('/api/auth/status');
  } catch {
    return { authorized: false, offline: true };
  }

  if (status.authorized) {
    return status;
  }

  return new Promise((resolve) => {
    const existing = document.getElementById('macy-pin-gate');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'macy-pin-gate';
    overlay.style.cssText = [
      'position:fixed',
      'inset:0',
      'z-index:2000',
      'background-color:#141517',
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'padding:20px',
    ].join(';');

    overlay.innerHTML = `
      <div class="panel" style="width:100%;max-width:420px;border:2px solid #383a40;">
        <div class="panel-header">
          <span class="panel-title">${icon('lock', 16)}MACY PIN Required</span>
          <span class="tag tag-info">ANONYMOUS</span>
        </div>
        <div class="panel-body">
          <p class="muted" style="margin-top:0;font-size:0.92rem;">
            Enter the 6-digit PIN from the host console or local PC dashboard. No accounts, no tracking, LAN only.
          </p>
          <form id="macy-gate-form" style="display:flex;flex-direction:column;gap:10px;">
            <input id="macy-gate-pin" class="input mono" type="text" inputmode="numeric" maxlength="8" placeholder="6-digit PIN" required autofocus style="font-size:1.6rem;text-align:center;letter-spacing:0.25em;">
            <button type="submit" class="btn btn-primary">${icon('check', 16)}Unlock</button>
          </form>
          <div id="macy-gate-err" class="notice notice-error hidden" style="margin-top:10px;"></div>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    const input = overlay.querySelector('#macy-gate-pin');
    const errBox = overlay.querySelector('#macy-gate-err');
    const form = overlay.querySelector('#macy-gate-form');

    if (input) input.focus();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.classList.add('hidden');
      const pin = input.value.trim();
      if (!pin) return;
      try {
        const res = await api('/api/auth/pair', {
          method: 'POST',
          body: { pin },
        });
        if (res.token) {
          setToken(res.token);
          overlay.remove();
          const nextStatus = await api('/api/auth/status');
          resolve(nextStatus);
        } else {
          errBox.textContent = res.message || 'Invalid PIN.';
          errBox.classList.remove('hidden');
        }
      } catch (err) {
        errBox.textContent = err.message || 'Invalid PIN.';
        errBox.classList.remove('hidden');
        input.select();
      }
    });
  });
}

export async function lockSession() {
  const token = getToken();
  if (token) {
    try {
      await api('/api/auth/revoke', { method: 'POST' });
    } catch {
      // ignore
    }
  }
  setToken('');
  window.location.reload();
}

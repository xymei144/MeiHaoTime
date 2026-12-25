const pending = new Map();
const listeners = new Map();
let seq = 1;

const hasWebView = !!(window.chrome && window.chrome.webview);

if (hasWebView) {
  window.chrome.webview.addEventListener('message', (ev) => {
    const msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
    if (!msg) return;
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.ok) resolve(msg.data);
      else reject(new Error(msg.error || 'Bridge error'));
    } else if (msg.event) {
      const set = listeners.get(msg.event);
      if (set) set.forEach(fn => fn(msg.data));
    }
  });
}

export function callHost(action, payload = {}) {
  if (!hasWebView) {
    return fallbackHost(action, payload);
  }
  return new Promise((resolve, reject) => {
    const id = 'm_' + (seq++);
    pending.set(id, { resolve, reject });
    window.chrome.webview.postMessage(JSON.stringify({ id, action, payload }));
  });
}

export function onHostEvent(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event)?.delete(fn);
}

async function fallbackHost(action, payload) {
  if (action === 'storage.get') return localStorage.getItem('mht_' + payload.key);
  if (action === 'storage.set') { localStorage.setItem('mht_' + payload.key, payload.value); return true; }
  if (action === 'storage.remove') { localStorage.removeItem('mht_' + payload.key); return true; }
  if (action === 'window.getState') return { maximized: false, fullscreen: false, proxyBaseUrl: location.origin, space: 'primary', dataDir: './data/primary', downloadDir: './data/primary/downloads' };
  if (action === 'http.request') {
    const r = await fetch(payload.url, { method: payload.method || 'GET', headers: payload.headers });
    const body = await r.text();
    return { status: r.status, ok: r.ok, url: r.url, headers: {}, body };
  }
  return null;
}

export function showToast(text, duration = 2200) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = text;
  root.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

function escDialogText(str = '') {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function showConfirmDialog(opts = {}) {
  const cfg = typeof opts === 'string' ? { message: opts } : (opts || {});
  const {
    title = '确认操作',
    message = '',
    confirmText = '确定',
    cancelText = '取消',
    danger = false
  } = cfg;

  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'app-dialog-backdrop';
    backdrop.innerHTML = `
      <div class="app-dialog-card" role="dialog" aria-modal="true">
        <div class="app-dialog-title">${escDialogText(title)}</div>
        ${message ? `<div class="app-dialog-msg">${escDialogText(message)}</div>` : ''}
        <div class="app-dialog-actions">
          <button type="button" class="app-dialog-btn" data-dlg-act="cancel">${escDialogText(cancelText)}</button>
          <button type="button" class="app-dialog-btn ${danger ? 'is-danger' : 'is-primary'}" data-dlg-act="confirm">${escDialogText(confirmText)}</button>
        </div>
      </div>
    `;

    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      resolve(val);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      }
    };

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(false);
    });
    backdrop.querySelector('[data-dlg-act="cancel"]')?.addEventListener('click', () => finish(false));
    backdrop.querySelector('[data-dlg-act="confirm"]')?.addEventListener('click', () => finish(true));
    document.addEventListener('keydown', onKeyDown, true);
    document.body.appendChild(backdrop);
    backdrop.querySelector('[data-dlg-act="confirm"]')?.focus();
  });
}

export function showPromptDialog(opts = {}) {
  const cfg = typeof opts === 'string' ? { title: opts } : (opts || {});
  const {
    title = '请输入',
    message = '',
    defaultValue = '',
    placeholder = '',
    confirmText = '确定',
    cancelText = '取消',
    inputType = 'text'
  } = cfg;

  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'app-dialog-backdrop';
    backdrop.innerHTML = `
      <div class="app-dialog-card" role="dialog" aria-modal="true">
        <div class="app-dialog-title">${escDialogText(title)}</div>
        ${message ? `<div class="app-dialog-msg">${escDialogText(message)}</div>` : ''}
        <input class="app-dialog-input" type="${escDialogText(inputType)}" value="${escDialogText(defaultValue)}" placeholder="${escDialogText(placeholder)}" />
        <div class="app-dialog-actions">
          <button type="button" class="app-dialog-btn" data-dlg-act="cancel">${escDialogText(cancelText)}</button>
          <button type="button" class="app-dialog-btn is-primary" data-dlg-act="confirm">${escDialogText(confirmText)}</button>
        </div>
      </div>
    `;

    const inputEl = backdrop.querySelector('.app-dialog-input');
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      resolve(val);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        finish(inputEl ? inputEl.value : '');
      }
    };

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(null);
    });
    backdrop.querySelector('[data-dlg-act="cancel"]')?.addEventListener('click', () => finish(null));
    backdrop.querySelector('[data-dlg-act="confirm"]')?.addEventListener('click', () => finish(inputEl ? inputEl.value : ''));
    document.addEventListener('keydown', onKeyDown, true);
    document.body.appendChild(backdrop);
    if (inputEl) {
      inputEl.focus();
      inputEl.select();
    }
  });
}

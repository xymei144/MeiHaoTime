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
  if (action === 'storage.get') return localStorage.getItem('wb_' + payload.key);
  if (action === 'storage.set') { localStorage.setItem('wb_' + payload.key, payload.value); return true; }
  if (action === 'storage.remove') { localStorage.removeItem('wb_' + payload.key); return true; }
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

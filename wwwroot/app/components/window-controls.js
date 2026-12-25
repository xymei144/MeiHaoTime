import { callHost, onHostEvent } from '../core/bridge.js';

export function initWindowControls() {
  const host = document.getElementById('win-controls');
  if (!host) return;

  const maxBtn = host.querySelector('[data-win="max"]');
  const applyMaximized = (isMax) => {
    document.getElementById('app')?.classList.toggle('is-window-maximized', !!isMax);
    if (!maxBtn) return;
    maxBtn.classList.toggle('is-maximized', !!isMax);
    const label = isMax ? '还原' : '最大化';
    maxBtn.title = label;
    maxBtn.setAttribute('aria-label', label);
  };

  const appEl = document.getElementById('app');
  if (appEl && !appEl.querySelector('.win-resize-handle')) {
    const dirs = ['top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
    dirs.forEach((dir) => {
      const handle = document.createElement('div');
      handle.className = `win-resize-handle is-${dir}`;
      handle.dataset.resize = dir;
      handle.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        callHost('window.startResize', { dir });
      });
      appEl.appendChild(handle);
    });
  }

  callHost('window.getState')
    .then((s) => applyMaximized(!!s?.maximized))
    .catch(() => {});

  onHostEvent('window.stateChanged', (d) => applyMaximized(!!d?.maximized));

  host.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-win]');
    if (!btn) return;
    const act = btn.dataset.win;
    if (act === 'min') callHost('window.minimize');
    else if (act === 'max') {
      const isMax = await callHost('window.maximize');
      applyMaximized(!!isMax);
    }
    else if (act === 'close') callHost('window.close');
  });

  const dragZoneSelector = '.pc-sb-brand, .discover-topbar, .detail-topbar, .page-header, .aud-topbar, .search-topbar';
  const noDragSelector = 'button, a, input, select, textarea, label, [role="button"], .search-pill-box, .win-controls, .win-resize-handle, .modal-backdrop, .app-dialog-backdrop, .poster-card, .chip-btn, .circle-icon-btn';
  const isDragHit = (e) => {
    const t = e.target;
    if (!t || !t.closest) return false;
    if (t.closest(noDragSelector)) return false;
    return e.clientY <= 56 || Boolean(t.closest(dragZoneSelector));
  };
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.detail !== 1) return;
    if (!isDragHit(e)) return;
    e.preventDefault();
    callHost('window.startDrag');
  });
  document.addEventListener('dblclick', async (e) => {
    if (e.button !== 0) return;
    if (!isDragHit(e)) return;
    const isMax = await callHost('window.maximize');
    applyMaximized(!!isMax);
  });
}

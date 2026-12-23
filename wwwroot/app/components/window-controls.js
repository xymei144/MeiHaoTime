import { callHost } from '../core/bridge.js';

export function initWindowControls() {
  const host = document.getElementById('win-controls');
  if (!host) return;
  host.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-win]');
    if (!btn) return;
    const act = btn.dataset.win;
    if (act === 'min') callHost('window.minimize');
    else if (act === 'max') callHost('window.maximize');
    else if (act === 'close') callHost('window.close');
  });
}

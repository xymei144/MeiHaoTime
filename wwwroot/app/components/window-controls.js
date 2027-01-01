import { callHost, onHostEvent } from '../core/bridge.js';
import { state, saveSettings } from '../core/state.js';

let closeDialogOpen = false;

function handleWindowCloseRequest() {
  const pref = state.settings?.closeAction || 'ask';
  if (pref === 'tray') {
    callHost('window.hideToTray');
    return;
  }
  if (pref === 'exit') {
    callHost('window.forceExit');
    return;
  }
  if (closeDialogOpen) return;
  closeDialogOpen = true;

  const bd = document.createElement('div');
  bd.className = 'app-dialog-backdrop';
  bd.innerHTML = `
    <div class="app-dialog-card" role="dialog" aria-modal="true" style="max-width:410px;">
      <div class="app-dialog-title">关闭莓好时光</div>
      <div class="app-dialog-message">请选择关闭窗口后的操作，最小化到托盘后可在右下角状态栏随时点击恢复。</div>
      <label style="display:flex;align-items:center;gap:8px;margin-top:2px;margin-bottom:16px;font-size:12.5px;color:var(--text-secondary);cursor:pointer;user-select:none;">
        <input type="checkbox" id="wc-remember-chk" style="width:15px;height:15px;accent-color:var(--accent-primary);cursor:pointer;" />
        <span>记住我的选择（可在「设置 → 外观与窗口」修改）</span>
      </label>
      <div class="app-dialog-actions" style="justify-content:flex-end;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn-tonal-pill" id="wc-btn-cancel" style="height:36px;padding:0 16px;">取消</button>
        <button type="button" class="btn-tonal-pill" id="wc-btn-exit" style="height:36px;padding:0 16px;">直接退出</button>
        <button type="button" class="btn-primary-pill" id="wc-btn-tray" style="height:36px;padding:0 18px;">最小化到托盘</button>
      </div>
    </div>
  `;
  const cleanup = () => {
    closeDialogOpen = false;
    bd.remove();
  };
  bd.addEventListener('click', (e) => { if (e.target === bd) cleanup(); });
  bd.querySelector('#wc-btn-cancel')?.addEventListener('click', cleanup);
  bd.querySelector('#wc-btn-tray')?.addEventListener('click', async () => {
    const remember = bd.querySelector('#wc-remember-chk')?.checked;
    cleanup();
    if (remember) await saveSettings({ closeAction: 'tray' }, true);
    callHost('window.hideToTray');
  });
  bd.querySelector('#wc-btn-exit')?.addEventListener('click', async () => {
    const remember = bd.querySelector('#wc-remember-chk')?.checked;
    cleanup();
    if (remember) await saveSettings({ closeAction: 'exit' }, true);
    callHost('window.forceExit');
  });
  document.body.appendChild(bd);
}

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
  onHostEvent('window.closeRequested', handleWindowCloseRequest);

  host.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-win]');
    if (!btn) return;
    const act = btn.dataset.win;
    if (act === 'min') callHost('window.minimize');
    else if (act === 'max') {
      const isMax = await callHost('window.maximize');
      applyMaximized(!!isMax);
    }
    else if (act === 'close') handleWindowCloseRequest();
  });

  const dragZoneSelector = '.pc-sb-brand, .cinema-topbar, .discover-topbar, .detail-topbar, .page-header, .aud-topbar, .search-topbar';
  const noDragSelector = 'button, a, input, select, textarea, label, [role="button"], .search-pill-box, .cinema-apple-pill, .cinema-source-pill, .glass-icon-btn, .cinema-source-drawer, .cinema-drawer-backdrop, .cinema-brand-btn, .cinema-space-pill, .win-controls, .win-resize-handle, .modal-backdrop, .app-dialog-backdrop, .poster-card, .chip-btn, .circle-icon-btn';
  const isDragHit = (e) => {
    const t = e.target;
    if (!t || !t.closest) return false;
    if (t.closest(noDragSelector)) return false;
    return e.clientY <= 62 || Boolean(t.closest(dragZoneSelector));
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

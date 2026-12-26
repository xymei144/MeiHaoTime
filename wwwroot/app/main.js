import { state, subscribe, loadInitialState, popRoute } from './core/state.js';
import { onHostEvent } from './core/bridge.js';
import { logDiag } from './core/diagnostics.js';
import { initWindowControls } from './components/window-controls.js';
import { renderBottomNav } from './components/bottom-nav.js';
import { renderDiscover } from './views/discover.js';
import { renderFavorites } from './views/favorites.js';
import { renderSettings, renderSettingsSub } from './views/settings.js';
import { renderSearch } from './views/search.js';
import { renderMoreGrid } from './views/more.js';
import { renderDetail } from './views/detail.js';
import { renderPlayer, disposeActivePlayer } from './views/player.js';
import { renderAudioPlayer, updateMiniBar } from './views/audio-player.js';
import { startReminderWatcher } from './core/m3u.js';
import { autoMigrateExistingSources } from './core/source-runtime.js';
import { checkForAppUpdate } from './core/updater.js';

function renderApp() {
  const root = document.getElementById('view-root');
  if (!root) return;

  const appEl = document.getElementById('app');
  const isPlayer = state.route?.name === 'player';
  appEl?.classList.toggle('is-player-route', isPlayer);
  if (!isPlayer) {
    disposeActivePlayer();
    appEl?.classList.remove('player-hud-hidden');
    appEl?.classList.remove('has-player-drawer');
  }
  if (state.route || state.tab !== 'discover') appEl?.classList.remove('is-win-over-hero');

  renderBottomNav();
  updateMiniBar();

  try {
    if (state.route) {
      const { name, params } = state.route;
      if (name === 'search') return renderSearch(root, params);
      if (name === 'more') return renderMoreGrid(root, params);
      if (name === 'detail') return renderDetail(root, params);
      if (name === 'player') return renderPlayer(root, params);
      if (name === 'audio') return renderAudioPlayer(root, params);
      if (name === 'settings-sub') return renderSettingsSub(root, params);
    }

    if (state.tab === 'favorites') return renderFavorites(root);
    if (state.tab === 'settings') return renderSettings(root);
    return renderDiscover(root);
  } catch (err) {
    const viewName = state.route?.name || state.tab || 'unknown';
    const msg = String(err?.message || err || '未知错误');
    logDiag('error', 'router', `${viewName}: ${err?.stack || msg}`);
    const safeMsg = msg.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    root.innerHTML = `
      <div class="empty-state" style="min-height:60vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:32px;text-align:center;">
        <div style="font-size:18px;font-weight:600;color:var(--text-primary,#fff);">页面渲染遇到问题</div>
        <div style="max-width:520px;font-size:13px;line-height:1.6;color:var(--text-secondary,rgba(255,255,255,0.68));word-break:break-word;">${safeMsg}</div>
        <button type="button" id="mht-route-fallback-btn" class="btn-primary-pill" style="flex:0 0 auto;padding:8px 20px;">返回上一页</button>
      </div>
    `;
    root.querySelector('#mht-route-fallback-btn')?.addEventListener('click', () => {
      if (state.route) popRoute();
      else {
        state.tab = 'discover';
        renderApp();
      }
    });
  }
}

window.__mhtImgError = function (img) {
  if (!img) return;
  try {
    const fallbacks = img.dataset.fallbacks ? JSON.parse(img.dataset.fallbacks) : [];
    if (Array.isArray(fallbacks) && fallbacks.length > 0) {
      const next = fallbacks.shift();
      img.dataset.fallbacks = JSON.stringify(fallbacks);
      if (next && next !== img.src) {
        img.src = next;
        return;
      }
    }
  } catch { }

  const orig = img.dataset.origSrc || img.getAttribute('src') || '';
  const proxyBase = state.hostPaths?.proxyBaseUrl || '';
  if (img.dataset.proxied !== '1' && proxyBase && /^https?:\/\//i.test(orig) && !orig.startsWith(proxyBase)) {
    img.dataset.proxied = '1';
    let hdrPart = '';
    try {
      const uo = new URL(orig);
      const ref = uo.hostname.includes('yangshipin.cn') || uo.hostname.includes('cctv.')
        ? 'https://www.yangshipin.cn/'
        : `${uo.origin}/`;
      hdrPart = `&headers=${encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify({ Referer: ref })))))}`;
    } catch { }
    img.src = `${proxyBase}/proxy?url=${encodeURIComponent(orig)}${hdrPart}`;
    return;
  }

  img.style.display = 'none';
  const fb = img.nextElementSibling;
  if (fb && fb.classList.contains('img-fallback-box')) {
    fb.style.display = 'flex';
  }
};

function installDragScroll() {
  let activeEl = null;
  let startX = 0;
  let scrollLeft = 0;
  let moved = false;

  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const track = e.target.closest('.rail-track, .cast-track, .chips-scroller');
    if (!track || track._railCtrlBound) return;
    activeEl = track;
    startX = e.clientX;
    scrollLeft = track.scrollLeft;
    moved = false;
  });

  window.addEventListener('mousemove', (e) => {
    if (!activeEl) return;
    const dx = e.clientX - startX;
    if (Math.abs(dx) > 6) moved = true;
    if (moved) activeEl.scrollLeft = scrollLeft - dx;
  });

  window.addEventListener('mouseup', () => {
    if (!activeEl) return;
    const targetEl = activeEl;
    activeEl = null;
    if (moved) {
      const preventClick = (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      targetEl.addEventListener('click', preventClick, { capture: true, once: true });
      setTimeout(() => targetEl.removeEventListener('click', preventClick, { capture: true }), 80);
    }
  });
}

async function boot() {
  initWindowControls();
  installDragScroll();
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Escape') return;
    if (document.querySelector('.app-dialog-backdrop')) return;
    if (state.route?.name === 'player') return;
    const active = document.activeElement;
    if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
      active.blur();
      return;
    }
    const modalRoot = document.getElementById('modal-root');
    if (modalRoot && modalRoot.innerHTML.trim()) {
      modalRoot.innerHTML = '';
      return;
    }
    if (state.route) {
      e.preventDefault();
      popRoute();
    }
  });
  await loadInitialState();
  const loggedDlFailures = new Map();
  onHostEvent('download.progress', (item) => {
    if (!item?.id) return;
    if (item.status === 'failed') {
      const errMsg = item.error || '下载失败';
      if (loggedDlFailures.get(item.id) !== errMsg) {
        loggedDlFailures.set(item.id, errMsg);
        logDiag('error', 'download', `${item.title || item.id}: ${errMsg}`);
      }
    } else if (item.status === 'downloading' || item.status === 'queued') {
      loggedDlFailures.delete(item.id);
    }
  });
  startReminderWatcher();
  subscribe(renderApp);
  renderApp();
  autoMigrateExistingSources().then(changed => {
    if (changed) renderApp();
  }).catch(() => {});
  setTimeout(() => { checkForAppUpdate({ silent: true }).catch(() => {}); }, 2500);
}

boot();

import { state, subscribe, loadInitialState, popRoute, goForward, pushRoute, saveSettings } from './core/state.js';
import { callHost, onHostEvent, showToast } from './core/bridge.js';
import { buildSingBoxConfig, normalizeSidecarProxyState, getAllSidecarNodes } from './core/proxy-parser.js';
import { logDiag } from './core/diagnostics.js';
import { initWindowControls } from './components/window-controls.js';
import { initCommandPalette } from './components/command-palette.js';
import { initLiquidGlass, refreshLiquidGlass } from './components/liquid-glass.js';
import { initMicroMotion } from './components/micro-motion.js';
import { initCustomSelects } from './components/custom-select.js';
import { renderBottomNav } from './components/bottom-nav.js';
import { renderDiscover, cleanupEmbeddedWebCinema } from './views/discover.js';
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
import { maybeShowUpdateAnnouncement } from './core/changelog.js';

let lastViewKey = '';
let lastRouteDepth = 0;
const scrollPosByViewKey = new Map();

function renderApp() {
  const root = document.getElementById('view-root');
  if (!root) return;

  const appEl = document.getElementById('app');
  const isPlayer = state.route?.name === 'player';
  const routeCat = state.route?.name === 'more' ? `:${state.route.params?.catId || ''}:${state.route.params?.title || ''}` : '';
  const viewKey = state.route
    ? `r:${state.route.name}:${state.route.params?.item?.id || ''}${routeCat}`
    : `t:${state.tab}`;
  const routeDepth = state.routeStack.length + (state.route ? 1 : 0);
  const viewChanged = lastViewKey !== viewKey;
  if (lastViewKey && viewChanged) {
    scrollPosByViewKey.set(lastViewKey, root.scrollTop || 0);
  }
  const isBackNav = viewChanged && routeDepth < lastRouteDepth;
  const targetScrollTop = !viewChanged
    ? root.scrollTop
    : (isBackNav ? (scrollPosByViewKey.get(viewKey) || 0) : 0);
  const shouldAnimate = Boolean(lastViewKey && viewChanged && !isPlayer);
  lastViewKey = viewKey;
  lastRouteDepth = routeDepth;
  appEl?.classList.toggle('is-player-route', isPlayer);
  if (!isPlayer) {
    disposeActivePlayer();
    appEl?.classList.remove('player-hud-hidden');
    appEl?.classList.remove('has-player-drawer');
  }
  if (state.route || state.tab !== 'discover') {
    appEl?.classList.remove('is-win-over-hero');
    cleanupEmbeddedWebCinema(isPlayer || state.tab !== 'discover');
  }

  renderBottomNav();
  updateMiniBar();

  const triggerEnter = () => {
    if (!shouldAnimate) return;
    root.classList.remove('is-view-entering');
    void root.offsetWidth;
    root.classList.add('is-view-entering');
    clearTimeout(root._enterTimer);
    root._enterTimer = setTimeout(() => root.classList.remove('is-view-entering'), 270);
  };

  const renderCurrentRoute = () => {
    try {
      if (state.route) {
        const { name, params } = state.route;
        if (name === 'search') { renderSearch(root, params); return true; }
        if (name === 'more') { renderMoreGrid(root, params); return true; }
        if (name === 'detail') { renderDetail(root, params); return true; }
        if (name === 'player') { renderPlayer(root, params); return false; }
        if (name === 'audio') { renderAudioPlayer(root, params); return true; }
        if (name === 'settings-sub') { renderSettingsSub(root, params); return true; }
      }

      if (state.tab === 'favorites') { renderFavorites(root); return true; }
      if (state.tab === 'settings') { renderSettings(root); return true; }
      renderDiscover(root);
      return true;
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
      return false;
    }
  };

  const canUseViewTransition = shouldAnimate
    && state.settings.viewTransitions !== false
    && typeof document.startViewTransition === 'function'
    && !isPlayer
    && state.route?.name !== 'audio';

  const applyScrollAfterRender = () => {
    if (!viewChanged) return;
    root.scrollTop = targetScrollTop;
    const bar = document.getElementById('cinema-topbar');
    if (bar) bar.classList.toggle('is-scrolled', root.scrollTop > 24);
  };

  if (canUseViewTransition) {
    const usePosterMorph = (state.settings.cinemaTheme || 'appletv') !== 'appletv';
    const originImg = usePosterMorph ? window.__mhtTransitionPosterImg : null;
    if (originImg && originImg.isConnected) {
      originImg.style.viewTransitionName = 'active-poster';
    }
    const pickVisibleDetailImg = () => {
      if (!usePosterMorph) return null;
      const imgs = root.querySelectorAll('.detail-hero-poster img, .detail-backdrop-banner img');
      for (const el of imgs) {
        const box = el.closest('.detail-hero-poster') || el;
        if (getComputedStyle(box).display !== 'none') return el;
      }
      return null;
    };
    try {
      const vt = document.startViewTransition(() => {
        if (originImg && originImg.isConnected) originImg.style.viewTransitionName = '';
        window.__mhtRestoringBack = isBackNav;
        try {
          renderCurrentRoute();
        } finally {
          window.__mhtRestoringBack = false;
        }
        applyScrollAfterRender();
        const detailPoster = pickVisibleDetailImg();
        if (detailPoster) detailPoster.style.viewTransitionName = 'active-poster';
      });
      vt.finished.finally(() => {
        if (originImg) originImg.style.viewTransitionName = '';
        const dp = pickVisibleDetailImg();
        if (dp) dp.style.viewTransitionName = '';
        window.__mhtTransitionPosterImg = null;
        refreshLiquidGlass();
      });
      return;
    } catch {
      if (originImg) originImg.style.viewTransitionName = '';
    }
  }

  window.__mhtRestoringBack = isBackNav;
  let animateFallback = false;
  try {
    animateFallback = renderCurrentRoute();
  } finally {
    window.__mhtRestoringBack = false;
  }
  applyScrollAfterRender();
  if (animateFallback && !isBackNav) triggerEnter();
  refreshLiquidGlass();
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
  initCommandPalette();
  initLiquidGlass();
  initMicroMotion();
  installDragScroll();
  window.__mhtNavBack = () => {
    const topDialog = document.querySelector('.modal-overlay, .app-dialog-backdrop, .cmdk-overlay');
    if (topDialog) {
      topDialog.remove();
      return true;
    }
    const modalRoot = document.getElementById('modal-root');
    if (modalRoot && modalRoot.innerHTML.trim()) {
      modalRoot.innerHTML = '';
      return true;
    }
    if (document.getElementById('cinema-source-drawer')?.classList.contains('is-open')) {
      document.getElementById('cn-drawer-close')?.click();
      return true;
    }
    if (document.getElementById('detail-more-menu')) {
      document.getElementById('detail-more')?.click();
      return true;
    }
    if (state.route?.name === 'player' && window.__mhtPlayerHandleBack?.()) {
      return true;
    }
    if (!state.route && state.tab === 'discover' && document.getElementById('web-canvas-slot')) {
      callHost('webView.goBack').catch(() => {});
      return true;
    }
    return popRoute();
  };
  window.__mhtNavForward = () => {
    if (!state.route && state.tab === 'discover' && document.getElementById('web-canvas-slot')) {
      callHost('webView.goForward').catch(() => {});
      return true;
    }
    return goForward();
  };
  let lastSideNavAt = 0;
  const dedupSideNav = (fn) => {
    const now = Date.now();
    if (now - lastSideNavAt < 140) return false;
    lastSideNavAt = now;
    return fn();
  };
  const origNavBack = window.__mhtNavBack;
  const origNavFwd = window.__mhtNavForward;
  window.__mhtNavBack = () => dedupSideNav(origNavBack);
  window.__mhtNavForward = () => dedupSideNav(origNavFwd);
  window.addEventListener('mouseup', (e) => {
    if (e.button === 3) {
      e.preventDefault();
      e.stopPropagation();
      window.__mhtNavBack();
    } else if (e.button === 4) {
      e.preventDefault();
      e.stopPropagation();
      window.__mhtNavForward();
    }
  }, true);
  window.addEventListener('auxclick', (e) => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  document.addEventListener('click', (e) => {
    const card = e.target.closest?.('.poster-card, .apple-wide-card, .cw-card, .search-card');
    const img = card?.querySelector?.('img');
    if (img && img.complete && img.naturalWidth > 0) {
      window.__mhtTransitionPosterImg = img;
    }
  }, true);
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
  const sp = normalizeSidecarProxyState(state.settings.sidecarProxy);
  state.settings.sidecarProxy = sp;
  if (sp.enabled && sp.autoStart && getAllSidecarNodes(sp).length > 0) {
    try {
      const { configJson, nodePortMap } = buildSingBoxConfig(sp);
      sp.nodePortMap = nodePortMap;
      callHost('proxy.start', { configJson, port: sp.port || 17890, mode: sp.mode || 'smart' }).catch(() => {});
    } catch { }
  }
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
  onHostEvent('webCinema.playInNative', (d) => {
    if (!d?.url) return;
    const title = d.title || '网页视频';
    const item = {
      id: `wc_${Date.now()}`,
      sourceId: 'web_cinema',
      title,
      mediaType: 'movie',
      poster: ''
    };
    pushRoute({
      name: 'player',
      params: {
        item,
        episodes: [{ title, url: d.url, headers: d.headers || {} }],
        episodeIndex: 0
      }
    });
  });
  onHostEvent('webCinema.bookmark', async (d) => {
    if (!d?.url) return;
    const cur = Array.isArray(state.settings.webCinemaBookmarks) ? [...state.settings.webCinemaBookmarks] : [];
    const idx = cur.findIndex(x => x.url === d.url);
    const entry = { url: d.url, title: d.title || d.url, addedAt: Date.now() };
    if (idx >= 0) cur[idx] = entry;
    else cur.unshift(entry);
    await saveSettings({ webCinemaBookmarks: cur }, true);
    showToast(`已收藏网页站点：${entry.title}`);
  });
  startReminderWatcher();
  initCustomSelects();
  subscribe(renderApp);
  renderApp();
  maybeShowUpdateAnnouncement();
  autoMigrateExistingSources().then(changed => {
    if (changed) renderApp();
  }).catch(() => {});
  setTimeout(() => { checkForAppUpdate({ silent: true }).catch(() => {}); }, 2500);
}

boot();

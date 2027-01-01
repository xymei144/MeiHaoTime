import { state, clearRoutes, pushRoute, notify, toggleFavorite, isFavorite, saveSettings } from '../core/state.js';
import { loadTmdbDiscover, loadArtworkCache, getCachedArtwork, enrichArtworkByTitle, saveSourceFallbackArtwork } from '../core/tmdb.js';
import { loadZhuixinDiscover } from '../core/zhuixin.js';
import { loadLiveSource } from '../core/m3u.js';
import { getAllHomeSources, loadJsSourceDiscover, loadJsSourceDetail, loadVodDiscover, invokeJsLogin, getJsSourceMeta, extractSourceBaseUrl, resolveSourceBaseUrlAsync } from '../core/source-runtime.js';
import { resolveProxyUrlForSource } from '../core/proxy-parser.js';
import { setActiveSettingsSection } from './settings.js';
import { formatSourceError } from '../core/diagnostics.js';
import { callHost, onHostEvent, showToast } from '../core/bridge.js';
import { renderPosterCard, escapeHtml, escapeAttr } from '../components/poster-card.js';
import { attachNavScrollAutoHide } from '../components/bottom-nav.js';
import { refreshLiquidGlass, updateLiquidGlassTone } from '../components/liquid-glass.js';
import { triggerHeartBurst } from '../components/micro-motion.js';
import { svgIcon } from '../components/icons.js';
import { openSourceSheet, renderSourceIconHtml } from './source-sheet.js';

const discoverCache = new Map(); // sourceId -> { ts, data }
const jsMetaCache = new Map();   // sourceId -> metadata
const STALE_MS = 30 * 60 * 1000;
const EXPIRE_MS = 7 * 24 * 60 * 60 * 1000;
let diskCacheLoaded = false;
let prewarmStarted = false;
let saveCacheTimer = null;

function trimCard(c) {
  if (!c) return c;
  const { raw, ...rest } = c;
  return rest;
}

function trimDiscoverData(d) {
  if (!d) return d;
  return {
    ...d,
    heroItems: (d.heroItems || []).slice(0, 8).map(trimCard),
    rails: (d.rails || []).map(r => ({ ...r, items: (r.items || []).slice(0, 24).map(trimCard) }))
  };
}

async function loadDiskDiscoverCache() {
  if (diskCacheLoaded) return;
  diskCacheLoaded = true;
  try {
    const raw = await callHost('storage.get', { key: 'discover_cache' });
    if (!raw) return;
    const obj = JSON.parse(raw);
    const now = Date.now();
    for (const [k, v] of Object.entries(obj || {})) {
      if (v && v.data && v.ts && now - v.ts < EXPIRE_MS) {
        discoverCache.set(k, v);
      }
    }
  } catch { }
}

function saveDiskDiscoverCache() {
  if (saveCacheTimer) clearTimeout(saveCacheTimer);
  saveCacheTimer = setTimeout(async () => {
    try {
      const entries = [...discoverCache.entries()]
        .sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0))
        .slice(0, 20);
      const obj = {};
      for (const [k, v] of entries) {
        obj[k] = { ts: v.ts, data: trimDiscoverData(v.data) };
      }
      await callHost('storage.set', { key: 'discover_cache', value: JSON.stringify(obj) });
    } catch { }
  }, 800);
}

function schedulePrewarm(currentId) {
  if (prewarmStarted) return;
  prewarmStarted = true;
  setTimeout(async () => {
    const candidates = getAllHomeSources()
      .filter(s => s.id !== currentId)
      .slice(0, 4)
      .filter(s => {
        const c = discoverCache.get(s.id);
        return !c || (Date.now() - c.ts > STALE_MS);
      });
    if (candidates.length === 0) return;
    let idx = 0;
    const workers = Array.from({ length: Math.min(2, candidates.length) }, async () => {
      while (idx < candidates.length) {
        const src = candidates[idx++];
        try {
          const d = await fetchDiscoverForSource(src, { fastOnly: true });
          if (d && (d.rails?.length > 0 || d.heroItems?.length > 0)) {
            discoverCache.set(src.id, { ts: Date.now(), data: d });
            saveDiskDiscoverCache();
          }
        } catch { }
      }
    });
    await Promise.all(workers);
  }, 2000);
}

let discoverState = {
  sourceId: null,
  data: null,
  heroIndex: 0,
  heroTimer: null,
  loading: false,
  error: null
};

export function invalidateDiscoverCache(sourceId = null) {
  if (sourceId) {
    discoverCache.delete(sourceId);
  } else {
    discoverCache.clear();
    diskCacheLoaded = false;
    prewarmStarted = false;
  }
  discoverState.sourceId = null;
  discoverState.data = null;
  discoverState.heroIndex = 0;
}

let heroEnrichSeq = 0;

function isLiveSource(activeSource, data) {
  if (!activeSource) return false;
  if (activeSource.group === '直播' || activeSource.data?.isLive) return true;
  const folderId = state.settings.sourceFolderMap?.[activeSource.id];
  if (folderId) {
    if (folderId === 'live') return true;
    const folder = (state.settings.sourceFolders || []).find(f => f.id === folderId);
    if (folder && /直播/.test(folder.name || '')) return true;
  }
  const items = data?.heroItems || [];
  if (items.length > 0 && items.every(h => h.isLive || h.mediaType === 'live')) return true;
  return false;
}

function applyArtworkToHero(hero, art) {
  if (!hero || !art) return false;
  let changed = false;
  if (art.found) {
    if (art.backdrop && hero.backdrop !== art.backdrop) {
      hero.backdrop = art.backdrop;
      hero._hasTrueBackdrop = true;
      changed = true;
    }
    if (art.poster && (!hero.poster || art.poster !== hero.poster)) {
      hero.poster = art.poster;
      changed = true;
    }
    if (art.logoUrl && hero.logoUrl !== art.logoUrl) {
      hero.logoUrl = art.logoUrl;
      changed = true;
    }
    if (art.rating && !hero.rating) {
      hero.rating = art.rating;
      changed = true;
    }
    if (art.genres?.length && !hero.genres?.length) {
      hero.genres = art.genres;
      changed = true;
    }
    if (art.year && !hero.year) {
      hero.year = art.year;
      changed = true;
    }
    if (art.overview && (!hero.overview || hero.overview === hero.subtitle)) {
      hero.overview = art.overview;
      changed = true;
    }
    hero._artEnriched = true;
  } else if (art.fallback) {
    const fb = art.fallback;
    if (fb.overview && (!hero.overview || hero.overview === hero.subtitle)) {
      hero.overview = fb.overview;
      changed = true;
    }
    if (fb.rating && !hero.rating) {
      hero.rating = fb.rating;
      changed = true;
    }
    if (fb.year && !hero.year) {
      hero.year = fb.year;
      changed = true;
    }
    if (fb.genres?.length && !hero.genres?.length) {
      hero.genres = fb.genres;
      changed = true;
    }
  }
  return changed;
}

function applyCachedArtworkToHeroList(activeSource, data) {
  if (!data?.heroItems?.length || activeSource?.id === 'tmdb' || isLiveSource(activeSource, data)) return;
  for (const h of data.heroItems) {
    const cached = getCachedArtwork(h.title, h.year || '');
    if (cached) applyArtworkToHero(h, cached);
  }
}

let webViewState = { url: '', title: '', canGoBack: false, canGoForward: false, loading: false, blockedAds: 0, sniffed: null, sourceId: '' };
let webViewEventsBound = false;
let currentWebSyncToolbar = null;
let webSlotResizeObserver = null;
let webAttachRaf = 0;

export function cleanupEmbeddedWebCinema(stopMedia = false) {
  if (webAttachRaf) {
    cancelAnimationFrame(webAttachRaf);
    webAttachRaf = 0;
  }
  if (webSlotResizeObserver) {
    webSlotResizeObserver.disconnect();
    webSlotResizeObserver = null;
  }
  callHost('webView.hide', { stopMedia }).catch(() => {});
}

function getPhysicalRect(el) {
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  return {
    x: Math.max(0, Math.round(r.left * dpr)),
    y: Math.max(0, Math.round(r.top * dpr)),
    width: Math.max(200, Math.round(r.width * dpr)),
    height: Math.max(180, Math.round(r.height * dpr))
  };
}

const isBlankUrl = (u) => !u || /^about:blank/i.test(String(u).trim());

function renderEmbeddedWebCinema(root, activeSource) {
  const sameSrc = webViewState.sourceId === activeSource.id;
  if (!sameSrc) {
    webViewState = {
      url: activeSource.data?.url || '',
      title: activeSource.name || '网页影院',
      canGoBack: false,
      canGoForward: false,
      loading: true,
      blockedAds: 0,
      sniffed: null,
      sourceId: activeSource.id
    };
  }

  const syncToolbarDom = () => {
    const urlEl = root.querySelector('#web-cur-url');
    const titleEl = root.querySelector('#web-cur-title');
    const backBtn = root.querySelector('#web-btn-back');
    const fwdBtn = root.querySelector('#web-btn-fwd');
    const shieldEl = root.querySelector('#web-shield-badge');
    const handoffBtn = root.querySelector('#web-btn-handoff');
    const favBtn = root.querySelector('#web-btn-fav');
    const proxyBtn = root.querySelector('#web-btn-proxy');
    const safeUrl = isBlankUrl(webViewState.url) ? (activeSource.data?.url || '') : webViewState.url;
    if (urlEl) urlEl.textContent = safeUrl;
    if (titleEl) titleEl.textContent = webViewState.title || activeSource.name || '';
    if (backBtn) backBtn.disabled = !webViewState.canGoBack;
    if (fwdBtn) fwdBtn.disabled = !webViewState.canGoForward;
    if (shieldEl) {
      shieldEl.style.display = webViewState.blockedAds > 0 ? 'inline-flex' : 'none';
      shieldEl.textContent = `🛡 已拦截 ${webViewState.blockedAds} 弹窗`;
    }
    if (handoffBtn) {
      handoffBtn.style.display = webViewState.sniffed?.url ? 'inline-flex' : 'none';
    }
    if (favBtn) {
      const favItem = { id: safeUrl, sourceId: activeSource.id };
      const fav = isFavorite(favItem);
      favBtn.classList.toggle('is-active', fav);
      favBtn.innerHTML = `${fav ? svgIcon('heartFill', 13) : svgIcon('heart', 13)}<span>${fav ? '已收藏' : '收藏本页'}</span>`;
    }
    if (proxyBtn) {
      const curMode = state.settings.sidecarProxy?.sourceRules?.[activeSource.id]?.mode || 'inherit';
      const isDirect = curMode === 'direct';
      proxyBtn.classList.toggle('is-active', isDirect);
      proxyBtn.textContent = isDirect ? '直连模式' : '走代理/分流';
      proxyBtn.title = isDirect ? '当前强制直连（点击切换回代理/分流）' : '当前跟随代理设置（国内站若打不开可点此切直连）';
    }
  };

  currentWebSyncToolbar = syncToolbarDom;

  if (!webViewEventsBound) {
    webViewEventsBound = true;
    onHostEvent('webView.state', (st) => {
      if (!st || isBlankUrl(st.url)) return;
      const prevBase = String(webViewState.url || '').split('#')[0];
      const nextBase = String(st.url || '').split('#')[0];
      if (prevBase && nextBase && prevBase !== nextBase) {
        webViewState.sniffed = null;
      }
      webViewState.url = st.url;
      webViewState.title = st.title || webViewState.title;
      webViewState.canGoBack = Boolean(st.canGoBack);
      webViewState.canGoForward = Boolean(st.canGoForward);
      webViewState.loading = Boolean(st.loading);
      webViewState.blockedAds = Number(st.blockedAds || 0);
      currentWebSyncToolbar?.();
      refreshLiquidGlass();
    });
    onHostEvent('webView.sniffed', (sn) => {
      if (!sn?.url) return;
      webViewState.sniffed = sn;
      currentWebSyncToolbar?.();
      refreshLiquidGlass();
    });
  }

  root.innerHTML = `
    <div class="web-browser-shell">
      <div class="web-browser-bar" data-lg="web-bar" data-lg-radius="16" data-lg-bezel="14" data-lg-scale="24" data-lg-blur="2">
        <div class="web-bar-nav">
          <button type="button" class="circle-icon-btn" id="web-btn-back" title="网页后退" style="width:30px;height:30px;">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <button type="button" class="circle-icon-btn" id="web-btn-fwd" title="网页前进" style="width:30px;height:30px;">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
          <button type="button" class="circle-icon-btn" id="web-btn-reload" title="刷新网页" style="width:30px;height:30px;">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
        <div class="web-url-pill" title="当前网页">
          <span class="web-url-title" id="web-cur-title">${escapeHtml(webViewState.title || activeSource.name)}</span>
          <span class="web-url-sep">·</span>
          <span class="web-url-href" id="web-cur-url">${escapeHtml(isBlankUrl(webViewState.url) ? (activeSource.data?.url || '') : webViewState.url)}</span>
        </div>
        <div class="web-bar-actions">
          <span class="web-shield-badge" id="web-shield-badge" style="display:none;"></span>
          <button type="button" class="btn-tonal-pill" id="web-btn-proxy" style="height:30px;padding:0 11px;font-size:12px;"></button>
          <button type="button" class="btn-tonal-pill" id="web-btn-fav" style="height:30px;padding:0 11px;font-size:12px;gap:5px;"></button>
          <button type="button" class="web-handoff-btn" id="web-btn-handoff" style="display:none;" title="已捕获播放直链，点击切换原生 MPV（支持弹幕与超分）">⚡ 切换原生 MPV</button>
        </div>
      </div>
      <div class="web-canvas-slot" id="web-canvas-slot">
        <div style="color:var(--text-muted);font-size:13px;">正在加载内嵌影院浏览器...</div>
      </div>
    </div>
  `;

  syncToolbarDom();
  refreshLiquidGlass();

  const slot = root.querySelector('#web-canvas-slot');
  const attachOrResize = () => {
    webAttachRaf = 0;
    if (!slot || !slot.isConnected) return;
    if (state.tab !== 'discover' || state.route) return;
    if (document.getElementById('cinema-source-drawer')?.classList.contains('is-open')) return;
    if (document.querySelector('.modal-overlay, .app-dialog-backdrop')) return;
    const rect = getPhysicalRect(slot);
    if (!rect) return;
    const proxyUrl = resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, activeSource.id);
    const targetUrl = isBlankUrl(webViewState.url) ? (activeSource.data?.url || '') : webViewState.url;
    callHost('webView.attach', { url: targetUrl, rect, proxyUrl }).catch(() => {});
  };

  window.__mhtWebSlotResize = () => {
    if (!slot || !slot.isConnected || state.tab !== 'discover' || state.route) return;
    const rect = getPhysicalRect(root.querySelector('#web-canvas-slot'));
    if (!rect) return;
    const proxyUrl = resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, activeSource.id);
    callHost('webView.attach', { url: '', rect, proxyUrl }).catch(() => {});
  };

  if (webAttachRaf) cancelAnimationFrame(webAttachRaf);
  webAttachRaf = requestAnimationFrame(attachOrResize);
  if (webSlotResizeObserver) webSlotResizeObserver.disconnect();
  if (slot && typeof ResizeObserver !== 'undefined') {
    webSlotResizeObserver = new ResizeObserver(() => {
      if (!slot.isConnected || state.tab !== 'discover' || state.route) return;
      if (document.getElementById('cinema-source-drawer')?.classList.contains('is-open')) return;
      if (document.querySelector('.modal-overlay, .app-dialog-backdrop')) return;
      const rect = getPhysicalRect(slot);
      if (rect) callHost('webView.resize', { rect }).catch(() => {});
    });
    webSlotResizeObserver.observe(slot);
  }

  root.querySelector('#web-btn-back')?.addEventListener('click', () => callHost('webView.goBack').catch(() => {}));
  root.querySelector('#web-btn-fwd')?.addEventListener('click', () => callHost('webView.goForward').catch(() => {}));
  root.querySelector('#web-btn-reload')?.addEventListener('click', () => {
    if (isBlankUrl(webViewState.url)) {
      const slotEl = root.querySelector('#web-canvas-slot');
      const rect = getPhysicalRect(slotEl);
      const targetUrl = activeSource.data?.url || '';
      if (rect && targetUrl) {
        const proxyUrl = resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, activeSource.id);
        callHost('webView.attach', { url: targetUrl, rect, proxyUrl }).catch(() => {});
      }
      return;
    }
    callHost('webView.reload').catch(() => {});
  });
  root.querySelector('#web-btn-proxy')?.addEventListener('click', async () => {
    const sp = state.settings.sidecarProxy || { enabled: false, sourceRules: {} };
    const rules = { ...(sp.sourceRules || {}) };
    const curMode = rules[activeSource.id]?.mode || 'inherit';
    const nextDirect = curMode !== 'direct';
    if (nextDirect) rules[activeSource.id] = { mode: 'direct' };
    else delete rules[activeSource.id];
    await saveSettings({ sidecarProxy: { ...sp, sourceRules: rules } }, true);
    webViewState.sniffed = null;
    syncToolbarDom();
    showToast(nextDirect ? '已切换为强制直连并重载网页' : '已恢复跟随代理设置并重载网页');
    const slotEl = root.querySelector('#web-canvas-slot');
    const rect = getPhysicalRect(slotEl);
    if (rect) {
      const proxyUrl = resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, activeSource.id);
      const targetUrl = isBlankUrl(webViewState.url) ? (activeSource.data?.url || '') : webViewState.url;
      callHost('webView.attach', { url: targetUrl, rect, proxyUrl }).catch(() => {});
    }
  });
  root.querySelector('#web-btn-fav')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const curUrl = isBlankUrl(webViewState.url) ? (activeSource.data?.url || '') : webViewState.url;
    const favItem = {
      id: curUrl,
      detailUrl: curUrl,
      sourceId: activeSource.id,
      mediaType: 'movie',
      title: webViewState.title || activeSource.name,
      poster: activeSource.icon || ''
    };
    const added = await toggleFavorite(favItem, true);
    if (added) triggerHeartBurst(btn);
    showToast(added ? '已收藏当前网页' : '已取消收藏');
    syncToolbarDom();
  refreshLiquidGlass();
  });
  root.querySelector('#web-btn-handoff')?.addEventListener('click', () => {
    const sn = webViewState.sniffed;
    if (!sn?.url) return;
    callHost('webView.hide', { stopMedia: true }).catch(() => {});
    const title = webViewState.title || activeSource.name || '网页视频';
    const preferredEngine = state.hostPaths?.mpvAvailable
      ? (state.settings.playerEngine === 'mpv' ? 'mpv' : 'mpv_hw')
      : 'web';
    pushRoute({
      name: 'player',
      params: {
        fromWebCinema: true,
        preferredEngine,
        item: { id: webViewState.url || sn.url, sourceId: activeSource.id, title, mediaType: 'movie', poster: activeSource.icon || '' },
        episodes: [{ title, url: sn.url, headers: sn.headers || {} }],
        episodeIndex: 0
      }
    });
  });
}

export async function renderDiscover(root, forceRefresh = false) {
  const activeSource = getAllHomeSources().find(s => s.id === state.settings.homeSourceId) || getAllHomeSources()[0];
  if (activeSource?.group === '网页') {
    discoverState.sourceId = activeSource.id;
    renderEmbeddedWebCinema(root, activeSource);
    return;
  }
  cleanupEmbeddedWebCinema(true);
  await Promise.all([loadDiskDiscoverCache(), loadArtworkCache()]);

  const rawCached = !forceRefresh ? discoverCache.get(activeSource.id) : null;
  const staleWebCache = activeSource?.group === '网页' && rawCached?.data && ((rawCached.data.categories?.length || 0) <= 1 || (rawCached.data.rails?.length || 0) === 0);
  const cached = staleWebCache ? null : rawCached;
  if (cached && cached.data && (Date.now() - cached.ts < EXPIRE_MS)) {
    applyCachedArtworkToHeroList(activeSource, cached.data);
    const sameSrc = discoverState.sourceId === activeSource.id;
    const heroLen = cached.data?.heroItems?.length || 0;
    discoverState.sourceId = activeSource.id;
    discoverState.data = cached.data;
    discoverState.heroIndex = sameSrc && heroLen > 0 ? Math.max(0, Math.min(discoverState.heroIndex, heroLen - 1)) : 0;
    discoverState.loading = false;
    discoverState.error = null;
    drawDiscover(root, activeSource);
    schedulePrewarm(activeSource.id);

    if (Date.now() - cached.ts > STALE_MS) {
      fetchDiscoverForSource(activeSource, {
        onExtraRail: (_er, fullData) => {
          discoverCache.set(activeSource.id, { ts: Date.now(), data: fullData });
          saveDiskDiscoverCache();
          if (state.tab === 'discover' && !state.route && discoverState.sourceId === activeSource.id) {
            discoverState.data = fullData;
            drawDiscover(root, activeSource);
          }
        }
      }).then(fresh => {
        if (fresh) {
          const prevSig = `${discoverState.data?.rails?.length || 0}:${discoverState.data?.rails?.[0]?.items?.[0]?.title || ''}`;
          const nextSig = `${fresh.rails?.length || 0}:${fresh.rails?.[0]?.items?.[0]?.title || ''}`;
          discoverCache.set(activeSource.id, { ts: Date.now(), data: fresh });
          saveDiskDiscoverCache();
          if (prevSig !== nextSig && state.tab === 'discover' && !state.route && discoverState.sourceId === activeSource.id) {
            discoverState.data = fresh;
            drawDiscover(root, activeSource);
          }
        }
      }).catch(() => {});
    }
    return;
  }

  if (discoverState.sourceId !== activeSource.id || forceRefresh) {
    discoverState.sourceId = activeSource.id;
    discoverState.data = null;
    discoverState.heroIndex = 0;
    discoverState.loading = true;
    discoverState.error = null;
    drawDiscover(root, activeSource);
    try {
      const fresh = await fetchDiscoverForSource(activeSource, {
        onExtraRail: (_er, fullData) => {
          discoverCache.set(activeSource.id, { ts: Date.now(), data: fullData });
          saveDiskDiscoverCache();
          if (state.tab === 'discover' && !state.route && discoverState.sourceId === activeSource.id) {
            discoverState.data = fullData;
            drawDiscover(root, activeSource);
          }
        }
      });
      discoverState.data = fresh;
      if (fresh) {
        applyCachedArtworkToHeroList(activeSource, fresh);
        discoverCache.set(activeSource.id, { ts: Date.now(), data: fresh });
        saveDiskDiscoverCache();
      }
    } catch (e) {
      discoverState.error = formatSourceError(e);
    } finally {
      discoverState.loading = false;
      if (state.tab === 'discover' && !state.route && discoverState.sourceId === activeSource.id) {
        drawDiscover(root, activeSource);
      }
      schedulePrewarm(activeSource.id);
    }
    return;
  }

  drawDiscover(root, activeSource);
}

async function fetchDiscoverForSource(src, opts = {}) {
  if (src.id === 'tmdb') return loadTmdbDiscover();
  if (src.id === 'zhuixin') return loadZhuixinDiscover();
  if (src.id === 'builtin_podcasts' || src.id === 'builtin_radio' || src.url) {
    return loadJsSourceDiscover({ id: src.id, name: src.name, url: src.url }, opts);
  }
  if (src.group === 'JS' || (src.data && (src.data.code || src.data.scriptId))) return loadJsSourceDiscover(src.data, opts);
  if (src.group === 'VOD') return loadVodDiscover(src.data);
  if (src.group === '网页') return loadWebSourceDiscover(src.data);
  if (src.group === '直播') {
    const channels = await loadLiveSource(src.data);
    const groups = [...new Set(channels.map(c => c.group))];
    return {
      heroType: 'none',
      heroItems: [],
      categories: groups.map(g => ({ id: g, label: g })),
      rails: groups.map(g => ({ id: g, title: g, items: channels.filter(c => c.group === g) }))
    };
  }
  return { heroType: 'none', heroItems: [], categories: [], rails: [] };
}

function crossfadeHeroBackdrop(wrap, nextSrc, isPosterFallback) {
  if (!wrap || !wrap.isConnected || !nextSrc) return;
  const oldImgs = [...wrap.querySelectorAll('.hero-backdrop-img')];
  const curActive = oldImgs[oldImgs.length - 1];
  if (curActive && curActive.dataset.origSrc === nextSrc) {
    curActive.classList.toggle('is-poster-fallback', Boolean(isPosterFallback));
    return;
  }

  const pre = new Image();
  pre.referrerPolicy = 'no-referrer';
  const commitCrossfade = () => {
    if (!wrap.isConnected) return;
    const newImg = document.createElement('img');
    newImg.className = `hero-backdrop-img ${isPosterFallback ? 'is-poster-fallback' : ''}`;
    newImg.src = nextSrc;
    newImg.dataset.origSrc = nextSrc;
    newImg.referrerPolicy = 'no-referrer';
    newImg.alt = '';
    newImg.draggable = false;
    newImg.style.opacity = '0';
    newImg.style.transition = 'opacity 420ms cubic-bezier(0.22, 1, 0.36, 1)';
    newImg.onload = () => {
      if (newImg.naturalWidth && newImg.naturalHeight && newImg.naturalWidth < newImg.naturalHeight * 1.15) {
        newImg.classList.add('is-poster-fallback');
        wrap.classList.add('is-fallback-mode');
        wrap.querySelector('.hero-content')?.classList.add('has-poster-inset');
        const p = wrap.querySelector('.hero-poster-feathered');
        if (p) p.style.display = '';
      }
      window.__mhtUpdateLgTone && window.__mhtUpdateLgTone();
    };
    newImg.onerror = () => { window.__mhtImgError && window.__mhtImgError(newImg); };

    if (curActive && curActive.nextSibling) wrap.insertBefore(newImg, curActive.nextSibling);
    else wrap.prepend(newImg);

    requestAnimationFrame(() => {
      newImg.style.opacity = '1';
      window.__mhtUpdateLgTone && window.__mhtUpdateLgTone();
      setTimeout(() => {
        oldImgs.forEach(img => { if (img !== newImg && img.isConnected) img.remove(); });
        window.__mhtUpdateLgTone && window.__mhtUpdateLgTone();
      }, 440);
    });
  };
  pre.onload = () => {
    if (typeof pre.decode === 'function') pre.decode().then(commitCrossfade, commitCrossfade);
    else commitCrossfade();
  };
  pre.onerror = commitCrossfade;
  pre.src = nextSrc;
}

function updateHeroInPlace(host, data, heroIndex, activeSource, bindHeroEvents) {
  if (!host) return;
  const wrap = host.querySelector('.hero-backdrop-wrap');
  const content = host.querySelector('.hero-content');
  if (!wrap || !content) {
    host.innerHTML = renderHeroInner(data, heroIndex, activeSource);
    bindHeroEvents();
    refreshLiquidGlass();
    return;
  }

  const heroItems = data?.heroItems || [];
  const rawHero = heroItems[heroIndex] || heroItems[0] || null;
  const hero = normalizeHeroItem(rawHero, activeSource);
  if (!hero) return;

  const bgImg = hero.backdrop || hero.poster || '';
  const posterImg = hero.poster || hero.backdrop || '';
  const isPosterFallback = !hero._hasTrueBackdrop && (!hero.backdrop || hero.backdrop === hero.poster || data?.heroType !== 'backdrop');

  wrap.classList.toggle('is-fallback-mode', isPosterFallback);
  content.classList.toggle('has-poster-inset', isPosterFallback);
  crossfadeHeroBackdrop(wrap, bgImg, isPosterFallback);

  const feathered = wrap.querySelector('.hero-poster-feathered');
  if (feathered) {
    if (posterImg && feathered.dataset.origSrc !== posterImg) {
      feathered.src = posterImg;
      feathered.dataset.origSrc = posterImg;
    }
    feathered.style.display = isPosterFallback && posterImg ? '' : 'none';
  }

  const subStr = String(hero.subtitle || '').trim();
  const yearStr = String(hero.year || '').trim();
  const genreStr = Array.isArray(hero.genres) ? hero.genres.join(' / ').trim() : '';
  const metaParts = [
    yearStr && !subStr.includes(yearStr) ? yearStr : '',
    genreStr && !subStr.includes(genreStr) ? genreStr : '',
    subStr
  ].map(x => String(x || '').trim()).filter(Boolean);
  const metaText = [...new Set(metaParts)].join(' · ');
  const rawOverview = String(hero.overview || '').trim();
  const overviewText = (rawOverview && rawOverview !== metaText && rawOverview !== subStr) ? rawOverview : '';

  const cinemaTheme = state.settings.cinemaTheme || 'appletv';
  let metaRow = content.querySelector('.hero-meta-row');
  if (hero.rating || metaText) {
    if (!metaRow) {
      metaRow = document.createElement('div');
      metaRow.className = 'hero-meta-row';
      content.prepend(metaRow);
    }
    metaRow.innerHTML = `
      ${cinemaTheme === 'netflix' ? `<span class="cinema-nf-kicker">今日热播</span>` : `<span class="cinema-apple-spec">精选推荐</span>`}
      ${hero.rating ? `<span class="rating-pill"><span style="display:inline-flex;align-items:center;gap:4px;">${svgIcon('star', 11)} ${escapeHtml(hero.rating)}</span></span>` : ''}
      ${metaText ? `<span>${escapeHtml(metaText)}</span>` : ''}
    `;
  } else if (metaRow) {
    metaRow.remove();
  }

  const titleStr = String(hero.title || '').trim();
  const titleLen = titleStr.length;
  const titleSizeClass = titleLen > 18 ? 'is-long' : (titleLen > 10 ? 'is-medium' : '');
  const curTitleEl = content.querySelector('.hero-title-text, .hero-logo-img');
  if (curTitleEl) {
    if (hero.logoUrl) {
      if (curTitleEl.tagName === 'IMG') {
        curTitleEl.src = hero.logoUrl;
        curTitleEl.alt = hero.title || '';
      } else {
        const img = document.createElement('img');
        img.className = 'hero-logo-img';
        img.src = hero.logoUrl;
        img.alt = hero.title || '';
        img.draggable = false;
        curTitleEl.replaceWith(img);
      }
    } else {
      if (curTitleEl.tagName === 'DIV') {
        curTitleEl.className = `hero-title-text ${titleSizeClass}`;
        curTitleEl.textContent = hero.title || '';
      } else {
        const div = document.createElement('div');
        div.className = `hero-title-text ${titleSizeClass}`;
        div.textContent = hero.title || '';
        curTitleEl.replaceWith(div);
      }
    }
  }

  let ovEl = content.querySelector('.hero-overview');
  if (overviewText) {
    if (!ovEl) {
      ovEl = document.createElement('div');
      ovEl.className = 'hero-overview';
      const actionsEl = content.querySelector('.cinema-hero-actions');
      if (actionsEl) content.insertBefore(ovEl, actionsEl);
      else content.appendChild(ovEl);
    }
    ovEl.textContent = overviewText;
  } else if (ovEl) {
    ovEl.remove();
  }

  const favBtn = content.querySelector('#hero-fav-btn');
  if (favBtn) {
    const fav = isFavorite(hero);
    favBtn.classList.toggle('is-fav', fav);
    favBtn.title = fav ? '取消收藏' : '收藏';
    favBtn.setAttribute('aria-label', favBtn.title);
    favBtn.innerHTML = fav ? svgIcon('heartFill', 17) : svgIcon('heart', 17);
  }

  host.querySelectorAll('#hero-dots .hero-dot').forEach((d, i) => {
    d.classList.toggle('is-active', i === heroIndex);
  });
}

function normalizeHeroItem(hero, activeSource) {
  if (!hero) return null;
  const sourceId = hero.sourceId || activeSource?.id || state.settings.homeSourceId || 'tmdb';
  const id = hero.id || hero.link || hero.title;
  return { ...hero, sourceId, id };
}

function renderHeroInner(data, heroIndex, activeSource) {
  const heroItems = data?.heroItems || [];
  const rawHero = heroItems[heroIndex] || heroItems[0] || null;
  const hero = normalizeHeroItem(rawHero, activeSource);
  if (!hero) return '';

  const bgImg = hero.backdrop || hero.poster || '';
  const posterImg = hero.poster || hero.backdrop || '';
  const isPosterFallback = !hero._hasTrueBackdrop && (!hero.backdrop || hero.backdrop === hero.poster || data?.heroType !== 'backdrop');

  const subStr = String(hero.subtitle || '').trim();
  const yearStr = String(hero.year || '').trim();
  const genreStr = Array.isArray(hero.genres) ? hero.genres.join(' / ').trim() : '';
  const metaParts = [
    yearStr && !subStr.includes(yearStr) ? yearStr : '',
    genreStr && !subStr.includes(genreStr) ? genreStr : '',
    subStr
  ].map(x => String(x || '').trim()).filter(Boolean);
  const metaText = [...new Set(metaParts)].join(' · ');
  const rawOverview = String(hero.overview || '').trim();
  const overviewText = (rawOverview && rawOverview !== metaText && rawOverview !== subStr) ? rawOverview : '';

  const titleStr = String(hero.title || '').trim();
  const titleLen = titleStr.length;
  const titleSizeClass = titleLen > 18 ? 'is-long' : (titleLen > 10 ? 'is-medium' : '');

  const cinemaTheme = state.settings.cinemaTheme || 'appletv';
  const isCinemaMode = cinemaTheme !== 'classic';
  const fav = isFavorite(hero);

  const skipEnterAnim = Boolean(window.__mhtRestoringBack);
  return `
    <section class="hero-immersive-stage ${isCinemaMode ? 'is-cinema-fullbleed' : ''}" id="hero-open-btn">
      ${bgImg && !isCinemaMode ? `<div class="hero-ambient-bleed" style="background-image:url('${escapeAttr(bgImg)}')"></div>` : ''}
      <div class="hero-backdrop-wrap ${isPosterFallback ? 'is-fallback-mode' : ''}">
        ${bgImg ? `<img class="hero-backdrop-img ${isPosterFallback ? 'is-poster-fallback' : ''}" src="${escapeAttr(bgImg)}" data-orig-src="${escapeAttr(bgImg)}" referrerpolicy="no-referrer" alt="" draggable="false" onload="if(this.naturalWidth&&this.naturalHeight&&this.naturalWidth<this.naturalHeight*1.15){this.classList.add('is-poster-fallback');const w=this.parentElement;w?.classList.add('is-fallback-mode');w?.querySelector('.hero-content')?.classList.add('has-poster-inset');const p=w?.querySelector('.hero-poster-feathered');if(p)p.style.display='';}window.__mhtUpdateLgTone&&window.__mhtUpdateLgTone();" onerror="window.__mhtImgError && window.__mhtImgError(this)" />` : ''}
        ${isCinemaMode ? `<div class="progressive-blur-edge"></div><div class="hero-feather-scrim"></div>` : `<div class="hero-backdrop-fade"></div>`}
        ${posterImg ? `<img class="hero-poster-feathered" style="${isPosterFallback ? '' : 'display:none;'}" src="${escapeAttr(posterImg)}" data-orig-src="${escapeAttr(posterImg)}" referrerpolicy="no-referrer" alt="" draggable="false" onerror="if(window.__mhtImgError&&this.dataset.proxied!=='1'){window.__mhtImgError(this);return;}this.style.display='none'" />` : ''}
        <div class="hero-content ${skipEnterAnim ? '' : 'is-hero-entering'} ${isPosterFallback ? 'has-poster-inset' : ''}">
          ${(hero.rating || metaText) ? `
            <div class="hero-meta-row">
              ${cinemaTheme === 'netflix' ? `<span class="cinema-nf-kicker">今日热播</span>` : `<span class="cinema-apple-spec">精选推荐</span>`}
              ${hero.rating ? `<span class="rating-pill"><span style="display:inline-flex;align-items:center;gap:4px;">${svgIcon('star', 11)} ${escapeHtml(hero.rating)}</span></span>` : ''}
              ${metaText ? `<span>${escapeHtml(metaText)}</span>` : ''}
            </div>
          ` : ''}
          ${hero.logoUrl
            ? `<img class="hero-logo-img" src="${escapeAttr(hero.logoUrl)}" alt="${escapeAttr(hero.title)}" draggable="false" />`
            : `<div class="hero-title-text ${titleSizeClass}">${escapeHtml(hero.title)}</div>`}
          ${overviewText ? `<div class="hero-overview">${escapeHtml(overviewText)}</div>` : ''}
          ${isCinemaMode ? `
            <div class="cinema-hero-actions">
              <button type="button" class="cinema-btn-play" id="hero-play-btn">
                ${svgIcon('playFill', 13)}
                <span>立即播放</span>
              </button>
              <button type="button" class="cinema-btn-glass" id="hero-detail-btn" data-lg="hero-detail" data-lg-radius="999" data-lg-bezel="14" data-lg-scale="24" data-lg-blur="2">
                ${svgIcon('info', 14)}
                <span>查看详情</span>
              </button>
              <button type="button" class="glass-icon-btn ${fav ? 'is-fav' : ''}" id="hero-fav-btn" data-lg="hero-fav" data-lg-radius="999" data-lg-bezel="12" data-lg-scale="22" data-lg-blur="2" title="${fav ? '取消收藏' : '收藏'}" aria-label="${fav ? '取消收藏' : '收藏'}">${fav ? svgIcon('heartFill', 17) : svgIcon('heart', 17)}</button>
            </div>
          ` : ''}
        </div>
        ${heroItems.length > 1 ? `
          <button type="button" class="hero-nav-arrow is-prev" id="hero-prev-btn" aria-label="上一张海报" title="上一张">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <button type="button" class="hero-nav-arrow is-next" id="hero-next-btn" aria-label="下一张海报" title="下一张">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
          <div class="hero-dots" id="hero-dots">
            ${heroItems.map((_, i) => `<span class="hero-dot ${i === heroIndex ? 'is-active' : ''}" data-dot="${i}"></span>`).join('')}
          </div>
        ` : ''}
      </div>
    </section>
  `;
}

async function probeCurrentHeroDetailFallback(activeSource, hero, onUpdated) {
  if (!hero || hero._detailProbed || hero._hasTrueBackdrop) return;
  if (hero.overview && hero.overview !== hero.subtitle && hero.rating) return;
  if (!activeSource?.data || !hero.link) return;
  hero._detailProbed = true;
  try {
    const res = await Promise.race([
      loadJsSourceDetail(activeSource.data, hero),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000))
    ]);
    if (!res) return;
    let changed = false;
    const overview = String(res.overview || '').trim();
    if (overview && overview !== '暂无简介' && (!hero.overview || hero.overview === hero.subtitle)) {
      hero.overview = overview;
      changed = true;
    }
    if (res.rating && !hero.rating) {
      hero.rating = String(res.rating);
      changed = true;
    }
    if (res.year && !hero.year) {
      hero.year = String(res.year);
      changed = true;
    }
    if (res.genres?.length && !hero.genres?.length) {
      hero.genres = res.genres;
      changed = true;
    }
    if (changed) {
      saveSourceFallbackArtwork(hero.title, hero.year || '', {
        overview: hero.overview || '',
        rating: hero.rating || '',
        year: hero.year || '',
        genres: hero.genres || []
      });
      saveDiskDiscoverCache();
      onUpdated?.();
    }
  } catch { }
}

function startHeroBackgroundEnrich(root, activeSource, data, suppressHero, refreshHeroUi) {
  const seq = ++heroEnrichSeq;
  if (suppressHero || !data?.heroItems?.length) return;
  if (activeSource.id === 'tmdb' || activeSource.id === 'builtin_radio' || activeSource.id === 'builtin_podcasts') return;

  const targets = data.heroItems.slice(0, 8);
  let idx = 0;
  const workers = Array.from({ length: Math.min(3, targets.length) }, async () => {
    while (idx < targets.length) {
      if (seq !== heroEnrichSeq || state.tab !== 'discover' || state.route || discoverState.sourceId !== activeSource.id) return;
      const item = targets[idx++];
      if (item._artEnriched) continue;
      try {
        const art = await enrichArtworkByTitle(item.title, item.year || '');
        if (seq !== heroEnrichSeq || state.tab !== 'discover' || state.route || discoverState.sourceId !== activeSource.id) return;
        const changed = applyArtworkToHero(item, art);
        if (changed) {
          saveDiskDiscoverCache();
          const curItem = data.heroItems[discoverState.heroIndex] || data.heroItems[0];
          if (curItem === item) refreshHeroUi();
        } else {
          const curItem = data.heroItems[discoverState.heroIndex] || data.heroItems[0];
          if (curItem === item && !art?.found) {
            probeCurrentHeroDetailFallback(activeSource, item, refreshHeroUi);
          }
        }
      } catch { }
    }
  });
  Promise.all(workers);
}

function drawDiscover(root, activeSource) {
  if (discoverState.heroTimer) {
    clearInterval(discoverState.heroTimer);
    discoverState.heroTimer = null;
  }

  const data = discoverState.data;
  const cinemaTheme = state.settings.cinemaTheme || 'appletv';
  const suppressHero = isLiveSource(activeSource, data) || cinemaTheme === 'plex';
  const heroItems = suppressHero ? [] : (data?.heroItems || []);

  const chipsHtml = (data?.categories || []).length > 0 ? `
    <div class="chips-scroller">
      ${data.categories.map(c => `<button class="chip-btn" data-cat-id="${escapeAttr(c.id)}" data-cat-label="${escapeAttr(c.label)}" data-filter-key="${escapeAttr(c.filterKey || '')}">${escapeHtml(c.label)}</button>`).join('')}
    </div>
  ` : '';

  const navLayout = state.settings.navLayout || ((cinemaTheme === 'appletv' || cinemaTheme === 'netflix') ? 'topbar' : 'sidebar');
  const useTopCinemaNav = navLayout === 'topbar';

  const allCards = [];
  const railsHtml = (data?.rails || []).map((rail, rIdx) => {
    const isFirstStandardRail = !suppressHero && rIdx === 0 && (rail.items || []).length >= 3;
    const hasWideArt = isFirstStandardRail && rail.items.slice(0, 4).some(it => it.backdrop && it.backdrop !== it.poster);

    let trackHtml = '';
    if (cinemaTheme === 'netflix' && isFirstStandardRail) {
      trackHtml = rail.items.slice(0, 10).map((item, rank) => {
        const idx = allCards.length;
        allCards.push(item);
        return `<div class="nf-top10-slot"><span class="nf-top10-digit">${rank + 1}</span>${renderPosterCard(item, idx)}</div>`;
      }).join('');
    } else if (cinemaTheme === 'appletv' && isFirstStandardRail && hasWideArt) {
      trackHtml = rail.items.map(item => {
        const idx = allCards.length;
        allCards.push(item);
        const wideImg = item.backdrop || item.poster || '';
        const sub = [item.year, item.rating ? `★ ${item.rating}` : '', item.subtitle].filter(Boolean).join(' · ');
        return `
          <button class="apple-wide-card" data-card-idx="${idx}" title="${escapeAttr(item.title || '')}">
            <div class="apple-wide-thumb">
              ${wideImg ? `<img src="${escapeAttr(wideImg)}" data-orig-src="${escapeAttr(wideImg)}" referrerpolicy="no-referrer" loading="lazy" alt="" onerror="window.__mhtImgError?.(this)" />` : ''}
              <div class="img-fallback-box" style="${wideImg ? 'display:none;' : ''}"><span>${escapeHtml((item.title || '?').slice(0, 1))}</span></div>
            </div>
            <div class="apple-wide-title">${escapeHtml(item.title || '')}</div>
            ${sub ? `<div class="apple-wide-sub">${escapeHtml(sub)}</div>` : ''}
          </button>
        `;
      }).join('');
    } else {
      trackHtml = rail.items.map(item => {
        const idx = allCards.length;
        allCards.push(item);
        return renderPosterCard(suppressHero ? { ...item, isLive: true } : item, idx);
      }).join('');
    }

    return `
      <section class="rail-section ${cinemaTheme === 'netflix' && isFirstStandardRail ? 'is-nf-top10-rail' : ''}">
        <div class="rail-header">
          <h2 class="rail-title">${cinemaTheme === 'netflix' && isFirstStandardRail ? `今日 TOP 10 · ${escapeHtml(rail.title)}` : escapeHtml(rail.title)}</h2>
          <button class="rail-more-btn" data-rail-more="${rIdx}">更多 ›</button>
        </div>
        <div class="rail-track-wrap">
          <button type="button" class="rail-nav-btn is-prev is-hidden" aria-label="向左滚动">‹</button>
          <div class="rail-track">
            ${trackHtml}
          </div>
          <button type="button" class="rail-nav-btn is-next is-hidden" aria-label="向右滚动">›</button>
        </div>
      </section>
    `;
  }).join('');

  const jsMeta = activeSource?.data ? jsMetaCache.get(activeSource.id) : null;
  if (activeSource?.group === 'JS' && activeSource?.data && !jsMeta && !jsMetaCache.has(`__pending:${activeSource.id}`)) {
    jsMetaCache.set(`__pending:${activeSource.id}`, true);
    getJsSourceMeta(activeSource.data).then(meta => {
      jsMetaCache.set(activeSource.id, meta || { supportsLogin: false });
      if (state.tab === 'discover' && !state.route && discoverState.sourceId === activeSource.id) {
        drawDiscover(root, activeSource);
      }
    }).catch(() => {
      jsMetaCache.set(activeSource.id, { supportsLogin: false });
    });
  }
  const supportsLogin = Boolean(jsMeta?.supportsLogin);
  const missingAuthField = !supportsLogin && Array.isArray(jsMeta?.settings?.fields) && jsMeta.settings.fields.some(f => {
    const k = String(f?.key || '').toLowerCase();
    const isAuthKey = /(user|account|pass|pwd|cookie|token|auth|session)/.test(k);
    const curVal = activeSource?.data?.settings?.[f.key];
    return isAuthKey && !String(curVal || '').trim();
  });
  const loginBannerHtml = supportsLogin ? `
    <div style="margin:0 24px 12px;padding:10px 14px;border-radius:12px;background:rgba(180,197,255,0.1);display:flex;align-items:center;justify-content:space-between;gap:12px;">
      <span style="font-size:12.5px;color:var(--text-primary);">${activeSource?.data?.loginAccount ? `已登录账号：${escapeHtml(activeSource.data.loginAccount)}` : '该内容源支持账号登录以解锁完整资源'}</span>
      <button class="chip-btn is-active" id="btn-src-login" style="height:28px;font-size:12px;">${activeSource?.data?.loginAccount ? '重新登录' : '前往登录'}</button>
    </div>
  ` : (missingAuthField ? `
    <div style="margin:0 24px 12px;padding:10px 14px;border-radius:12px;background:rgba(180,197,255,0.1);display:flex;align-items:center;justify-content:space-between;gap:12px;">
      <span style="font-size:12.5px;color:var(--text-primary);">该内容源需要填写账号、Cookie 或密钥配置才能访问完整资源</span>
      <button class="chip-btn is-active" id="btn-src-config" style="height:28px;font-size:12px;">去配置</button>
    </div>
  ` : '');

  const hasHero = heroItems.length > 0;
  document.getElementById('app')?.classList.toggle('is-win-over-hero', hasHero);
  root.innerHTML = `
    ${useTopCinemaNav ? '' : `
      <div class="discover-topbar ${hasHero ? 'is-over-hero' : ''}" id="discover-topbar">
        <button class="source-pill" id="btn-source-switcher">
          <span class="source-badge-icon">${renderSourceIconHtml(activeSource, 20)}</span>
          <span>${escapeHtml(activeSource.name)}</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
        <div class="discover-topbar-actions">
          <form class="topbar-search-pill" id="discover-search-form">
            <button type="submit" style="background:none;border:none;color:inherit;display:inline-flex;align-items:center;padding:0;cursor:pointer;" title="搜索" aria-label="搜索">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </button>
            <input id="discover-search-input" class="topbar-search-input" type="text" autocomplete="off" placeholder="在「${escapeAttr(activeSource.name)}」中搜索..." />
          </form>
          <button class="topbar-icon-btn" id="btn-refresh-discover" title="刷新当前源" aria-label="刷新当前源">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
          <span class="topbar-win-divider" aria-hidden="true"></span>
        </div>
      </div>
    `}

    <div id="hero-host" class="${(useTopCinemaNav && !hasHero) ? 'no-hero-top-pad' : ''}">${suppressHero ? '' : renderHeroInner(data, discoverState.heroIndex, activeSource)}</div>
    ${loginBannerHtml}
    ${chipsHtml}
    ${(() => {
      if (isLiveSource) return '';
      const cwList = (state.history || [])
        .filter(h => !h.isLive && Number(h.positionSec || 0) > 5)
        .slice(0, 10);
      if (cwList.length === 0) return '';
      return `
        <section class="section-block cw-section">
          <div class="section-head">
            <h2 class="section-title">继续观看</h2>
            <button class="section-more" id="btn-cw-more">全部历史 ›</button>
          </div>
          <div class="rail-track-wrap">
            <button type="button" class="rail-nav-btn is-prev is-hidden" aria-label="向左滚动">‹</button>
            <div class="cw-rail">
              ${cwList.map((h, idx) => {
                const dur = Number(h.durationSec || 0);
                const pos = Number(h.positionSec || 0);
                const pct = dur > 0 ? Math.min(99, Math.max(2, Math.round((pos / dur) * 100))) : 12;
                const img = h.backdrop || h.poster || '';
                const sub = [h.episodeTitle || '', dur > 0 ? `已看 ${pct}%` : ''].filter(Boolean).join(' · ') || '继续播放';
                return `
                  <button class="cw-card" data-cw-idx="${idx}" title="${escapeHtml(h.title || '')}">
                    <div class="cw-thumb">
                      ${img ? `<img src="${escapeAttr(img)}" data-orig-src="${escapeAttr(img)}" referrerpolicy="no-referrer" loading="lazy" alt="" onerror="window.__mhtImgError?.(this)" />` : ''}
                      <div class="img-fallback-box" style="${img ? 'display:none;' : ''}"><span>${escapeHtml((h.title || '?').slice(0, 1))}</span></div>
                      <div class="cw-play-badge">▶</div>
                      <div class="cw-progress"><span style="width:${pct}%"></span></div>
                    </div>
                    <div class="cw-title">${escapeHtml(h.title || '未知影片')}</div>
                    <div class="cw-sub">${escapeHtml(sub)}</div>
                  </button>
                `;
              }).join('')}
            </div>
            <button type="button" class="rail-nav-btn is-next is-hidden" aria-label="向右滚动">›</button>
          </div>
        </section>
      `;
    })()}
    ${discoverState.loading ? `<div class="empty-state"><div class="empty-title">正在加载 ${escapeHtml(activeSource.name)}...</div></div>` : ''}
    ${discoverState.error ? (() => {
      const needsVerify = activeSource?.group === '网页' || (activeSource?.group === 'JS' && /上一轮自动验证未完成|安全校验|登录|AUTH_REQUIRED|INTERACTION_REQUIRED|验证|超时/i.test(discoverState.error));
      return `<div class="empty-state">
        <div class="empty-title">加载失败</div>
        <div class="empty-sub">${escapeHtml(discoverState.error)}</div>
        <div style="display:flex;gap:10px;align-items:center;margin-top:10px;flex-wrap:wrap;justify-content:center;">
          ${needsVerify ? `<button class="btn-primary-pill" id="btn-verify-discover" style="height:36px;padding:0 18px;">前往验证 / 登录</button>` : ''}
          <button class="btn-tonal-pill" id="btn-retry-discover" style="height:36px;padding:0 18px;">点击重试</button>
        </div>
      </div>`;
    })() : ''}
    ${railsHtml}
    <div style="height:88px;"></div>
  `;

  root.querySelector('#btn-cw-more')?.addEventListener('click', () => {
    state.tab = 'favorites';
    state.favSegment = 'history';
    notify();
  });
  root.querySelectorAll('[data-cw-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cwList = (state.history || []).filter(h => !h.isLive && Number(h.positionSec || 0) > 5).slice(0, 10);
      const h = cwList[Number(btn.dataset.cwIdx)];
      if (!h) return;
      const lines = Array.isArray(h.lines) ? h.lines : [];
      const lineIndex = Math.max(0, Math.min(Number(h.lineIndex || 0), Math.max(0, lines.length - 1)));
      const episodes = lines[lineIndex]?.episodes || [];
      if (episodes.length === 0) {
        pushRoute({ name: 'detail', params: { item: h } });
        return;
      }
      const epIndex = Math.max(0, Math.min(Number(h.episodeIndex || 0), episodes.length - 1));
      const targetEp = episodes[epIndex];
      const playItem = { ...h, sourceId: h.playSourceId || h.sourceId, isLive: Boolean(h.isLive || targetEp?.isLive) };
      const dur = Number(h.durationSec || 0);
      const pos = Number(h.positionSec || 0);
      const resumePositionSec = (!playItem.isLive && pos > 3 && !(dur > 60 && pos >= dur - 15)) ? pos : 0;
      pushRoute({
        name: 'player',
        params: { item: playItem, lines, lineIndex, episodes, episodeIndex: epIndex, resumePositionSec }
      });
    });
  });

  attachNavScrollAutoHide(root);

  const topbarEl = root.querySelector('#discover-topbar');
  if (root._discoverScrollHandler) {
    root.removeEventListener('scroll', root._discoverScrollHandler);
  }
  root._discoverScrollHandler = () => {
    if (!topbarEl) return;
    const scrolled = root.scrollTop > 24;
    topbarEl.classList.toggle('is-scrolled', scrolled);
    topbarEl.classList.toggle('is-over-hero', hasHero && !scrolled);
    document.getElementById('app')?.classList.toggle('is-win-over-hero', hasHero && !scrolled);
  };
  root.addEventListener('scroll', root._discoverScrollHandler, { passive: true });

  const HERO_AUTO_MS = 10000;
  let heroHovered = false;
  let suppressHeroClickUntil = 0;
  let lastWheelSwitchAt = 0;

  const startHeroTimer = () => {
    if (discoverState.heroTimer) {
      clearInterval(discoverState.heroTimer);
      discoverState.heroTimer = null;
    }
    if (heroItems.length > 1) {
      discoverState.heroTimer = setInterval(() => {
        if (state.tab !== 'discover' || state.route || heroHovered) return;
        goHero(discoverState.heroIndex + 1, false);
      }, HERO_AUTO_MS);
    }
  };

  const goHero = (nextIndex, resetTimer = true) => {
    if (!heroItems.length) return;
    discoverState.heroIndex = ((nextIndex % heroItems.length) + heroItems.length) % heroItems.length;
    const host = root.querySelector('#hero-host');
    if (host) {
      updateHeroInPlace(host, data, discoverState.heroIndex, activeSource, bindHeroEvents);
    }
    const cur = heroItems[discoverState.heroIndex];
    if (cur && !cur._hasTrueBackdrop && activeSource.id !== 'tmdb') {
      const cached = getCachedArtwork(cur.title, cur.year || '');
      if (cached && !cached.found) {
        probeCurrentHeroDetailFallback(activeSource, cur, () => {
          if (state.tab === 'discover' && !state.route && discoverState.sourceId === activeSource.id) {
            const h = root.querySelector('#hero-host');
            if (h) updateHeroInPlace(h, data, discoverState.heroIndex, activeSource, bindHeroEvents);
          }
        });
      }
    }
    if (resetTimer) startHeroTimer();
  };

  const heroHostEl = root.querySelector('#hero-host');
  if (heroHostEl) {
    heroHostEl.addEventListener('mouseenter', () => { heroHovered = true; });
    heroHostEl.addEventListener('mouseleave', () => { heroHovered = false; });
    heroHostEl.addEventListener('wheel', (e) => {
      if (heroItems.length <= 1) return;
      if (Math.abs(e.deltaX) > 28 && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.3) {
        e.preventDefault();
        const now = Date.now();
        if (now - lastWheelSwitchAt < 450) return;
        lastWheelSwitchAt = now;
        goHero(discoverState.heroIndex + (e.deltaX > 0 ? 1 : -1), true);
      }
    }, { passive: false });
  }

  const bindHeroEvents = () => {
    const rawHero = heroItems[discoverState.heroIndex] || heroItems[0] || null;
    const hero = normalizeHeroItem(rawHero, activeSource);
    if (hero) {
      root.querySelector('#hero-play-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openItem(hero);
      });
      root.querySelector('#hero-detail-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openItem(hero);
      });
      const favBtn = root.querySelector('#hero-fav-btn');
      favBtn?.addEventListener('pointerdown', (e) => e.stopPropagation());
      favBtn?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const added = await toggleFavorite(hero, true);
        favBtn.innerHTML = added ? svgIcon('heartFill', 17) : svgIcon('heart', 17);
        favBtn.classList.toggle('is-fav', added);
        favBtn.title = added ? '取消收藏' : '收藏';
        favBtn.setAttribute('aria-label', added ? '取消收藏' : '收藏');
        if (added) triggerHeartBurst(favBtn);
        showToast(added ? '已加入收藏' : '已取消收藏');
      });
      root.querySelector('#hero-open-btn')?.addEventListener('click', (e) => {
        if (Date.now() < suppressHeroClickUntil) return;
        if (e.target.closest('[data-dot]') || e.target.closest('.cinema-hero-actions') || e.target.closest('.hero-nav-arrow')) return;
        openItem(hero);
      });
    }
    root.querySelector('#hero-prev-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      goHero(discoverState.heroIndex - 1, true);
    });
    root.querySelector('#hero-next-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      goHero(discoverState.heroIndex + 1, true);
    });
    root.querySelectorAll('[data-dot]').forEach(dot => {
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        goHero(Number(dot.dataset.dot), true);
      });
    });

    const swipeEl = root.querySelector('.hero-immersive-stage, .hero-fanned-wrap');
    if (swipeEl && heroItems.length > 1) {
      let startX = 0;
      let startY = 0;
      let tracking = false;
      swipeEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        if (e.target.closest('button, [data-dot], .cinema-hero-actions, .hero-nav-arrow')) return;
        tracking = true;
        startX = e.clientX;
        startY = e.clientY;
        try { swipeEl.setPointerCapture?.(e.pointerId); } catch { }
      });
      const finishSwipe = (e) => {
        if (!tracking) return;
        tracking = false;
        try { if (swipeEl.hasPointerCapture?.(e.pointerId)) swipeEl.releasePointerCapture(e.pointerId); } catch { }
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.15) {
          suppressHeroClickUntil = Date.now() + 280;
          goHero(discoverState.heroIndex + (dx < 0 ? 1 : -1), true);
        }
      };
      swipeEl.addEventListener('pointerup', finishSwipe);
      swipeEl.addEventListener('pointercancel', () => { tracking = false; });
    }
  };
  bindHeroEvents();
  refreshLiquidGlass();
  startHeroTimer();
  startHeroBackgroundEnrich(root, activeSource, data, suppressHero, () => {
    if (state.tab !== 'discover' || state.route || discoverState.sourceId !== activeSource.id) return;
    const host = root.querySelector('#hero-host');
    if (host && !suppressHero) {
      updateHeroInPlace(host, data, discoverState.heroIndex, activeSource, bindHeroEvents);
    }
  });

  root.querySelector('#btn-source-switcher')?.addEventListener('click', openSourceSheet);
  root.querySelector('#btn-refresh-discover')?.addEventListener('click', () => {
    showToast('正在刷新...');
    invalidateDiscoverCache(activeSource.id);
    renderDiscover(root, true);
  });
  root.querySelector('#discover-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = root.querySelector('#discover-search-input')?.value.trim() || '';
    pushRoute({
      name: 'search',
      params: { initialQuery: q, sourceId: activeSource.id, sourceName: activeSource.name }
    });
  });
  root.querySelector('#btn-src-login')?.addEventListener('click', async () => {
    try {
      showToast('正在打开登录流程...');
      const res = await invokeJsLogin(activeSource.data);
      if (res?.account) activeSource.data.loginAccount = res.account;
      showToast(res?.account ? `已登录：${res.account}` : '登录流程已完成');
      invalidateDiscoverCache(activeSource.id);
      renderDiscover(root, true);
    } catch (e) {
      showToast(`登录失败：${e.message}`);
    }
  });
  root.querySelector('#btn-src-config')?.addEventListener('click', () => {
    setActiveSettingsSection('sources', 'js');
    clearRoutes();
    state.tab = 'settings';
    notify();
  });
  root.querySelector('#btn-verify-discover')?.addEventListener('click', async () => {
    const verifyUrl = activeSource?.group === '网页'
      ? activeSource.data?.url
      : await resolveSourceBaseUrlAsync(activeSource.data);
    if (!verifyUrl) {
      showToast('未解析到该内容源站点地址');
      return;
    }
    try {
      const res = await callHost('browser.loginWeb', {
        url: verifyUrl,
        title: activeSource?.name || '安全校验 / 登录',
        proxyUrl: state.settings.httpProxy || undefined
      });
      if (res?.ok) {
        try {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith(`mht_ss_${activeSource.id}_sess_`)) localStorage.removeItem(k);
          }
        } catch { }
        showToast(`已完成校验并同步 ${res.cookieCount || 0} 条 Cookie`);
        invalidateDiscoverCache(activeSource.id);
        renderDiscover(root, true);
      }
    } catch (err) {
      showToast(`验证失败：${err.message || err}`);
    }
  });
  root.querySelector('#btn-retry-discover')?.addEventListener('click', () => {
    invalidateDiscoverCache(activeSource.id);
    renderDiscover(root, true);
  });

  root.querySelectorAll('.chips-scroller').forEach(el => {
    if (el._smoothWheelBound) return;
    el._smoothWheelBound = true;
    let target = el.scrollLeft;
    let rafId = 0;
    const step = () => {
      const diff = target - el.scrollLeft;
      if (Math.abs(diff) < 0.6) {
        el.scrollLeft = target;
        rafId = 0;
        return;
      }
      el.scrollLeft += diff * 0.16;
      rafId = requestAnimationFrame(step);
    };
    el.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
        e.preventDefault();
        const maxScroll = el.scrollWidth - el.clientWidth;
        if (!rafId) target = el.scrollLeft;
        target = Math.max(0, Math.min(maxScroll, target + e.deltaY * 0.72));
        if (!rafId) rafId = requestAnimationFrame(step);
      }
    }, { passive: false });
  });

  bindHorizontalRailControls(root);

  root.querySelectorAll('.poster-card, .apple-wide-card').forEach(cardEl => {
    cardEl.addEventListener('click', () => {
      const item = allCards[Number(cardEl.dataset.cardIdx)];
      if (item) openItem(item, activeSource, allCards);
    });
  });

  if (cinemaTheme === 'netflix') {
    let nfPortal = null;
    let nfShowTimer = null;
    let nfHideTimer = null;
    const closeNfPortal = () => {
      clearTimeout(nfShowTimer);
      if (!nfPortal) return;
      const el = nfPortal;
      nfPortal = null;
      el.classList.remove('is-open');
      setTimeout(() => el.remove(), 180);
    };
    root.addEventListener('scroll', closeNfPortal, { passive: true });
    root.querySelectorAll('.poster-card').forEach(cardEl => {
      const item = allCards[Number(cardEl.dataset.cardIdx)];
      if (!item) return;
      cardEl.addEventListener('mouseenter', () => {
        clearTimeout(nfHideTimer);
        clearTimeout(nfShowTimer);
        nfShowTimer = setTimeout(() => {
          closeNfPortal();
          const rect = cardEl.getBoundingClientRect();
          if (rect.width < 60) return;
          const portalW = Math.max(220, Math.round(rect.width * 1.15));
          const left = Math.max(16, Math.min(rect.left - (portalW - rect.width) / 2, window.innerWidth - portalW - 22));
          const top = Math.max(70, Math.min(rect.top - 10, window.innerHeight - 240));
          const el = document.createElement('div');
          el.className = 'nf-hover-portal';
          el.style.left = `${left}px`;
          el.style.top = `${top}px`;
          el.style.width = `${portalW}px`;
          const img = item.backdrop || item.poster || '';
          const meta = [item.year, item.rating ? `★ ${item.rating}` : '', item.subtitle].filter(Boolean).join(' · ') || '高清资源';
          el.innerHTML = `
            <div class="nf-hover-portal-thumb">
              ${img ? `<img src="${escapeAttr(img)}" referrerpolicy="no-referrer" alt="" />` : ''}
            </div>
            <div class="nf-hover-portal-body">
              <div class="nf-hover-portal-actions">
                <button type="button" class="nf-hover-portal-btn is-play" data-nfp-play title="播放">${svgIcon('playFill', 11)}</button>
                <button type="button" class="nf-hover-portal-btn" data-nfp-detail style="margin-left:auto;" title="详情">${svgIcon('info', 12)}</button>
              </div>
              <div class="nf-hover-portal-title">${escapeHtml(item.title || '')}</div>
              <div class="nf-hover-portal-meta">${escapeHtml(meta)}</div>
            </div>
          `;
          document.body.appendChild(el);
          nfPortal = el;
          requestAnimationFrame(() => el.classList.add('is-open'));
          el.addEventListener('mouseenter', () => clearTimeout(nfHideTimer));
          el.addEventListener('mouseleave', () => { nfHideTimer = setTimeout(closeNfPortal, 120); });
          el.querySelector('[data-nfp-play]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            closeNfPortal();
            openItem(item, activeSource, allCards);
          });
          el.querySelector('[data-nfp-detail]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            closeNfPortal();
            openItem(item, activeSource, allCards);
          });
        }, 200);
      });
      cardEl.addEventListener('mouseleave', () => {
        clearTimeout(nfShowTimer);
        nfHideTimer = setTimeout(closeNfPortal, 120);
      });
    });
  }

  const buildMoreFilters = () => {
    if (Array.isArray(data?.filters) && data.filters.length > 0) return data.filters;
    const cats = Array.isArray(data?.categories) ? data.categories : [];
    if (cats.length > 1) {
      return [{
        name: 'catId',
        title: '分类',
        value: cats[0].id,
        enumOptions: cats.map(c => ({ value: c.id, title: c.label }))
      }];
    }
    return [];
  };

  root.querySelectorAll('[data-cat-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      pushRoute({
        name: 'more',
        params: {
          source: activeSource,
          catId: btn.dataset.catId,
          title: btn.dataset.catLabel,
          filterKey: btn.dataset.filterKey || (Array.isArray(data?.filters) && data.filters.length > 0 ? '' : 'catId'),
          filters: buildMoreFilters()
        }
      });
    });
  });

  root.querySelectorAll('[data-rail-more]').forEach(btn => {
    btn.addEventListener('click', () => {
      const rail = data.rails[Number(btn.dataset.railMore)];
      if (!rail) return;
      pushRoute({
        name: 'more',
        params: {
          source: activeSource,
          catId: rail.id,
          title: rail.title,
          filterKey: rail.filterKey || (Array.isArray(data?.filters) && data.filters.length > 0 ? '' : 'catId'),
          filters: buildMoreFilters(),
          presetItems: rail.items
        }
      });
    });
  });
}

function bindHorizontalRailControls(container) {
  container.querySelectorAll('.rail-track-wrap').forEach(wrap => {
    const track = wrap.querySelector('.rail-track, .cw-rail');
    const prevBtn = wrap.querySelector('.rail-nav-btn.is-prev');
    const nextBtn = wrap.querySelector('.rail-nav-btn.is-next');
    if (!track || track._railCtrlBound) return;
    track._railCtrlBound = true;

    const updateNav = () => {
      const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
      const canScroll = maxScroll > 4;
      if (prevBtn) prevBtn.classList.toggle('is-hidden', !canScroll || track.scrollLeft <= 2);
      if (nextBtn) nextBtn.classList.toggle('is-hidden', !canScroll || track.scrollLeft >= maxScroll - 2);
    };

    const stopDragPropagation = (e) => e.stopPropagation();
    prevBtn?.addEventListener('pointerdown', stopDragPropagation);
    prevBtn?.addEventListener('mousedown', stopDragPropagation);
    nextBtn?.addEventListener('pointerdown', stopDragPropagation);
    nextBtn?.addEventListener('mousedown', stopDragPropagation);
    prevBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      track.scrollBy({ left: -Math.max(320, track.clientWidth * 0.82), behavior: 'smooth' });
      setTimeout(updateNav, 280);
    });
    nextBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      track.scrollBy({ left: Math.max(320, track.clientWidth * 0.82), behavior: 'smooth' });
      setTimeout(updateNav, 280);
    });

    track.addEventListener('scroll', updateNav, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateNav);
      ro.observe(track);
    }
    requestAnimationFrame(updateNav);

    // 鼠标按住左右拖拽滚动，超过 6px 拦截松手后的 click 避免误进详情页
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startLeft = 0;
    let suppressClickUntil = 0;

    track.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      if (track.scrollWidth <= track.clientWidth + 4) return;
      dragging = true;
      moved = false;
      startX = e.clientX;
      startLeft = track.scrollLeft;
    });
    track.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) > 6) {
        moved = true;
        track.classList.add('is-dragging');
        try { track.setPointerCapture?.(e.pointerId); } catch { }
      }
      if (moved) {
        track.scrollLeft = startLeft - dx;
      }
    });
    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      if (moved) {
        suppressClickUntil = Date.now() + 260;
        track.classList.remove('is-dragging');
        try { track.releasePointerCapture?.(e.pointerId); } catch { }
      }
    };
    track.addEventListener('pointerup', endDrag);
    track.addEventListener('pointercancel', endDrag);
    track.addEventListener('click', (e) => {
      if (Date.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);

    // 滚轮横向惯性滚动：Shift+滚轮 或 页面本身无垂直溢出时直接横滚
    let target = track.scrollLeft;
    let rafId = 0;
    const step = () => {
      const diff = target - track.scrollLeft;
      if (Math.abs(diff) < 0.6) {
        track.scrollLeft = target;
        rafId = 0;
        return;
      }
      track.scrollLeft += diff * 0.16;
      rafId = requestAnimationFrame(step);
    };
    track.addEventListener('wheel', (e) => {
      if (track.scrollWidth <= track.clientWidth + 4) return;
      const noOuterVertScroll = container.scrollHeight <= container.clientHeight + 8;
      if ((e.shiftKey || noOuterVertScroll) && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        const maxScroll = track.scrollWidth - track.clientWidth;
        if (!rafId) target = track.scrollLeft;
        target = Math.max(0, Math.min(maxScroll, target + e.deltaY * 0.85));
        if (!rafId) rafId = requestAnimationFrame(step);
      }
    }, { passive: false });
  });
}

async function openItem(item, activeSource, allCards = []) {
  if (item.mediaType === 'live' && item.url) {
    const chList = allCards.filter(x => x.url).map(x => ({ title: x.title, url: x.url, lines: x.lines }));
    const idx = Math.max(0, chList.findIndex(x => x.title === item.title));
    pushRoute({
      name: 'player',
      params: { item: { ...item, isLive: true }, episodes: chList.length ? chList : [{ title: item.title, url: item.url }], lines: item.lines, episodeIndex: idx }
    });
    return;
  }
  if ((item.isLive || activeSource?.group === '直播') && activeSource?.data && item.link) {
    if (activeSource?.id && allCards.length > 0) {
      const seen = new Set();
      state.liveChannelCache[activeSource.id] = allCards
        .filter(x => x && x.link && !seen.has(x.link) && seen.add(x.link))
        .map(x => ({
          id: x.id,
          title: x.title,
          poster: x.poster,
          subtitle: x.subtitle || '',
          sourceId: activeSource.id,
          link: x.link,
          isLive: true
        }));
    }
    pushRoute({
      name: 'player',
      params: {
        item: { ...item, isLive: true },
        lazyLiveDetail: true,
        sourceData: activeSource.data,
        lines: [],
        lineIndex: 0,
        episodes: [],
        episodeIndex: 0
      }
    });
    return;
  }
  pushRoute({ name: 'detail', params: { item } });
}

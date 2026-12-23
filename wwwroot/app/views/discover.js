import { state, pushRoute } from '../core/state.js';
import { loadTmdbDiscover } from '../core/tmdb.js';
import { loadZhuixinDiscover } from '../core/zhuixin.js';
import { loadLiveSource } from '../core/m3u.js';
import { getAllHomeSources, loadJsSourceDiscover, loadJsSourceDetail, loadVodDiscover, invokeJsLogin } from '../core/source-runtime.js';
import { formatSourceError } from '../core/diagnostics.js';
import { callHost, showToast } from '../core/bridge.js';
import { renderPosterCard, escapeHtml, escapeAttr } from '../components/poster-card.js';
import { attachNavScrollAutoHide } from '../components/bottom-nav.js';
import { openSourceSheet, renderSourceIconHtml } from './source-sheet.js';

const discoverCache = new Map(); // sourceId -> { ts, data }
const STALE_MS = 5 * 60 * 1000;
const EXPIRE_MS = 24 * 60 * 60 * 1000;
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
        const firstPoster = v.data?.rails?.[0]?.items?.[0]?.poster || '';
        if (firstPoster.includes('20190925_7kv0qw0c3af3x')) continue;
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

export async function renderDiscover(root, forceRefresh = false) {
  const activeSource = getAllHomeSources().find(s => s.id === state.settings.homeSourceId) || getAllHomeSources()[0];
  await loadDiskDiscoverCache();

  const cached = !forceRefresh ? discoverCache.get(activeSource.id) : null;
  if (cached && cached.data && (Date.now() - cached.ts < EXPIRE_MS)) {
    discoverState.sourceId = activeSource.id;
    discoverState.data = cached.data;
    discoverState.heroIndex = 0;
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
          discoverCache.set(activeSource.id, { ts: Date.now(), data: fresh });
          saveDiskDiscoverCache();
          if (state.tab === 'discover' && !state.route && discoverState.sourceId === activeSource.id) {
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

function renderHeroInner(data, heroIndex) {
  const heroItems = data?.heroItems || [];
  const hero = heroItems[heroIndex] || heroItems[0] || null;
  if (!hero) return '';

  if (data?.heroType === 'backdrop') {
    return `
      <section class="hero-backdrop-wrap" id="hero-open-btn">
        ${hero.backdrop ? `<img class="hero-backdrop-img" src="${escapeAttr(hero.backdrop)}" data-orig-src="${escapeAttr(hero.backdrop)}" referrerpolicy="no-referrer" alt="" onerror="window.__wbImgError && window.__wbImgError(this)" />` : ''}
        <div class="hero-backdrop-fade"></div>
        <div class="hero-content">
          ${hero.logoUrl
            ? `<img class="hero-logo-img" src="${escapeAttr(hero.logoUrl)}" alt="${escapeAttr(hero.title)}" />`
            : `<div class="hero-title-text">${escapeHtml(hero.title)}</div>`}
          <div class="hero-meta-row">
            ${hero.rating ? `<span class="rating-pill">★ ${escapeHtml(hero.rating)}</span>` : ''}
            <span>${escapeHtml([hero.year, hero.genres?.join(' / ')].filter(Boolean).join(' · '))}</span>
          </div>
          ${hero.overview ? `<div class="hero-overview">${escapeHtml(hero.overview)}</div>` : ''}
          <div class="hero-dots" id="hero-dots">
            ${heroItems.map((_, i) => `<span class="hero-dot ${i === heroIndex ? 'is-active' : ''}" data-dot="${i}"></span>`).join('')}
          </div>
        </div>
      </section>
    `;
  }

  if (data?.heroType === 'fanned') {
    const prev = heroItems[(heroIndex - 1 + heroItems.length) % heroItems.length];
    const next = heroItems[(heroIndex + 1) % heroItems.length];
    return `
      <section class="hero-fanned-wrap">
        <div class="hero-fanned-bg" style="background-image:url('${escapeAttr(hero.poster)}')"></div>
        <div class="hero-fanned-fade"></div>
        <div class="hero-fanned-stage" id="hero-open-btn">
          ${prev && heroItems.length > 1 ? `<div class="fanned-card is-prev"><img src="${escapeAttr(prev.poster)}" data-orig-src="${escapeAttr(prev.poster)}" referrerpolicy="no-referrer" alt="" onerror="window.__wbImgError && window.__wbImgError(this)" /></div>` : ''}
          <div class="fanned-card is-center">
            <img src="${escapeAttr(hero.poster)}" data-orig-src="${escapeAttr(hero.poster)}" referrerpolicy="no-referrer" alt="" onerror="window.__wbImgError && window.__wbImgError(this)" />
            ${hero.rating ? `<span class="poster-rating">★ ${escapeHtml(hero.rating)}</span>` : ''}
          </div>
          ${next && heroItems.length > 2 ? `<div class="fanned-card is-next"><img src="${escapeAttr(next.poster)}" data-orig-src="${escapeAttr(next.poster)}" referrerpolicy="no-referrer" alt="" onerror="window.__wbImgError && window.__wbImgError(this)" /></div>` : ''}
        </div>
        <div class="hero-content" style="margin-top:12px;">
          <div style="font-size:18px;font-weight:700;">${escapeHtml(hero.title)}</div>
          <div class="hero-dots" id="hero-dots">
            ${heroItems.map((_, i) => `<span class="hero-dot ${i === heroIndex ? 'is-active' : ''}" data-dot="${i}"></span>`).join('')}
          </div>
        </div>
      </section>
    `;
  }

  return '';
}

function drawDiscover(root, activeSource) {
  if (discoverState.heroTimer) {
    clearInterval(discoverState.heroTimer);
    discoverState.heroTimer = null;
  }

  const data = discoverState.data;
  const heroItems = data?.heroItems || [];

  const chipsHtml = (data?.categories || []).length > 0 ? `
    <div class="chips-scroller">
      ${data.categories.map(c => `<button class="chip-btn" data-cat-id="${escapeAttr(c.id)}" data-cat-label="${escapeAttr(c.label)}" data-filter-key="${escapeAttr(c.filterKey || '')}">${escapeHtml(c.label)}</button>`).join('')}
    </div>
  ` : '';

  const allCards = [];
  const railsHtml = (data?.rails || []).map((rail, rIdx) => `
    <section class="rail-section">
      <div class="rail-header">
        <h2 class="rail-title">${escapeHtml(rail.title)}</h2>
        <button class="rail-more-btn" data-rail-more="${rIdx}">更多 ›</button>
      </div>
      <div class="rail-track">
        ${rail.items.map(item => {
          const idx = allCards.length;
          allCards.push(item);
          return renderPosterCard(item, idx);
        }).join('')}
      </div>
    </section>
  `).join('');

  const hasLoginFn = !!(activeSource?.data?.code && /\blogin\s*\(/i.test(activeSource.data.code));
  const loginBannerHtml = hasLoginFn ? `
    <div style="margin:0 24px 12px;padding:10px 14px;border-radius:12px;background:rgba(180,197,255,0.1);display:flex;align-items:center;justify-content:space-between;gap:12px;">
      <span style="font-size:12.5px;color:var(--text-primary);">该内容源支持账号登录以解锁完整资源</span>
      <button class="chip-btn is-active" id="btn-src-login" style="height:28px;font-size:12px;">前往登录</button>
    </div>
  ` : '';

  root.innerHTML = `
    <div class="discover-topbar">
      <button class="source-pill" id="btn-source-switcher">
        <span class="source-badge-icon">${renderSourceIconHtml(activeSource, 22)}</span>
        <span>${escapeHtml(activeSource.name)}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
      </button>
      <div style="display:flex;align-items:center;gap:8px;">
        <button class="circle-icon-btn" id="btn-refresh-discover" title="刷新当前源" aria-label="刷新当前源">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        </button>
        <button class="circle-icon-btn" id="btn-open-search" title="搜索" aria-label="搜索">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        </button>
      </div>
    </div>

    <div id="hero-host">${renderHeroInner(data, discoverState.heroIndex)}</div>
    ${loginBannerHtml}
    ${chipsHtml}
    ${discoverState.loading ? `<div class="empty-state"><div class="empty-title">正在加载 ${escapeHtml(activeSource.name)}...</div></div>` : ''}
    ${discoverState.error ? `<div class="empty-state"><div class="empty-title">加载失败</div><div class="empty-sub">${escapeHtml(discoverState.error)}</div><button class="btn-tonal-pill" id="btn-retry-discover" style="margin-top:8px;">点击重试</button></div>` : ''}
    ${railsHtml}
    <div style="height:88px;"></div>
  `;

  attachNavScrollAutoHide(root);

  const bindHeroEvents = () => {
    const hero = heroItems[discoverState.heroIndex] || heroItems[0] || null;
    if (hero) {
      root.querySelector('#hero-open-btn')?.addEventListener('click', (e) => {
        if (e.target.closest('[data-dot]')) return;
        openItem(hero);
      });
    }
    root.querySelectorAll('[data-dot]').forEach(dot => {
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        discoverState.heroIndex = Number(dot.dataset.dot);
        const host = root.querySelector('#hero-host');
        if (host) {
          host.innerHTML = renderHeroInner(data, discoverState.heroIndex);
          bindHeroEvents();
        }
      });
    });
  };
  bindHeroEvents();

  if (heroItems.length > 1) {
    discoverState.heroTimer = setInterval(() => {
      if (state.tab !== 'discover' || state.route) return;
      discoverState.heroIndex = (discoverState.heroIndex + 1) % heroItems.length;
      const host = root.querySelector('#hero-host');
      if (host) {
        host.innerHTML = renderHeroInner(data, discoverState.heroIndex);
        bindHeroEvents();
      }
    }, 6500);
  }

  root.querySelector('#btn-source-switcher')?.addEventListener('click', openSourceSheet);
  root.querySelector('#btn-refresh-discover')?.addEventListener('click', () => {
    showToast('正在刷新...');
    invalidateDiscoverCache(activeSource.id);
    renderDiscover(root, true);
  });
  root.querySelector('#btn-open-search')?.addEventListener('click', () => pushRoute({ name: 'search' }));
  root.querySelector('#btn-src-login')?.addEventListener('click', async () => {
    try {
      showToast('正在打开登录流程...');
      const res = await invokeJsLogin(activeSource.data);
      showToast(res?.account ? `已登录：${res.account}` : '登录流程已完成');
      invalidateDiscoverCache();
      renderDiscover(root);
    } catch (e) {
      showToast(`登录失败：${e.message}`);
    }
  });
  root.querySelector('#btn-retry-discover')?.addEventListener('click', () => {
    invalidateDiscoverCache();
    renderDiscover(root);
  });

  root.querySelectorAll('.poster-card').forEach(cardEl => {
    cardEl.addEventListener('click', () => {
      const item = allCards[Number(cardEl.dataset.cardIdx)];
      if (item) openItem(item, activeSource, allCards);
    });
  });

  root.querySelectorAll('[data-cat-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      pushRoute({
        name: 'more',
        params: { source: activeSource, catId: btn.dataset.catId, title: btn.dataset.catLabel, filterKey: btn.dataset.filterKey || '', filters: data?.filters || [] }
      });
    });
  });

  root.querySelectorAll('[data-rail-more]').forEach(btn => {
    btn.addEventListener('click', () => {
      const rail = data.rails[Number(btn.dataset.railMore)];
      if (!rail) return;
      pushRoute({
        name: 'more',
        params: { source: activeSource, catId: rail.id, title: rail.title, filterKey: rail.filterKey || '', filters: data?.filters || [], presetItems: rail.items }
      });
    });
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
    try {
      showToast(`正在连接 ${item.title}...`);
      const d = await loadJsSourceDetail(activeSource.data, item);
      if (d?.lines?.length > 0 && d.lines[0].episodes?.length > 0) {
        pushRoute({
          name: 'player',
          params: { item: { ...item, ...d, isLive: true }, lines: d.lines, lineIndex: 0, episodes: d.lines[0].episodes, episodeIndex: 0 }
        });
        return;
      }
    } catch { }
  }
  pushRoute({ name: 'detail', params: { item } });
}

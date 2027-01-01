import { state, clearRoutes, pushRoute, popRoute } from '../core/state.js';
import { loadTmdbCategory } from '../core/tmdb.js';
import { loadZhuixinCategory } from '../core/zhuixin.js';
import { findSourceById, loadJsSourcePage, loadVodDiscover } from '../core/source-runtime.js';
import { loadWebSourceDiscover } from '../core/web-source.js';
import { renderPosterCard, escapeHtml, escapeAttr } from '../components/poster-card.js';

export async function renderMoreGrid(root, params) {
  const routeRef = state.route;
  const isAlive = () => state.route === routeRef;
  let fetchSeq = 0;

  let items = params.presetItems || [];
  let page = 1;
  let hasMore = false;
  let loading = items.length === 0;
  const expandedRows = new Set();

  const filters = Array.isArray(params.filters) ? params.filters.filter(f => Array.isArray(f.enumOptions) && f.enumOptions.length > 0) : [];
  const filterState = {};
  for (const f of filters) {
    filterState[f.name] = f.value ?? f.enumOptions[0]?.value ?? '';
  }
  if (params.filterKey && params.catId !== undefined) {
    filterState[params.filterKey] = params.catId;
  }

  const isFilterVisible = (f) => {
    if (Array.isArray(f.belongTo) && f.belongTo.length > 0) {
      const okBelong = f.belongTo.every(b => String(filterState[b.paramName] ?? '') === String(b.value ?? ''));
      if (!okBelong) return false;
    }
    const sw = f.nativeField?.showWhen;
    if (sw && sw.key) {
      const allowed = Array.isArray(sw.oneOf) ? sw.oneOf : [sw.oneOf];
      if (!allowed.map(String).includes(String(filterState[sw.key] ?? ''))) return false;
    }
    return true;
  };

  const getVisibleFilters = () => filters.filter(isFilterVisible);

  const getVisibleFilterParams = () => {
    const out = {};
    for (const f of getVisibleFilters()) {
      out[f.name] = filterState[f.name] ?? f.value ?? f.enumOptions[0]?.value ?? '';
    }
    return out;
  };

  const draw = () => {
    if (!isAlive()) return;
    const visibleFilters = getVisibleFilters();
    const filtersHtml = visibleFilters.length > 0 ? `
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:18px;">
        ${visibleFilters.map(f => {
          const isExp = expandedRows.has(f.name);
          const needsToggle = f.enumOptions.length > 10;
          const visibleOpts = (needsToggle && !isExp)
            ? (() => {
                const head = f.enumOptions.slice(0, 9);
                const cur = f.enumOptions.find(o => o.value === filterState[f.name]);
                if (cur && !head.some(o => o.value === cur.value)) head.push(cur);
                return head;
              })()
            : f.enumOptions;
          return `
          <div class="chips-scroller-more" style="display:flex;align-items:center;gap:8px;flex-wrap:${isExp ? 'wrap' : 'nowrap'};overflow-x:${isExp ? 'visible' : 'auto'};scrollbar-width:none;">
            <span style="font-size:12px;color:var(--text-secondary);min-width:42px;flex:0 0 auto;">${escapeHtml(f.title)}</span>
            ${visibleOpts.map(o => `
              <button class="chip-btn ${filterState[f.name] === o.value ? 'is-active' : ''}" data-mf-key="${escapeAttr(f.name)}" data-mf-val="${escapeAttr(o.value)}" style="height:30px;padding:0 12px;font-size:12.5px;flex:0 0 auto;">${escapeHtml(o.title)}</button>
            `).join('')}
            ${needsToggle ? `<button type="button" class="chip-btn" data-mf-expand="${escapeAttr(f.name)}" style="height:30px;padding:0 10px;font-size:12px;flex:0 0 auto;opacity:0.86;">${isExp ? '收起' : `展开全部 (${f.enumOptions.length})`}</button>` : ''}
          </div>`;
        }).join('')}
      </div>
    ` : '';

    root.innerHTML = `
      <div class="page-shell">
        <div class="page-header">
          <div class="page-title-row">
            <button class="circle-icon-btn" id="more-back-btn" aria-label="返回">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <h1 class="page-title" style="font-size:20px;">${escapeHtml(params.title || '更多')}</h1>
          </div>
        </div>
        ${filtersHtml}
        ${loading
          ? `<div class="empty-state"><div class="empty-title">正在加载...</div></div>`
          : (items.length > 0
            ? `<div class="media-grid">${items.map((x, i) => renderPosterCard(x, i)).join('')}</div>`
            : `<div class="empty-state"><div class="empty-title">暂无内容</div></div>`)}
        ${hasMore && !loading ? `<div style="text-align:center;margin-top:24px;"><button class="btn-tonal-pill" id="more-load-next">加载更多</button></div>` : ''}
      </div>
    `;

    root.querySelector('#more-back-btn')?.addEventListener('click', () => {
      if (!popRoute()) {
        state.tab = 'discover';
        clearRoutes();
      }
    });

    root.querySelectorAll('.chips-scroller-more').forEach(el => {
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

    root.querySelectorAll('[data-mf-expand]').forEach(btn => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.mfExpand;
        if (expandedRows.has(k)) expandedRows.delete(k);
        else expandedRows.add(k);
        draw();
      });
    });

    root.querySelectorAll('[data-mf-key]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const changedKey = btn.dataset.mfKey;
        const changedVal = btn.dataset.mfVal;
        filterState[changedKey] = changedVal;
        // 切换顶级分类/网页筛选链接时，若新出现的子筛选尚未选值则初始化为首项
        for (const f of getVisibleFilters()) {
          if (f.name === changedKey) continue;
          const opts = f.enumOptions || [];
          if (opts.length > 0 && !opts.some(o => o.value === filterState[f.name])) {
            filterState[f.name] = f.value ?? opts[0].value ?? '';
          }
        }
        page = 1;
        items = [];
        loading = true;
        draw();
        await fetchPage(false, changedKey, changedVal);
      });
    });

    root.querySelector('#more-load-next')?.addEventListener('click', async () => {
      page++;
      await fetchPage(true);
    });

    root.querySelectorAll('.poster-card').forEach(el => {
      el.addEventListener('click', () => {
        const item = items[Number(el.dataset.cardIdx)];
        if (!item) return;
        if (item.mediaType === 'live' && item.url) {
          pushRoute({ name: 'player', params: { item, episodes: [{ title: item.title, url: item.url }], episodeIndex: 0 } });
        } else {
          pushRoute({ name: 'detail', params: { item } });
        }
      });
    });
  };

  async function fetchPage(append = false, changedKey = '', changedVal = '') {
    const seq = ++fetchSeq;
    try {
      if (params.source?.id === 'tmdb') {
        const res = await loadTmdbCategory(params.catId, page);
        if (!isAlive() || seq !== fetchSeq) return;
        items = append ? [...items, ...res.items] : res.items;
        hasMore = page < res.totalPages;
      } else if (params.source?.id === 'zhuixin') {
        const nextItems = await loadZhuixinCategory(params.catId);
        if (!isAlive() || seq !== fetchSeq) return;
        items = nextItems;
        hasMore = false;
      } else if (params.source?.group === 'VOD') {
        const tid = filterState.typeId ?? filterState.catId ?? params.catId ?? 'all';
        const res = await loadVodDiscover(params.source.data || params.source, tid, page, { fastOnly: true });
        if (!isAlive() || seq !== fetchSeq) return;
        const nextItems = res.rails?.[0]?.items || [];
        items = append ? [...items, ...nextItems] : nextItems;
        hasMore = nextItems.length >= 18;
      } else if (params.source?.group === '网页') {
        const catUrl = (changedKey && /^https?:\/\//i.test(changedVal))
          ? changedVal
          : (filterState.catId ?? params.catId ?? 'all');
        const res = await loadWebSourceDiscover(params.source.data || params.source, catUrl);
        if (!isAlive() || seq !== fetchSeq) return;
        if (Array.isArray(res.filters) && res.filters.length > 0) {
          // 动态更新该分类页面上的多维筛选条件
          filters.splice(0, filters.length, ...res.filters);
          for (const f of filters) {
            if (!(f.name in filterState)) filterState[f.name] = f.value ?? f.enumOptions?.[0]?.value ?? '';
          }
        }
        items = res.rails?.flatMap(r => r.items) || [];
        hasMore = false;
      } else {
        const jsSrc = findSourceById(params.source?.id) || params.source?.data;
        if (jsSrc) {
          const res = await loadJsSourcePage(jsSrc, getVisibleFilterParams(), page);
          if (!isAlive() || seq !== fetchSeq) return;
          items = append ? [...items, ...res.items] : res.items;
          hasMore = !!res.hasMore;
        }
      }
    } catch { }
    if (!isAlive() || seq !== fetchSeq) return;
    loading = false;
    draw();
  }

  draw();
  if (items.length === 0) await fetchPage(false);
}

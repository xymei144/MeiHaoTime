import { pushRoute, popRoute } from '../core/state.js';
import { loadTmdbCategory } from '../core/tmdb.js';
import { loadZhuixinCategory } from '../core/zhuixin.js';
import { findSourceById, loadJsSourcePage } from '../core/source-runtime.js';
import { renderPosterCard, escapeHtml, escapeAttr } from '../components/poster-card.js';

export async function renderMoreGrid(root, params) {
  let items = params.presetItems || [];
  let page = 1;
  let hasMore = false;
  let loading = items.length === 0;

  const filters = Array.isArray(params.filters) ? params.filters.filter(f => Array.isArray(f.enumOptions) && f.enumOptions.length > 0) : [];
  const filterState = {};
  for (const f of filters) {
    filterState[f.name] = f.value ?? f.enumOptions[0]?.value ?? '';
  }
  if (params.filterKey && params.catId !== undefined) {
    filterState[params.filterKey] = params.catId;
  }

  const draw = () => {
    const filtersHtml = filters.length > 0 ? `
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:18px;">
        ${filters.map(f => `
          <div class="chips-scroller-more" style="display:flex;align-items:center;gap:8px;overflow-x:auto;scrollbar-width:none;">
            <span style="font-size:12px;color:var(--text-secondary);min-width:42px;">${escapeHtml(f.title)}</span>
            ${f.enumOptions.map(o => `
              <button class="chip-btn ${filterState[f.name] === o.value ? 'is-active' : ''}" data-mf-key="${escapeAttr(f.name)}" data-mf-val="${escapeAttr(o.value)}" style="height:30px;padding:0 12px;font-size:12.5px;">${escapeHtml(o.title)}</button>
            `).join('')}
          </div>
        `).join('')}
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

    root.querySelector('#more-back-btn')?.addEventListener('click', () => popRoute());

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

    root.querySelectorAll('[data-mf-key]').forEach(btn => {
      btn.addEventListener('click', async () => {
        filterState[btn.dataset.mfKey] = btn.dataset.mfVal;
        page = 1;
        items = [];
        loading = true;
        draw();
        await fetchPage(false);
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

  async function fetchPage(append = false) {
    try {
      if (params.source?.id === 'tmdb') {
        const res = await loadTmdbCategory(params.catId, page);
        items = append ? [...items, ...res.items] : res.items;
        hasMore = page < res.totalPages;
      } else if (params.source?.id === 'zhuixin') {
        items = await loadZhuixinCategory(params.catId);
        hasMore = false;
      } else {
        const jsSrc = findSourceById(params.source?.id) || params.source?.data;
        if (jsSrc) {
          const res = await loadJsSourcePage(jsSrc, filterState, page);
          items = append ? [...items, ...res.items] : res.items;
          hasMore = !!res.hasMore;
        }
      }
    } catch { }
    loading = false;
    draw();
  }

  draw();
  if (items.length === 0) await fetchPage(false);
}

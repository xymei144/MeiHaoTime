import { state, pushRoute, popRoute, pushSearchHistory, clearSearchHistory } from '../core/state.js';
import { searchTmdb } from '../core/tmdb.js';
import { searchJsSource, parseVodResponse } from '../core/source-runtime.js';
import { cleanMediaTitle, scoreMatchCandidate } from '../core/matcher.js';
import { renderPosterCard, escapeHtml } from '../components/poster-card.js';
import { callHost } from '../core/bridge.js';
import { loadLiveSource } from '../core/m3u.js';

let lastQuery = '';
let lastResults = [];
let scopeMode = 'all'; // all | vod
let dedupOn = true;

async function runPool(taskFns, concurrency = 10) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, taskFns.length) }, async () => {
    while (idx < taskFns.length) {
      const cur = idx++;
      await taskFns[cur]();
    }
  });
  await Promise.all(workers);
}

export function renderSearch(root, params = {}) {
  let searching = false;
  let aborted = false;
  let statusText = '';

  const getDisplayResults = () => {
    let list = [...lastResults];
    list.sort((a, b) => (b._score || 0) - (a._score || 0));
    if (!dedupOn) return list;
    const seen = new Map();
    for (const r of list) {
      const k = `${cleanMediaTitle(r.title).toLowerCase()}::${r.mediaType || ''}`;
      if (!seen.has(k)) seen.set(k, r);
    }
    return [...seen.values()];
  };

  const renderResultsArea = () => {
    const host = root.querySelector('#search-results-host');
    const statusEl = root.querySelector('#search-status-text');
    const actionWrap = root.querySelector('#search-action-wrap');
    if (statusEl) statusEl.textContent = statusText;
    if (actionWrap) {
      actionWrap.innerHTML = searching
        ? `<button type="button" id="search-stop-btn" class="btn-tonal-pill" style="height:46px;padding:0 20px;">暂停搜索</button>`
        : `<button type="submit" class="btn-primary-pill" style="flex:0 0 auto;padding:0 24px;height:46px;">搜索</button>`;
      actionWrap.querySelector('#search-stop-btn')?.addEventListener('click', () => {
        aborted = true;
        searching = false;
        statusText = '已暂停搜索';
        renderResultsArea();
      });
    }
    if (!host) return;

    const shown = getDisplayResults();
    const historyHtml = (!searching && lastResults.length === 0 && state.searchHistory.length > 0) ? `
      <div style="margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <span style="font-size:13px;color:var(--text-secondary);">搜索历史</span>
          <button id="clr-search-hist" style="background:none;border:none;color:var(--text-secondary);font-size:12px;cursor:pointer;">清空历史</button>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${state.searchHistory.map(h => `<button class="chip-btn" data-hist-q="${escapeHtml(h)}" style="height:32px;">${escapeHtml(h)}</button>`).join('')}
        </div>
      </div>
    ` : '';

    const cardsHtml = shown.length > 0
      ? `<div class="media-grid">${shown.map((item, i) => renderPosterCard(item, i)).join('')}</div>`
      : `
        <div class="empty-state">
          <div class="empty-icon-box">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          </div>
          <div class="empty-title">${searching ? '正在聚合搜索...' : (lastQuery ? '未找到匹配结果' : '查找影视和直播频道')}</div>
          <div class="empty-sub">${searching ? escapeHtml(statusText) : (lastQuery ? '可尝试更换关键词或切换搜索范围' : '输入关键词后，点击搜索')}</div>
        </div>
      `;

    host.innerHTML = `${historyHtml}${cardsHtml}`;

    host.querySelector('#clr-search-hist')?.addEventListener('click', async () => {
      await clearSearchHistory();
      renderResultsArea();
    });
    host.querySelectorAll('[data-hist-q]').forEach(b => b.addEventListener('click', () => {
      const inp = root.querySelector('#search-input');
      if (inp) inp.value = b.dataset.histQ;
      runSearch(b.dataset.histQ);
    }));
    host.querySelectorAll('.poster-card').forEach(el => {
      el.addEventListener('click', () => {
        const item = shown[Number(el.dataset.cardIdx)];
        if (!item) return;
        if (item.mediaType === 'live' && item.url) {
          pushRoute({ name: 'player', params: { item, episodes: [{ title: item.title, url: item.url }], lines: item.lines, episodeIndex: 0 } });
        } else {
          pushRoute({ name: 'detail', params: { item } });
        }
      });
    });
  };

  const drawShell = () => {
    root.innerHTML = `
      <div class="page-shell">
        <div class="page-header">
          <div class="page-title-row">
            <button class="circle-icon-btn" id="search-back-btn" aria-label="返回">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <h1 class="page-title" style="font-size:20px;">聚合搜索</h1>
          </div>
        </div>

        <form id="search-form" style="display:flex;gap:10px;margin-bottom:12px;">
          <div class="search-pill-box" style="flex:1;height:46px;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input id="search-input" type="text" placeholder="电影、剧集、频道名称" value="${escapeHtml(lastQuery)}" />
          </div>
          <div id="search-action-wrap"></div>
        </form>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:18px;flex-wrap:wrap;">
          <div style="display:flex;gap:8px;">
            <button class="chip-btn ${scopeMode === 'all' ? 'is-active' : ''}" data-scope="all" style="height:30px;font-size:12px;">全部来源</button>
            <button class="chip-btn ${scopeMode === 'vod' ? 'is-active' : ''}" data-scope="vod" style="height:30px;font-size:12px;">仅 VOD / JS</button>
            <button class="chip-btn ${dedupOn ? 'is-active' : ''}" id="toggle-dedup" style="height:30px;font-size:12px;">跨源去重聚合</button>
          </div>
          <span id="search-status-text" style="font-size:12px;color:var(--text-secondary);"></span>
        </div>

        <div id="search-results-host"></div>
      </div>
    `;

    root.querySelector('#search-back-btn')?.addEventListener('click', () => { aborted = true; popRoute(); });
    root.querySelector('#toggle-dedup')?.addEventListener('click', () => {
      dedupOn = !dedupOn;
      root.querySelector('#toggle-dedup')?.classList.toggle('is-active', dedupOn);
      renderResultsArea();
    });
    root.querySelectorAll('[data-scope]').forEach(b => b.addEventListener('click', () => {
      scopeMode = b.dataset.scope;
      root.querySelectorAll('[data-scope]').forEach(x => x.classList.toggle('is-active', x.dataset.scope === scopeMode));
      if (lastQuery) runSearch(lastQuery);
    }));
    root.querySelector('#search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = root.querySelector('#search-input')?.value.trim() || '';
      if (q) runSearch(q);
    });

    renderResultsArea();
    const input = root.querySelector('#search-input');
    if (input && !lastQuery) input.focus();
  };

  async function runSearch(q) {
    lastQuery = q;
    lastResults = [];
    searching = true;
    aborted = false;
    await pushSearchHistory(q);

    const taskFns = [];
    let pending = 0, withRes = 0, failed = 0;

    let refreshTimer = null;
    const refreshStatus = (immediate = false) => {
      statusText = pending > 0
        ? `${pending} 个来源搜索中 · ${withRes} 个有结果${failed ? ` · ${failed} 个超时/失败` : ''}`
        : `搜索完成 · ${withRes} 个来源有结果 · 共 ${lastResults.length} 条`;
      if (state.route?.name !== 'search') return;
      if (immediate) {
        if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
        renderResultsArea();
        return;
      }
      if (!refreshTimer) {
        refreshTimer = setTimeout(() => {
          refreshTimer = null;
          if (!aborted && state.route?.name === 'search') renderResultsArea();
        }, 120);
      }
    };

    const enqueue = (label, fn) => {
      pending++;
      taskFns.push(async () => {
        if (aborted) { pending--; return; }
        try {
          const items = await fn();
          pending--;
          if (aborted) return;
          if (items && items.length > 0) {
            withRes++;
            for (const it of items) {
              it._score = scoreMatchCandidate(q, '', it.title, it.subtitle);
              if (label && (!it.subtitle || !it.subtitle.includes(label))) {
                it.subtitle = [label, it.subtitle].filter(Boolean).join(' · ');
              }
            }
            lastResults.push(...items);
          }
        } catch {
          pending--;
          failed++;
        }
        if (!aborted) refreshStatus();
      });
    };

    if (scopeMode === 'all') {
      enqueue('TMDB', () => searchTmdb(q));
      for (const liveSrc of state.sources.live.filter(s => s.enabled !== false)) {
        enqueue(liveSrc.customName || liveSrc.name, async () => {
          const chs = await loadLiveSource(liveSrc);
          return chs.filter(c => c.title.toLowerCase().includes(q.toLowerCase()));
        });
      }
    }

    const sortedJs = state.sources.js
      .filter(s => s.enabled !== false)
      .sort((a, b) => {
        const ar = a.lastCheck?.ok === true ? 0 : (!a.lastCheck ? 1 : 2);
        const br = b.lastCheck?.ok === true ? 0 : (!b.lastCheck ? 1 : 2);
        if (ar !== br) return ar - br;
        return (a.lastCheck?.ms ?? 99999) - (b.lastCheck?.ms ?? 99999);
      });
    for (const jsSrc of sortedJs) {
      if (scopeMode === 'vod' && jsSrc.category === 'live') continue;
      enqueue(jsSrc.customName || jsSrc.name, () => Promise.race([
        searchJsSource(jsSrc, q, 1),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6500))
      ]));
    }

    for (const vodSrc of state.sources.vod.filter(s => s.enabled !== false)) {
      enqueue(vodSrc.customName || vodSrc.name, async () => {
        const url = `${vodSrc.url}${vodSrc.url.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(q)}`;
        const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 6, proxyUrl: state.settings.httpProxy || undefined });
        if (!res?.ok) throw new Error('HTTP ' + res?.status);
        const data = parseVodResponse(res.body);
        return (data.list || []).map(v => ({
          id: String(v.vod_id),
          sourceId: vodSrc.id,
          mediaType: 'movie',
          title: v.vod_name,
          subtitle: v.vod_remarks || '',
          poster: v.vod_pic,
          overview: v.vod_content || '',
          raw: v
        }));
      });
    }

    refreshStatus(true);
    await runPool(taskFns, 10);
    searching = false;
    if (!aborted) refreshStatus(true);
  }

  drawShell();
  if (params?.initialQuery && params.initialQuery !== lastQuery) {
    const inp = root.querySelector('#search-input');
    if (inp) inp.value = params.initialQuery;
    runSearch(params.initialQuery);
  }
}

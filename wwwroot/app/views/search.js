import { state, pushRoute, popRoute, pushSearchHistory, clearSearchHistory, removeSearchHistory } from '../core/state.js';
import { searchTmdb } from '../core/tmdb.js';
import { getAllHomeSources, searchJsSource, parseVodResponse } from '../core/source-runtime.js';
import { searchWebSource } from '../core/web-source.js';
import { cleanMediaTitle, scoreMatchCandidate } from '../core/matcher.js';
import { renderPosterCard, escapeHtml, escapeAttr } from '../components/poster-card.js';
import { callHost } from '../core/bridge.js';
import { loadLiveSource } from '../core/m3u.js';

let lastQuery = '';
let lastResults = [];
let scopeMode = 'all'; // all | vod
let dedupOn = true;
let selectedSourceId = '';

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
  let pickerOpen = false;
  let pickerFilter = '';

  const getSearchableSources = () => getAllHomeSources().filter(s =>
    s.id === 'tmdb' || s.group === 'JS' || s.group === 'VOD' || s.group === '直播' || s.group === '网页'
  );
  const getSourceLabel = (sid) => {
    if (!sid) return '';
    const hit = getSearchableSources().find(s => s.id === sid);
    return hit?.name || params?.sourceName || sid;
  };

  let prevSelectedSourceId = selectedSourceId;
  if (params && 'sourceId' in params) {
    const valid = getSearchableSources().some(s => s.id === params.sourceId);
    selectedSourceId = valid ? params.sourceId : '';
  } else if (!params?.keepSource) {
    selectedSourceId = '';
  }
  const sourceChanged = prevSelectedSourceId !== selectedSourceId;

  const refreshScopeUi = () => {
    root.querySelectorAll('[data-scope]').forEach(x => {
      x.classList.toggle('is-active', !selectedSourceId && x.dataset.scope === scopeMode);
    });
    const pickerBtn = root.querySelector('#btn-src-picker');
    if (pickerBtn) {
      pickerBtn.classList.toggle('is-active', Boolean(selectedSourceId));
      pickerBtn.textContent = selectedSourceId ? `来源：${getSourceLabel(selectedSourceId)} ▾` : '指定来源 ▾';
    }
  };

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
      const mainBtn = searching
        ? `<button type="button" id="search-stop-btn" class="btn-tonal-pill" style="height:46px;padding:0 20px;">暂停搜索</button>`
        : `<button type="submit" class="btn-primary-pill" style="flex:0 0 auto;padding:0 24px;height:46px;">搜索</button>`;
      const resetBtn = `<button type="button" id="search-reset-btn" class="btn-tonal-pill" style="height:46px;padding:0 18px;flex:0 0 auto;" title="清空输入与结果并重置筛选">重置</button>`;
      actionWrap.style.cssText = 'display:flex;gap:8px;align-items:center;';
      actionWrap.innerHTML = `${mainBtn}${resetBtn}`;
      actionWrap.querySelector('#search-stop-btn')?.addEventListener('click', () => {
        aborted = true;
        searching = false;
        statusText = '已暂停搜索';
        renderResultsArea();
      });
      actionWrap.querySelector('#search-reset-btn')?.addEventListener('click', () => {
        aborted = true;
        searching = false;
        lastQuery = '';
        lastResults = [];
        selectedSourceId = '';
        scopeMode = 'all';
        statusText = '';
        const inp = root.querySelector('#search-input');
        if (inp) {
          inp.value = '';
          inp.focus();
        }
        const clrBtn = root.querySelector('#search-clear-btn');
        if (clrBtn) clrBtn.style.display = 'none';
        refreshScopeUi();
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
          ${state.searchHistory.map(h => `
            <span class="chip-btn" data-hist-q="${escapeHtml(h)}" style="height:32px;display:inline-flex;align-items:center;gap:6px;padding:0 10px 0 12px;cursor:pointer;">
              <span>${escapeHtml(h)}</span>
              <button type="button" data-del-hist-q="${escapeAttr(h)}" title="删除该条记录" style="background:none;border:none;color:var(--text-muted);font-size:12px;line-height:1;padding:2px 3px;cursor:pointer;">✕</button>
            </span>
          `).join('')}
        </div>
      </div>
    ` : '';

    const curSrcLabel = getSourceLabel(selectedSourceId);
    const cardsHtml = shown.length > 0
      ? `<div class="media-grid">${shown.map((item, i) => renderPosterCard(item, i)).join('')}</div>`
      : `
        <div class="empty-state">
          <div class="empty-icon-box">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          </div>
          <div class="empty-title">${searching ? (selectedSourceId ? `正在「${escapeHtml(curSrcLabel)}」中搜索...` : '正在聚合搜索...') : (lastQuery ? (selectedSourceId ? `在「${escapeHtml(curSrcLabel)}」中未找到「${escapeHtml(lastQuery)}」` : '未找到匹配结果') : '查找影视和直播频道')}</div>
          <div class="empty-sub">${searching ? escapeHtml(statusText) : (lastQuery ? (selectedSourceId ? '该内容源暂无相关结果，可一键搜索全部可用源' : '可尝试更换关键词或切换搜索范围') : '输入关键词后，点击搜索')}</div>
          ${(!searching && lastQuery && selectedSourceId) ? `
            <button type="button" class="btn-primary-pill" id="btn-fallback-agg-search" style="margin-top:14px;height:38px;padding:0 20px;">+ 前往聚合搜索（搜全部源）</button>
          ` : ''}
        </div>
      `;

    host.innerHTML = `${historyHtml}${cardsHtml}`;

    host.querySelector('#btn-fallback-agg-search')?.addEventListener('click', () => {
      selectedSourceId = '';
      scopeMode = 'all';
      refreshScopeUi();
      runSearch(lastQuery);
    });

    host.querySelector('#clr-search-hist')?.addEventListener('click', async () => {
      await clearSearchHistory();
      renderResultsArea();
    });
    host.querySelectorAll('[data-del-hist-q]').forEach(btn => btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await removeSearchHistory(btn.dataset.delHistQ);
      renderResultsArea();
    }));
    host.querySelectorAll('[data-hist-q]').forEach(b => b.addEventListener('click', (e) => {
      if (e.target.closest('[data-del-hist-q]')) return;
      const inp = root.querySelector('#search-input');
      if (inp) inp.value = b.dataset.histQ;
      const clrBtn = root.querySelector('#search-clear-btn');
      if (clrBtn) clrBtn.style.display = (b.dataset.histQ || '').length > 0 ? 'inline-grid' : 'none';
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

        <form id="search-form" autocomplete="off" style="display:flex;gap:10px;margin-bottom:12px;">
          <div class="search-pill-box" style="flex:1;height:46px;gap:8px;">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input id="search-input" type="text" autocomplete="off" placeholder="电影、剧集、频道名称" value="${escapeHtml(lastQuery)}" />
            <button type="button" id="search-clear-btn" title="清空搜索" aria-label="清空搜索" style="display:${lastQuery ? 'inline-grid' : 'none'};place-items:center;width:22px;height:22px;border-radius:50%;border:none;background:rgba(128,128,128,0.18);color:var(--text-secondary);font-size:12px;cursor:pointer;flex:0 0 auto;">✕</button>
          </div>
          <div id="search-action-wrap"></div>
        </form>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:18px;flex-wrap:wrap;">
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button class="chip-btn ${!selectedSourceId && scopeMode === 'all' ? 'is-active' : ''}" data-scope="all" style="height:30px;font-size:12px;">全部来源</button>
            <button class="chip-btn ${!selectedSourceId && scopeMode === 'vod' ? 'is-active' : ''}" data-scope="vod" style="height:30px;font-size:12px;">仅 VOD / JS</button>
            <div class="src-picker-wrap" id="src-picker-wrap">
              <button type="button" class="chip-btn ${selectedSourceId ? 'is-active' : ''}" id="btn-src-picker" style="height:30px;font-size:12px;">${selectedSourceId ? `来源：${escapeHtml(getSourceLabel(selectedSourceId))} ▾` : '指定来源 ▾'}</button>
              <div class="src-picker-popover" id="src-picker-popover" style="display:none;">
                <input type="text" id="src-picker-search" class="src-picker-search" autocomplete="off" placeholder="搜索内容源名称..." />
                <div class="src-picker-list" id="src-picker-list"></div>
              </div>
            </div>
            <button class="chip-btn ${dedupOn ? 'is-active' : ''}" id="toggle-dedup" style="height:30px;font-size:12px;">跨源去重聚合</button>
          </div>
          <span id="search-status-text" style="font-size:12px;color:var(--text-secondary);"></span>
        </div>

        <div id="search-results-host"></div>
      </div>
    `;

    const renderPickerList = () => {
      const listEl = root.querySelector('#src-picker-list');
      if (!listEl) return;
      const qf = pickerFilter.trim().toLowerCase();
      const allSrcs = getSearchableSources();
      const filtered = qf ? allSrcs.filter(s => s.name.toLowerCase().includes(qf) || (s.group || '').toLowerCase().includes(qf)) : allSrcs;
      const clearRow = selectedSourceId && !qf
        ? `<button type="button" class="src-picker-item" data-pick-src=""><span>全部来源（取消指定）</span><span class="src-picker-tag">重置</span></button>`
        : '';
      const rows = filtered.map(s => `
        <button type="button" class="src-picker-item ${selectedSourceId === s.id ? 'is-active' : ''}" data-pick-src="${escapeAttr(s.id)}">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.name)}</span>
          <span class="src-picker-tag">${selectedSourceId === s.id ? '✓ ' : ''}${escapeHtml(s.group || '内置')}</span>
        </button>
      `).join('');
      listEl.innerHTML = clearRow + (rows || `<div style="padding:12px 8px;text-align:center;font-size:12px;color:var(--text-muted);">未找到匹配内容源</div>`);
      listEl.querySelectorAll('[data-pick-src]').forEach(b => {
        b.addEventListener('click', () => {
          selectedSourceId = b.dataset.pickSrc || '';
          pickerOpen = false;
          const pop = root.querySelector('#src-picker-popover');
          if (pop) pop.style.display = 'none';
          refreshScopeUi();
          if (lastQuery) runSearch(lastQuery);
        });
      });
    };

    root.querySelector('#search-back-btn')?.addEventListener('click', () => { aborted = true; popRoute(); });
    root.querySelector('#toggle-dedup')?.addEventListener('click', () => {
      dedupOn = !dedupOn;
      root.querySelector('#toggle-dedup')?.classList.toggle('is-active', dedupOn);
      renderResultsArea();
    });
    root.querySelectorAll('[data-scope]').forEach(b => b.addEventListener('click', () => {
      selectedSourceId = '';
      scopeMode = b.dataset.scope;
      refreshScopeUi();
      if (lastQuery) runSearch(lastQuery);
    }));

    root.querySelector('#btn-src-picker')?.addEventListener('click', (e) => {
      e.stopPropagation();
      pickerOpen = !pickerOpen;
      const pop = root.querySelector('#src-picker-popover');
      if (!pop) return;
      pop.style.display = pickerOpen ? '' : 'none';
      if (pickerOpen) {
        pickerFilter = '';
        const inp = root.querySelector('#src-picker-search');
        if (inp) { inp.value = ''; setTimeout(() => inp.focus(), 0); }
        renderPickerList();
      }
    });
    root.querySelector('#src-picker-search')?.addEventListener('input', (e) => {
      pickerFilter = e.target.value || '';
      renderPickerList();
    });
    const onDocDown = (ev) => {
      if (state.route?.name !== 'search') {
        document.removeEventListener('mousedown', onDocDown);
        return;
      }
      if (pickerOpen && !ev.target.closest('#src-picker-wrap')) {
        pickerOpen = false;
        const pop = root.querySelector('#src-picker-popover');
        if (pop) pop.style.display = 'none';
      }
    };
    document.addEventListener('mousedown', onDocDown);

    const resetSearchState = () => {
      aborted = true;
      searching = false;
      lastQuery = '';
      lastResults = [];
      statusText = '';
      const clrBtn = root.querySelector('#search-clear-btn');
      if (clrBtn) clrBtn.style.display = 'none';
      const stEl = root.querySelector('#search-status-text');
      if (stEl) stEl.textContent = '';
      renderResultsArea();
    };

    const searchInputEl = root.querySelector('#search-input');
    searchInputEl?.addEventListener('input', (e) => {
      const val = e.target.value || '';
      const clrBtn = root.querySelector('#search-clear-btn');
      if (clrBtn) clrBtn.style.display = val.length > 0 ? 'inline-grid' : 'none';
      if (val.trim() === '') resetSearchState();
    });
    root.querySelector('#search-clear-btn')?.addEventListener('click', () => {
      if (searchInputEl) {
        searchInputEl.value = '';
        searchInputEl.focus();
      }
      resetSearchState();
    });

    root.querySelector('#search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = searchInputEl?.value.trim() || '';
      if (q) runSearch(q);
      else resetSearchState();
    });

    renderResultsArea();
    const input = root.querySelector('#search-input');
    if (input && !lastQuery) input.focus();
    return { refreshScopeUi };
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

    if (selectedSourceId) {
      const target = getSearchableSources().find(s => s.id === selectedSourceId);
      if (target) {
        if (target.id === 'tmdb') {
          enqueue('TMDB', () => searchTmdb(q));
        } else if (target.group === '直播') {
          enqueue(target.name, async () => {
            const chs = await loadLiveSource(target.data);
            return chs.filter(c => c.title.toLowerCase().includes(q.toLowerCase()));
          });
        } else if (target.group === 'JS') {
          enqueue(target.name, () => Promise.race([
            searchJsSource(target.data, q, 1),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6500))
          ]));
        } else if (target.group === 'VOD') {
          const vodSrc = target.data;
          enqueue(target.name, async () => {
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
        } else if (target.group === '网页') {
          const webSrc = target.data;
          enqueue(target.name, () => searchWebSource(webSrc, q));
        }
      }
    } else {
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
      for (const webSrc of (state.sources.web || []).filter(s => s.enabled !== false)) {
        enqueue(webSrc.customName || webSrc.name, () => searchWebSource(webSrc, q));
      }
    }

    refreshStatus(true);
    await runPool(taskFns, 10);
    searching = false;
    if (!aborted) refreshStatus(true);
  }

  drawShell();
  if (params?.initialQuery && (params.initialQuery !== lastQuery || sourceChanged)) {
    const inp = root.querySelector('#search-input');
    if (inp) inp.value = params.initialQuery;
    const clrBtn = root.querySelector('#search-clear-btn');
    if (clrBtn) clrBtn.style.display = String(params.initialQuery).length > 0 ? 'inline-grid' : 'none';
    runSearch(params.initialQuery);
  }
}

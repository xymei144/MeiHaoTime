import { state, pushRoute, toggleFavorite } from '../core/state.js';
import { callHost, showToast, showConfirmDialog } from '../core/bridge.js';
import { renderPosterCard, escapeHtml, escapeAttr } from '../components/poster-card.js';
import { attachNavScrollAutoHide } from '../components/bottom-nav.js';

let favFilter = 'all'; // all | live
let favQuery = '';
let dlFilter = 'all';  // all | downloading | completed | stopped
let favSort = 'recent'; // recent | title
let batchMode = false;
let moreMenuOpen = false;
const selectedKeys = new Set();

export function setFavSegment(seg) {
  state.favSegment = seg || 'favorites';
  favFilter = 'all';
  favQuery = '';
  dlFilter = 'all';
  batchMode = false;
  moreMenuOpen = false;
  selectedKeys.clear();
}

function itemKey(item) {
  return `${item.sourceId}:${item.id}`;
}

function getTimeBucket(ts) {
  if (!ts) return '更早';
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 86400000;
  if (ts >= todayStart) return '今天';
  if (ts >= yesterdayStart) return '昨天';
  return '更早';
}

function openHistoryItemDirect(item) {
  const lines = Array.isArray(item.lines) ? item.lines : [];
  const lineIndex = Math.max(0, Math.min(Number(item.lineIndex || 0), Math.max(0, lines.length - 1)));
  const episodes = lines[lineIndex]?.episodes || [];
  if (episodes.length === 0) {
    pushRoute({ name: 'detail', params: { item } });
    return;
  }
  const epIndex = Math.max(0, Math.min(Number(item.episodeIndex || 0), episodes.length - 1));
  const targetEp = episodes[epIndex];
  const playItem = { ...item, sourceId: item.playSourceId || item.sourceId, isLive: Boolean(item.isLive || targetEp?.isLive) };
  if (targetEp?.isAudio || item.isAudio) {
    pushRoute({ name: 'audio', params: { item: playItem, episodes, episodeIndex: epIndex, forceStart: true } });
    return;
  }
  const dur = Number(item.durationSec || 0);
  const pos = Number(item.positionSec || 0);
  const resumePositionSec = (!playItem.isLive && pos > 3 && !(dur > 60 && pos >= dur - 15)) ? pos : 0;
  pushRoute({
    name: 'player',
    params: { item: playItem, lines, lineIndex, episodes, episodeIndex: epIndex, resumePositionSec }
  });
}

export async function renderFavorites(root) {
  const seg = state.favSegment || 'favorites';
  const useSidebar = (state.settings.navLayout || 'sidebar') !== 'bottom';

  let downloads = [];
  if (seg === 'downloads') {
    try { downloads = (await callHost('downloads.list')) || []; } catch { }
  }

  const filterList = (arr) => {
    let out = arr;
    if (favFilter === 'live') out = out.filter(x => x.isLive || x.mediaType === 'live');
    const q = favQuery.trim().toLowerCase();
    if (q) {
      out = out.filter(x =>
        String(x.title || '').toLowerCase().includes(q) ||
        String(x.subtitle || '').toLowerCase().includes(q) ||
        String(x.episodeTitle || '').toLowerCase().includes(q)
      );
    }
    return out;
  };

  let rawList = seg === 'favorites'
    ? filterList(state.favorites)
    : (seg === 'history' ? [...filterList(state.history)].sort((a, b) => (b.viewedAt || 0) - (a.viewedAt || 0)) : []);

  if (seg === 'favorites' && favSort === 'title') {
    rawList = [...rawList].sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'));
  }

  const dlFiltered = seg === 'downloads'
    ? downloads.filter(d => {
        if (dlFilter === 'all') return true;
        if (dlFilter === 'downloading') return d.status === 'downloading';
        if (dlFilter === 'completed') return d.status === 'completed';
        return d.status === 'paused' || d.status === 'failed';
      })
    : [];

  const pageTitle = seg === 'history' ? '历史记录' : (seg === 'downloads' ? '离线下载' : '我的收藏');

  let filterBar = '';
  if (seg === 'favorites' || seg === 'history') {
    const all = seg === 'favorites' ? state.favorites : state.history;
    const chips = [
      ['all', '全部', all.length],
      ['live', '直播', all.filter(x => x.isLive || x.mediaType === 'live').length]
    ];
    filterBar = `
      <div style="display:flex;gap:10px;margin-bottom:16px;flex-wrap:wrap;align-items:center;justify-content:space-between;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          ${chips.map(([k, l, c]) => `<button class="chip-btn ${favFilter === k ? 'is-active' : ''}" data-fav-flt="${k}" style="height:30px;font-size:12px;">${l} (${c})</button>`).join('')}
        </div>
        <div class="search-pill-box" style="width:230px;height:34px;padding:0 12px;">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="fav-search-input" type="text" placeholder="搜索片名或频道..." value="${escapeAttr(favQuery)}" style="font-size:12.5px;" />
        </div>
      </div>
    `;
  } else if (seg === 'downloads') {
    const chips = [
      ['all', '全部', downloads.length],
      ['downloading', '下载中', downloads.filter(d => d.status === 'downloading').length],
      ['completed', '已完成', downloads.filter(d => d.status === 'completed').length],
      ['stopped', '暂停/失败', downloads.filter(d => d.status === 'paused' || d.status === 'failed').length]
    ];
    filterBar = `
      <div style="display:flex;gap:8px;margin-bottom:16px;flex-wrap:wrap;align-items:center;justify-content:space-between;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${chips.map(([k, l, c]) => `<button class="chip-btn ${dlFilter === k ? 'is-active' : ''}" data-dl-flt="${k}" style="height:30px;font-size:12px;">${l} (${c})</button>`).join('')}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn-tonal-pill" id="dl-scan" style="height:30px;font-size:12px;">找回本地</button>
          <button class="btn-tonal-pill" id="dl-open-dir" style="height:30px;font-size:12px;">打开目录</button>
        </div>
      </div>
    `;
  }

  const batchBarHtml = batchMode && seg !== 'downloads' ? `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-radius:12px;background:var(--bg-surface);margin-bottom:14px;">
      <span style="font-size:13px;font-weight:600;">已选择 ${selectedKeys.size} 项</span>
      <div style="display:flex;gap:8px;">
        <button class="btn-tonal-pill" id="batch-select-all" style="height:30px;font-size:12px;">${selectedKeys.size === rawList.length && rawList.length > 0 ? '全不选' : '全选'}</button>
        <button class="btn-tonal-pill" id="batch-delete" style="height:30px;font-size:12px;color:var(--accent-danger);">删除所选</button>
        <button class="btn-primary-pill" id="batch-done" style="height:30px;padding:0 14px;font-size:12px;">完成</button>
      </div>
    </div>
  ` : '';

  const renderHistoryCard = (item, i) => {
    const k = itemKey(item);
    const checked = selectedKeys.has(k);
    const isLiveItem = Boolean(item.isLive || item.mediaType === 'live');
    const posSec = Number(item.positionSec || 0);
    const durSec = Number(item.durationSec || 0);
    const pct = (!isLiveItem && durSec > 0 && posSec > 0) ? Math.min(100, Math.max(1, Math.round((posSec / durSec) * 100))) : 0;
    const sub = item.episodeTitle
      ? `${item.episodeTitle}${posSec > 0 ? ' · ' + fmtTime(posSec) : ''}`
      : (item.subtitle || '');
    let progHtml = '';
    if (!isLiveItem) {
      const barW = posSec > 0 ? (durSec > 0 ? pct : 18) : 0;
      const progText = posSec > 0
        ? (durSec > 0 ? `已看 ${pct}% · ${fmtTime(posSec)} / ${fmtTime(durSec)}` : `已看至 ${fmtTime(posSec)}`)
        : '进度 0%';
      progHtml = `
        <div style="margin-top:6px;">
          <div style="height:3px;border-radius:999px;background:rgba(255,255,255,0.12);overflow:hidden;">
            <div style="width:${barW}%;height:100%;background:var(--accent-primary);"></div>
          </div>
          <div style="margin-top:4px;font-size:11px;color:${posSec > 0 ? 'var(--accent-primary)' : 'var(--text-muted)'};font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${progText}</div>
        </div>
      `;
    }
    return `
      <div class="poster-card" data-card-idx="${i}" style="${batchMode && checked ? 'outline:2px solid var(--accent-primary);border-radius:14px;' : ''}">
        <div class="poster-thumb">
          ${item.poster ? `<img src="${escapeAttr(item.poster)}" alt="" loading="lazy" />` : ''}
          ${batchMode ? `<div style="position:absolute;top:8px;right:8px;width:22px;height:22px;border-radius:50%;background:${checked ? 'var(--accent-primary)' : 'rgba(0,0,0,0.65)'};color:${checked ? '#000' : '#fff'};display:grid;place-items:center;font-size:12px;font-weight:700;">${checked ? '✓' : ''}</div>` : `
            <div class="card-hover-actions">
              <button class="card-hover-btn" data-open-detail="${i}" title="查看详情">详情</button>
              <button class="card-hover-btn is-del" data-del-item="${i}" title="删除记录">✕</button>
            </div>
          `}
          ${pct > 0 ? `<div style="position:absolute;left:0;right:0;bottom:0;height:4px;background:rgba(0,0,0,0.6);"><div style="width:${pct}%;height:100%;background:var(--accent-primary);"></div></div>` : ''}
        </div>
        <div class="poster-title" title="${escapeAttr(item.title)}">${escapeHtml(item.title)}</div>
        ${sub ? `<div class="poster-sub">${escapeHtml(sub)}</div>` : ''}
        ${progHtml}
      </div>
    `;
  };

  let bodyHtml = '';
  if (seg === 'downloads') {
    bodyHtml = dlFiltered.length > 0
      ? `<div class="grouped-card">${dlFiltered.map(d => {
          const pct = d.totalBytes > 0 ? Math.min(100, Math.round((d.receivedBytes / d.totalBytes) * 100)) : 0;
          const statusLabel = d.status === 'completed' ? '已完成' : (d.status === 'downloading' ? `下载中 ${pct}%` : (d.status === 'paused' ? '已暂停' : '失败'));
          return `
            <div class="grouped-row" data-play-dl="${escapeHtml(d.id)}">
              <div class="row-icon-box">↓</div>
              <div class="row-main">
                <div class="row-title">${escapeHtml(d.title)}</div>
                <div class="row-sub">${statusLabel} · ${Math.round((d.receivedBytes || 0) / 1048576)} MB${d.error ? ' · ' + escapeHtml(d.error) : ''}</div>
              </div>
              <div style="display:flex;gap:6px;align-items:center;">
                ${d.status === 'downloading' ? `<button class="btn-tonal-pill" data-pause-dl="${escapeHtml(d.id)}" style="height:28px;padding:0 10px;font-size:12px;">暂停</button>` : ''}
                ${(d.status === 'paused' || d.status === 'failed') ? `<button class="btn-tonal-pill" data-resume-dl="${escapeHtml(d.id)}" style="height:28px;padding:0 10px;font-size:12px;">继续</button>` : ''}
                ${d.status === 'completed' ? '<span style="font-size:12.5px;color:var(--accent-primary);">播放 ›</span>' : ''}
                <button class="btn-tonal-pill" data-del-dl="${escapeHtml(d.id)}" style="height:28px;padding:0 10px;font-size:12px;color:var(--accent-danger);">删除</button>
              </div>
            </div>
          `;
        }).join('')}</div>`
      : renderEmpty('暂无下载任务', '在影片或播客详情页点击“下载”，即可离线观看与收听');
  } else if (seg === 'history' && rawList.length > 0) {
    const groups = new Map([['今天', []], ['昨天', []], ['更早', []]]);
    rawList.forEach((item, idx) => groups.get(getTimeBucket(item.viewedAt)).push({ item, idx }));
    bodyHtml = [...groups.entries()]
      .filter(([, arr]) => arr.length > 0)
      .map(([label, arr]) => `
        <div class="hist-time-group-title">${label}</div>
        <div class="media-grid">${arr.map(({ item, idx }) => renderHistoryCard(item, idx)).join('')}</div>
      `).join('');
  } else if (rawList.length > 0) {
    bodyHtml = `<div class="media-grid">${rawList.map((item, i) => {
      const checked = selectedKeys.has(itemKey(item));
      return `
        <div class="poster-card" data-card-idx="${i}" style="${batchMode && checked ? 'outline:2px solid var(--accent-primary);border-radius:14px;' : ''}">
          <div class="poster-thumb">
            ${item.poster ? `<img src="${escapeAttr(item.poster)}" alt="" loading="lazy" />` : ''}
            ${batchMode ? `<div style="position:absolute;top:8px;right:8px;width:22px;height:22px;border-radius:50%;background:${checked ? 'var(--accent-primary)' : 'rgba(0,0,0,0.65)'};color:${checked ? '#000' : '#fff'};display:grid;place-items:center;font-size:12px;font-weight:700;">${checked ? '✓' : ''}</div>` : `
              <div class="card-hover-actions">
                <button class="card-hover-btn is-del" data-del-item="${i}" title="取消收藏">✕</button>
              </div>
            `}
          </div>
          <div class="poster-title" title="${escapeAttr(item.title)}">${escapeHtml(item.title)}</div>
          ${item.subtitle ? `<div class="poster-sub">${escapeHtml(item.subtitle)}</div>` : ''}
        </div>
      `;
    }).join('')}</div>`;
  } else if (seg === 'favorites') {
    bodyHtml = renderEmpty('还没有收藏的内容', '在发现页或详情页点击收藏，右键卡片可取消收藏');
  } else {
    bodyHtml = renderEmpty('还没有浏览记录', '看过的影片、直播、电台与播客会自动保存在这里');
  }

  let moreItemsHtml = '';
  if (seg === 'favorites') {
    moreItemsHtml = `
      <button class="detail-more-item" data-fav-act="batch">${batchMode ? '退出批量管理' : '批量管理'}</button>
      <button class="detail-more-item" data-fav-act="sort">${favSort === 'recent' ? '按片名排序' : '按最近收藏排序'}</button>
      <button class="detail-more-item" data-fav-act="clear-fav" style="color:var(--accent-danger);">清空全部收藏</button>
    `;
  } else if (seg === 'history') {
    moreItemsHtml = `
      <button class="detail-more-item" data-fav-act="batch">${batchMode ? '退出批量管理' : '批量管理'}</button>
      <button class="detail-more-item" data-fav-act="clear-hist-media">仅清空直播与音频</button>
      <button class="detail-more-item" data-fav-act="clear-hist" style="color:var(--accent-danger);">清空全部历史记录</button>
    `;
  } else {
    moreItemsHtml = `
      <button class="detail-more-item" data-fav-act="dl-pause-all">全部暂停</button>
      <button class="detail-more-item" data-fav-act="dl-resume-all">全部继续</button>
      <button class="detail-more-item" data-fav-act="dl-scan">找回本地下载</button>
      <button class="detail-more-item" data-fav-act="dl-open">打开下载目录</button>
      <button class="detail-more-item" data-fav-act="dl-clear" style="color:var(--accent-danger);">清空已完成</button>
    `;
  }

  root.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <h1 class="page-title">${pageTitle}</h1>
        <button class="circle-icon-btn" id="fav-more-btn" title="更多操作" aria-label="更多操作">
          <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>
        </button>
        ${moreMenuOpen ? `<div class="detail-more-menu" id="fav-more-menu" style="top:48px;right:100px;">${moreItemsHtml}</div>` : ''}
      </div>

      ${!useSidebar ? `
        <div class="segmented-bar">
          <button class="segmented-btn ${seg === 'favorites' ? 'is-active' : ''}" data-seg="favorites">我的收藏</button>
          <button class="segmented-btn ${seg === 'history' ? 'is-active' : ''}" data-seg="history">历史记录</button>
          <button class="segmented-btn ${seg === 'downloads' ? 'is-active' : ''}" data-seg="downloads">离线下载</button>
        </div>
      ` : ''}

      ${filterBar}
      ${batchBarHtml}
      ${bodyHtml}
    </div>
  `;

  attachNavScrollAutoHide(root);

  root.querySelectorAll('[data-seg]').forEach(btn => btn.addEventListener('click', () => {
    setFavSegment(btn.dataset.seg);
    renderFavorites(root);
  }));
  root.querySelectorAll('[data-fav-flt]').forEach(btn => btn.addEventListener('click', () => {
    favFilter = btn.dataset.favFlt;
    renderFavorites(root);
  }));
  root.querySelector('#fav-search-input')?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart || 0;
    favQuery = e.target.value;
    renderFavorites(root).then(() => {
      const inp = root.querySelector('#fav-search-input');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(pos, pos);
      }
    });
  });
  root.querySelectorAll('[data-dl-flt]').forEach(btn => btn.addEventListener('click', () => {
    dlFilter = btn.dataset.dlFlt;
    renderFavorites(root);
  }));

  root.querySelector('#dl-scan')?.addEventListener('click', async () => {
    const n = await callHost('downloads.scanLocal');
    showToast(n > 0 ? `已找回 ${n} 个本地文件` : '未发现新的本地文件');
    renderFavorites(root);
  });
  root.querySelector('#dl-open-dir')?.addEventListener('click', () => callHost('downloads.openFolder'));

  root.querySelector('#fav-more-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    moreMenuOpen = !moreMenuOpen;
    renderFavorites(root);
  });
  if (moreMenuOpen) {
    const closeMenu = (e) => {
      if (!e.target.closest('#fav-more-menu') && !e.target.closest('#fav-more-btn')) {
        moreMenuOpen = false;
        document.removeEventListener('click', closeMenu);
        renderFavorites(root);
      }
    };
    setTimeout(() => document.addEventListener('click', closeMenu), 0);
  }

  root.querySelectorAll('[data-fav-act]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.favAct;
      moreMenuOpen = false;
      if (act === 'batch') {
        batchMode = !batchMode;
        selectedKeys.clear();
      } else if (act === 'sort') {
        favSort = favSort === 'recent' ? 'title' : 'recent';
      } else if (act === 'clear-fav') {
        if (state.favorites.length > 0 && await showConfirmDialog({ title: '清空全部收藏', message: '确定清空全部收藏？此操作不可恢复。', confirmText: '清空', danger: true })) {
          state.favorites = [];
          await callHost('storage.set', { key: 'favorites', value: '[]' });
          showToast('收藏已清空');
        }
      } else if (act === 'clear-hist-media') {
        if (await showConfirmDialog({ title: '清空直播与音频记录', message: '确定清空所有直播与音频历史记录？', confirmText: '清空', danger: true })) {
          state.history = state.history.filter(x => !x.isLive && !x.isAudio && x.mediaType !== 'live');
          await callHost('storage.set', { key: 'history', value: JSON.stringify(state.history) });
          showToast('已清空直播与音频记录');
        }
      } else if (act === 'clear-hist') {
        if (state.history.length > 0 && await showConfirmDialog({ title: '清空全部历史记录', message: '确定清空全部历史记录？此操作不可恢复。', confirmText: '清空', danger: true })) {
          state.history = [];
          await callHost('storage.set', { key: 'history', value: '[]' });
          showToast('历史记录已清空');
        }
      } else if (act === 'dl-pause-all') {
        for (const d of downloads.filter(x => x.status === 'downloading')) await callHost('downloads.pause', { id: d.id });
      } else if (act === 'dl-resume-all') {
        for (const d of downloads.filter(x => x.status === 'paused' || x.status === 'failed')) await callHost('downloads.resume', { id: d.id });
      } else if (act === 'dl-scan') {
        const n = await callHost('downloads.scanLocal');
        showToast(n > 0 ? `已找回 ${n} 个本地文件` : '未发现新的本地文件');
      } else if (act === 'dl-open') {
        await callHost('downloads.openFolder');
      } else if (act === 'dl-clear') {
        if (await showConfirmDialog({ title: '清空下载记录', message: '确定清空所有已完成的下载记录？', confirmText: '清空', danger: true })) {
          await callHost('downloads.clearCompleted');
          showToast('已清空已完成下载');
        }
      }
      renderFavorites(root);
    });
  });

  root.querySelector('#batch-select-all')?.addEventListener('click', () => {
    if (selectedKeys.size === rawList.length) selectedKeys.clear();
    else rawList.forEach(item => selectedKeys.add(itemKey(item)));
    renderFavorites(root);
  });
  root.querySelector('#batch-done')?.addEventListener('click', () => {
    batchMode = false;
    selectedKeys.clear();
    renderFavorites(root);
  });
  root.querySelector('#batch-delete')?.addEventListener('click', async () => {
    if (selectedKeys.size === 0) return showToast('请先选择要删除的条目');
    if (!await showConfirmDialog({ title: '批量删除', message: `确定删除选中的 ${selectedKeys.size} 项？`, confirmText: '删除', danger: true })) return;
    if (seg === 'favorites') {
      state.favorites = state.favorites.filter(x => !selectedKeys.has(itemKey(x)));
      await callHost('storage.set', { key: 'favorites', value: JSON.stringify(state.favorites) });
    } else if (seg === 'history') {
      state.history = state.history.filter(x => !selectedKeys.has(itemKey(x)));
      await callHost('storage.set', { key: 'history', value: JSON.stringify(state.history) });
    }
    selectedKeys.clear();
    batchMode = false;
    showToast('已删除选中记录');
    renderFavorites(root);
  });

  root.querySelectorAll('[data-open-detail]').forEach(btn => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const item = rawList[Number(btn.dataset.openDetail)];
    if (item) pushRoute({ name: 'detail', params: { item } });
  }));
  root.querySelectorAll('[data-del-item]').forEach(btn => btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const item = rawList[Number(btn.dataset.delItem)];
    if (!item) return;
    if (seg === 'favorites') {
      await toggleFavorite(item);
      showToast('已取消收藏');
    } else if (seg === 'history') {
      const k = itemKey(item);
      state.history = state.history.filter(h => itemKey(h) !== k);
      await callHost('storage.set', { key: 'history', value: JSON.stringify(state.history) });
      showToast('已删除该条记录');
    }
    renderFavorites(root);
  }));

  root.querySelectorAll('.poster-card').forEach(el => {
    el.addEventListener('click', () => {
      const item = rawList[Number(el.dataset.cardIdx)];
      if (!item) return;
      if (batchMode) {
        const k = itemKey(item);
        if (selectedKeys.has(k)) selectedKeys.delete(k);
        else selectedKeys.add(k);
        renderFavorites(root);
        return;
      }
      if (seg === 'history') openHistoryItemDirect(item);
      else pushRoute({ name: 'detail', params: { item } });
    });
    el.addEventListener('contextmenu', async (e) => {
      e.preventDefault();
      const item = rawList[Number(el.dataset.cardIdx)];
      if (!item) return;
      if (seg === 'favorites') {
        await toggleFavorite(item);
        showToast('已取消收藏');
        renderFavorites(root);
      } else if (seg === 'history') {
        const k = itemKey(item);
        state.history = state.history.filter(h => itemKey(h) !== k);
        await callHost('storage.set', { key: 'history', value: JSON.stringify(state.history) });
        showToast('已删除该条记录');
        renderFavorites(root);
      }
    });
  });

  root.querySelectorAll('[data-pause-dl]').forEach(b => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    await callHost('downloads.pause', { id: b.dataset.pauseDl });
    renderFavorites(root);
  }));
  root.querySelectorAll('[data-resume-dl]').forEach(b => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    await callHost('downloads.resume', { id: b.dataset.resumeDl });
    renderFavorites(root);
  }));
  root.querySelectorAll('[data-del-dl]').forEach(btn => btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    await callHost('downloads.remove', { id: btn.dataset.delDl });
    showToast('已删除下载任务');
    renderFavorites(root);
  }));

  root.querySelectorAll('[data-play-dl]').forEach(row => {
    row.addEventListener('click', () => {
      const dl = downloads.find(x => x.id === row.dataset.playDl);
      if (!dl || dl.status !== 'completed') return;
      pushRoute({
        name: 'player',
        params: { item: { id: dl.id, sourceId: 'local', title: dl.title, poster: dl.poster }, episodes: [{ title: dl.title, url: dl.localUrl }], episodeIndex: 0 }
      });
    });
  });
}

function fmtTime(sec) {
  const s = Math.floor(sec || 0);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function renderEmpty(title, sub) {
  return `
    <div class="empty-state">
      <div class="empty-icon-box">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
      </div>
      <div class="empty-title">${escapeHtml(title)}</div>
      <div class="empty-sub">${escapeHtml(sub)}</div>
    </div>
  `;
}

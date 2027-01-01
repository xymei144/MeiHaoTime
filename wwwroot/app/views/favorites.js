import { state, pushRoute, toggleFavorite, normalizeMediaTitle } from '../core/state.js';
import { callHost, onHostEvent, showToast, showConfirmDialog } from '../core/bridge.js';
import { renderPosterCard, escapeHtml, escapeAttr } from '../components/poster-card.js';
import { attachNavScrollAutoHide } from '../components/bottom-nav.js';

let favFilter = 'video'; // video | live | audio
let favQuery = '';
let dlFilter = 'all';  // all | downloading | completed | stopped
let favSort = 'recent'; // recent | title
let batchMode = false;
let moreMenuOpen = false;
const selectedKeys = new Set();
const expandedSeries = new Set();
const collapsedByUser = new Set();
let dlCache = [];
let dlEventBound = false;
let dlRootRef = null;
let dlRerenderTimer = null;

function fmtBytes(bytes) {
  const b = Number(bytes || 0);
  if (b <= 0) return '0 MB';
  if (b >= 1073741824) return `${(b / 1073741824).toFixed(2)} GB`;
  if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

function fmtSpeed(bps) {
  const b = Number(bps || 0);
  if (b <= 0) return '';
  if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(b / 1024))} KB/s`;
}

function getSeriesKey(d) {
  if (d.seriesTitle) return d.seriesTitle;
  const t = String(d.title || '');
  const idx = t.lastIndexOf('_');
  return idx > 0 ? t.slice(0, idx) : t;
}

function getEpisodeName(d, seriesKey) {
  if (d.episodeTitle) return d.episodeTitle;
  const t = String(d.title || '');
  if (seriesKey && t.startsWith(`${seriesKey}_`)) return t.slice(seriesKey.length + 1);
  return t;
}

function getDownloadPct(d) {
  if (d.status === 'completed') return 100;
  if (d.totalSegments > 0) return Math.min(99, Math.round((d.doneSegments / d.totalSegments) * 100));
  if (d.totalBytes > 0) return Math.min(99, Math.round((d.receivedBytes / d.totalBytes) * 100));
  return 0;
}

function getDownloadStatusText(d) {
  const pct = getDownloadPct(d);
  if (d.status === 'completed') return '已完成';
  if (d.status === 'queued') return '排队中';
  if (d.status === 'downloading') {
    const segPart = d.totalSegments > 0 ? ` (${d.doneSegments}/${d.totalSegments})` : '';
    return `下载中 ${pct}%${segPart}`;
  }
  if (d.status === 'paused') return '已暂停';
  if (d.status === 'cancelled') return '已取消';
  return '下载失败';
}

function updateDownloadSummaryDom() {
  if (!dlRootRef) return;
  const activeCount = dlCache.filter(x => x.status === 'downloading' || x.status === 'queued').length;
  const totalSpeed = dlCache.reduce((s, x) => s + (x.status === 'downloading' ? (x.speedBytesPerSec || 0) : 0), 0);
  const totalBytes = dlCache.reduce((s, x) => s + (x.receivedBytes || 0), 0);
  const sumEl = dlRootRef.querySelector('#dl-summary-text');
  if (sumEl) {
    const speedTxt = totalSpeed > 0 ? ` · 实时 ${fmtSpeed(totalSpeed)}` : '';
    sumEl.textContent = `共 ${dlCache.length} 个任务 · 进行中 ${activeCount} 个${speedTxt} · 已占用 ${fmtBytes(totalBytes)}`;
  }
}

function patchDownloadItemDom(item) {
  if (!dlRootRef) return;
  const row = dlRootRef.querySelector(`[data-dl-id="${CSS.escape(item.id)}"]`);
  if (!row) return;
  const pct = getDownloadPct(item);
  const bar = row.querySelector('.dl-progress-fill');
  if (bar) bar.style.width = `${pct}%`;
  const sub = row.querySelector('.dl-row-meta');
  if (sub) {
    const sp = item.status === 'downloading' ? fmtSpeed(item.speedBytesPerSec) : '';
    sub.textContent = `${getDownloadStatusText(item)} · ${fmtBytes(item.receivedBytes)}${sp ? ' · ' + sp : ''}${item.error ? ' · ' + item.error : ''}`;
  }
  updateDownloadSummaryDom();
}

function ensureDownloadProgressListener() {
  if (dlEventBound) return;
  dlEventBound = true;
  onHostEvent('download.progress', (item) => {
    if (!item?.id) return;
    const idx = dlCache.findIndex(x => x.id === item.id);
    const prevStatus = idx >= 0 ? dlCache[idx].status : null;
    if (idx >= 0) dlCache[idx] = item;
    else dlCache.unshift(item);

    if (state.favSegment !== 'downloads' || !dlRootRef?.querySelector('#dl-page-anchor')) return;
    if (prevStatus === item.status && prevStatus !== null) {
      patchDownloadItemDom(item);
      return;
    }
    clearTimeout(dlRerenderTimer);
    dlRerenderTimer = setTimeout(() => {
      if (state.favSegment === 'downloads' && dlRootRef?.querySelector('#dl-page-anchor')) {
        renderFavorites(dlRootRef);
      }
    }, 260);
  });
}

export function setFavSegment(seg) {
  state.favSegment = seg || 'favorites';
  favFilter = 'video';
  favQuery = '';
  dlFilter = 'all';
  batchMode = false;
  moreMenuOpen = false;
  selectedKeys.clear();
}

function isAudioMedia(x) {
  return Boolean(x?.isAudio || x?.mediaType === 'audio' || x?.sourceId === 'builtin_podcasts' || x?.sourceId === 'builtin_radio');
}

function isLiveMedia(x) {
  return Boolean((x?.isLive || x?.mediaType === 'live') && !isAudioMedia(x));
}

function isVideoMedia(x) {
  return !isLiveMedia(x) && !isAudioMedia(x);
}

function buildFavThumbHtml(item) {
  const isAudio = isAudioMedia(item);
  const isLive = isLiveMedia(item);
  const isYspLive = isLive && (/yangshipin\.cn/i.test(item.poster || '') || String(item.sourceId || '').includes('yangshipin') || ['CCTV', '卫视'].includes(item.subtitle));
  if (isYspLive) {
    const rawTitle = String(item.title || '').trim();
    const cctvMatch = rawTitle.match(/^(CCTV[-+]?\d+\+?)\s*(.*)$/i);
    if (cctvMatch) {
      return `
        <div class="img-fallback-box" style="display:flex;background:radial-gradient(circle at 25% 20%, rgba(220,38,38,0.34), rgba(16,18,26,0.98) 72%);flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:12px;text-align:center;">
          <span style="font-size:20px;font-weight:900;color:#fff;letter-spacing:0.04em;line-height:1.1;">${escapeHtml(cctvMatch[1].toUpperCase())}</span>
          ${cctvMatch[2] ? `<span style="font-size:12px;font-weight:600;color:rgba(255,255,255,0.78);">${escapeHtml(cctvMatch[2])}</span>` : ''}
        </div>
      `;
    }
    return `
      <div class="img-fallback-box" style="display:flex;background:radial-gradient(circle at 28% 22%, rgba(59,130,246,0.32), rgba(16,18,26,0.98) 74%);flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:14px;text-align:center;">
        <span style="font-size:16px;font-weight:800;color:#f8fafc;line-height:1.3;">${escapeHtml(rawTitle)}</span>
      </div>
    `;
  }
  const fallbackThumb = isLive
    ? `
      <div class="img-fallback-box" style="display:${item.poster ? 'none' : 'flex'};background:radial-gradient(circle at 30% 25%, rgba(225,72,66,0.26), rgba(20,24,34,0.96) 72%);flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:12px;text-align:center;">
        <span style="padding:2px 7px;border-radius:6px;background:rgba(225,72,66,0.88);color:#fff;font-size:10px;font-weight:700;letter-spacing:0.06em;">LIVE</span>
        <span style="font-size:14px;font-weight:700;color:#f5f7fb;line-height:1.35;">${escapeHtml(item.title)}</span>
      </div>
    `
    : `
      <div class="img-fallback-box" style="display:${item.poster ? 'none' : 'flex'};">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" style="opacity:.46;">
          ${isAudio
            ? '<circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>'
            : '<rect x="3" y="4" width="18" height="16" rx="3"/><polygon points="10 9 16 12 10 15" fill="currentColor" stroke="none"/>'}
        </svg>
        <span>${escapeHtml(item.title)}</span>
      </div>
    `;
  const imgStyle = isLive ? 'style="object-fit:contain;padding:14px 16px;background:radial-gradient(circle at 50% 42%, rgba(255,255,255,0.10), rgba(17,20,29,0.96));"' : '';
  return `
    ${item.poster ? `<img src="${escapeAttr(item.poster)}" data-orig-src="${escapeAttr(item.poster)}" ${imgStyle} referrerpolicy="no-referrer" alt="" loading="lazy" onerror="window.__mhtImgError && window.__mhtImgError(this)" />` : ''}
    ${fallbackThumb}
  `;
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

function isHistorySourceUsable(sid) {
  if (!sid) return false;
  if (['tmdb', 'zhuixin', 'builtin_podcasts', 'builtin_radio'].includes(sid)) return true;
  const jsHit = (state.sources.js || []).find(s => s.id === sid);
  if (jsHit) return jsHit.enabled !== false;
  const vodHit = (state.sources.vod || []).find(s => s.id === sid);
  if (vodHit) return vodHit.enabled !== false;
  const liveHit = (state.sources.live || []).find(s => s.id === sid);
  if (liveHit) return liveHit.enabled !== false;
  return false;
}

function resolveDetailTargetFromHistory(item) {
  if (!item) return item;
  if (item.originSourceId === 'tmdb' || item.sourceId === 'tmdb') {
    return {
      ...item,
      sourceId: 'tmdb',
      id: item.originId || item.id,
      preferredPlaySourceId: item.preferredPlaySourceId || item.playSourceId || item.sourceId
    };
  }
  const norm = normalizeMediaTitle(item.title);
  if (norm) {
    const favMatch = (state.favorites || []).find(f => f.sourceId === 'tmdb' && normalizeMediaTitle(f.title) === norm);
    if (favMatch) {
      return {
        ...favMatch,
        preferredPlaySourceId: item.playSourceId || item.sourceId || favMatch.preferredPlaySourceId
      };
    }
  }
  return item;
}

function openHistoryItemDirect(item) {
  const lines = Array.isArray(item.lines) ? item.lines : [];
  const lineIndex = Math.max(0, Math.min(Number(item.lineIndex || 0), Math.max(0, lines.length - 1)));
  const episodes = lines[lineIndex]?.episodes || [];
  const targetSid = item.playSourceId || item.sourceId;
  if (episodes.length === 0 || !isHistorySourceUsable(targetSid)) {
    pushRoute({ name: 'detail', params: { item: resolveDetailTargetFromHistory(item) } });
    return;
  }
  const epIndex = Math.max(0, Math.min(Number(item.episodeIndex || 0), episodes.length - 1));
  const targetEp = episodes[epIndex];
  const playItem = { ...item, sourceId: targetSid, playSourceId: targetSid, isLive: Boolean(item.isLive || targetEp?.isLive) };
  if (targetEp?.isAudio || item.isAudio) {
    pushRoute({ name: 'audio', params: { item: playItem, episodes, episodeIndex: epIndex, forceStart: true } });
    return;
  }
  const dur = Number(item.durationSec || 0);
  const pos = Number(item.positionSec || 0);
  const resumePositionSec = (!playItem.isLive && pos > 3 && !(dur > 60 && pos >= dur - 15)) ? pos : 0;
  pushRoute({
    name: 'player',
    params: { item: playItem, lines, lineIndex, episodes, episodeIndex: epIndex, resumePositionSec, fromHistory: true }
  });
}

export async function renderFavorites(root) {
  const seg = state.favSegment || 'favorites';
  const useSidebar = (state.settings.navLayout || 'sidebar') !== 'bottom';

  let downloads = [];
  if (seg === 'downloads') {
    dlRootRef = root;
    ensureDownloadProgressListener();
    try { downloads = (await callHost('downloads.list')) || []; } catch { }
    dlCache = downloads;
  }

  const filterList = (arr) => {
    let out = arr;
    if (favFilter === 'video') out = out.filter(isVideoMedia);
    else if (favFilter === 'live') out = out.filter(isLiveMedia);
    else if (favFilter === 'audio') out = out.filter(isAudioMedia);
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
        if (dlFilter === 'downloading') return d.status === 'downloading' || d.status === 'queued';
        if (dlFilter === 'completed') return d.status === 'completed';
        return d.status === 'paused' || d.status === 'failed' || d.status === 'cancelled';
      })
    : [];

  const pageTitle = seg === 'history' ? '历史记录' : (seg === 'downloads' ? '离线下载' : '我的收藏');

  let filterBar = '';
  if (seg === 'favorites' || seg === 'history') {
    const all = seg === 'favorites' ? state.favorites : state.history;
    const videoCnt = all.filter(isVideoMedia).length;
    const liveCnt = all.filter(isLiveMedia).length;
    const audioCnt = all.filter(isAudioMedia).length;
    const chips = [
      ['video', '影视', videoCnt],
      ['live', '直播', liveCnt]
    ];
    if (audioCnt > 0 || favFilter === 'audio') chips.push(['audio', '音频', audioCnt]);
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
    const activeCnt = downloads.filter(d => d.status === 'downloading' || d.status === 'queued').length;
    const failedCnt = downloads.filter(d => d.status === 'failed' || d.status === 'cancelled').length;
    const stoppedCnt = downloads.filter(d => d.status === 'paused' || d.status === 'failed' || d.status === 'cancelled').length;
    const totalSpeed = downloads.reduce((s, d) => s + (d.status === 'downloading' ? (d.speedBytesPerSec || 0) : 0), 0);
    const totalBytes = downloads.reduce((s, d) => s + (d.receivedBytes || 0), 0);
    const chips = [
      ['all', '全部', downloads.length],
      ['downloading', '进行中', activeCnt],
      ['completed', '已完成', downloads.filter(d => d.status === 'completed').length],
      ['stopped', '暂停/失败', stoppedCnt]
    ];
    const speedTxt = totalSpeed > 0 ? ` · 实时 ${fmtSpeed(totalSpeed)}` : '';
    filterBar = `
      <div id="dl-page-anchor" class="dl-toolbar">
        <div class="dl-toolbar-row">
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${chips.map(([k, l, c]) => `<button class="chip-btn ${dlFilter === k ? 'is-active' : ''}" data-dl-flt="${k}" style="height:30px;font-size:12px;">${l} (${c})</button>`).join('')}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn-tonal-pill" id="dl-resume-all" style="height:30px;font-size:12px;">全部开始</button>
            <button class="btn-tonal-pill" id="dl-pause-all" style="height:30px;font-size:12px;">全部暂停</button>
            ${failedCnt > 0 ? `<button class="btn-tonal-pill" id="dl-retry-failed" style="height:30px;font-size:12px;color:var(--accent-primary);">重试失败 (${failedCnt})</button>` : ''}
            <button class="btn-tonal-pill" id="dl-clear-done" style="height:30px;font-size:12px;">清理已完成</button>
            <button class="btn-tonal-pill" id="dl-scan" style="height:30px;font-size:12px;">找回本地</button>
            <button class="btn-tonal-pill" id="dl-open-dir" style="height:30px;font-size:12px;">打开目录</button>
          </div>
        </div>
        <div class="dl-summary-bar">
          <span id="dl-summary-text">共 ${downloads.length} 个任务 · 进行中 ${activeCnt} 个${speedTxt} · 已占用 ${fmtBytes(totalBytes)}</span>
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
    const isLiveItem = isLiveMedia(item);
    const isAudioItem = isAudioMedia(item);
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
      <div class="poster-card ${isAudioItem ? 'is-square' : ''} ${isLiveItem ? 'is-live-wide' : ''}" data-card-idx="${i}" style="${batchMode && checked ? 'outline:2px solid var(--accent-primary);border-radius:14px;' : ''}">
        <div class="poster-thumb">
          ${buildFavThumbHtml(item)}
          ${batchMode ? `<div style="position:absolute;top:8px;right:8px;width:22px;height:22px;border-radius:50%;background:${checked ? 'var(--accent-primary)' : 'rgba(0,0,0,0.65)'};color:${checked ? '#000' : '#fff'};display:grid;place-items:center;font-size:12px;font-weight:700;">${checked ? '✓' : ''}</div>` : `
            <div class="card-hover-actions">
              <button class="card-hover-btn" data-open-detail="${i}" title="查看详情">详情</button>
              <button class="card-hover-btn is-del" data-del-item="${i}" title="删除记录">✕</button>
            </div>
          `}
        </div>
        <div class="poster-title" title="${escapeAttr(item.title)}">${escapeHtml(item.title)}</div>
        ${sub ? `<div class="poster-sub">${escapeHtml(sub)}</div>` : ''}
        ${progHtml}
      </div>
    `;
  };

  let bodyHtml = '';
  if (seg === 'downloads') {
    if (dlFiltered.length > 0) {
      const seriesMap = new Map();
      for (const d of dlFiltered) {
        const sk = getSeriesKey(d);
        if (!seriesMap.has(sk)) seriesMap.set(sk, []);
        seriesMap.get(sk).push(d);
      }

      const renderSingleDlRow = (d, epLabel) => {
        const pct = getDownloadPct(d);
        const sp = d.status === 'downloading' ? fmtSpeed(d.speedBytesPerSec) : '';
        const meta = `${getDownloadStatusText(d)} · ${fmtBytes(d.receivedBytes)}${sp ? ' · ' + sp : ''}${d.error ? ' · ' + d.error : ''}`;
        const canPause = d.status === 'downloading' || d.status === 'queued';
        const canResume = d.status === 'paused' || d.status === 'failed' || d.status === 'cancelled';
        return `
          <div class="dl-ep-row ${d.status === 'completed' ? 'is-playable' : ''}" data-dl-id="${escapeAttr(d.id)}" data-play-dl="${escapeAttr(d.id)}">
            <div class="dl-ep-main">
              <div class="dl-ep-title">${escapeHtml(epLabel)}</div>
              <div class="dl-progress-track"><div class="dl-progress-fill ${d.status === 'completed' ? 'is-done' : ''}" style="width:${pct}%"></div></div>
              <div class="dl-row-meta">${escapeHtml(meta)}</div>
            </div>
            <div class="dl-row-actions">
              ${canPause ? `<button class="btn-tonal-pill" data-pause-dl="${escapeAttr(d.id)}" style="height:28px;padding:0 10px;font-size:12px;">暂停</button>` : ''}
              ${canResume ? `<button class="btn-tonal-pill" data-resume-dl="${escapeAttr(d.id)}" style="height:28px;padding:0 10px;font-size:12px;">${d.status === 'paused' ? '继续' : '重试'}</button>` : ''}
              ${d.status === 'completed' ? `<button class="btn-tonal-pill" data-play-btn-dl="${escapeAttr(d.id)}" style="height:28px;padding:0 10px;font-size:12px;color:var(--accent-primary);">播放</button>` : ''}
              <button class="btn-tonal-pill" data-del-dl="${escapeAttr(d.id)}" style="height:28px;padding:0 10px;font-size:12px;color:var(--accent-danger);">删除</button>
            </div>
          </div>
        `;
      };

      const blocks = [...seriesMap.entries()].map(([sk, items]) => {
        if (items.length === 1) {
          const d = items[0];
          const pct = getDownloadPct(d);
          const sp = d.status === 'downloading' ? fmtSpeed(d.speedBytesPerSec) : '';
          const meta = `${getDownloadStatusText(d)} · ${fmtBytes(d.receivedBytes)}${sp ? ' · ' + sp : ''}${d.error ? ' · ' + d.error : ''}`;
          const canPause = d.status === 'downloading' || d.status === 'queued';
          const canResume = d.status === 'paused' || d.status === 'failed' || d.status === 'cancelled';
          return `
            <div class="dl-series-card dl-single-card" data-dl-id="${escapeAttr(d.id)}" data-play-dl="${escapeAttr(d.id)}">
              <div class="dl-series-head">
                <div class="dl-poster-thumb">${d.poster ? `<img src="${escapeAttr(d.poster)}" alt="" loading="lazy" />` : '<span>↓</span>'}</div>
                <div class="dl-series-info">
                  <div class="dl-series-title">${escapeHtml(d.title)}</div>
                  <div class="dl-progress-track"><div class="dl-progress-fill ${d.status === 'completed' ? 'is-done' : ''}" style="width:${pct}%"></div></div>
                  <div class="dl-row-meta">${escapeHtml(meta)}</div>
                </div>
                <div class="dl-row-actions">
                  ${canPause ? `<button class="btn-tonal-pill" data-pause-dl="${escapeAttr(d.id)}" style="height:28px;padding:0 10px;font-size:12px;">暂停</button>` : ''}
                  ${canResume ? `<button class="btn-tonal-pill" data-resume-dl="${escapeAttr(d.id)}" style="height:28px;padding:0 10px;font-size:12px;">${d.status === 'paused' ? '继续' : '重试'}</button>` : ''}
                  ${d.status === 'completed' ? `<button class="btn-tonal-pill" data-play-btn-dl="${escapeAttr(d.id)}" style="height:28px;padding:0 10px;font-size:12px;color:var(--accent-primary);">播放</button>` : ''}
                  <button class="btn-tonal-pill" data-del-dl="${escapeAttr(d.id)}" style="height:28px;padding:0 10px;font-size:12px;color:var(--accent-danger);">删除</button>
                </div>
              </div>
            </div>
          `;
        }

        const hasActive = items.some(x => x.status === 'downloading' || x.status === 'queued');
        if (hasActive && !collapsedByUser.has(sk)) expandedSeries.add(sk);
        const isOpen = expandedSeries.has(sk);
        const doneCount = items.filter(x => x.status === 'completed').length;
        const avgPct = Math.round(items.reduce((s, x) => s + getDownloadPct(x), 0) / items.length);
        const groupBytes = items.reduce((s, x) => s + (x.receivedBytes || 0), 0);
        const groupSpeed = items.reduce((s, x) => s + (x.status === 'downloading' ? (x.speedBytesPerSec || 0) : 0), 0);
        const poster = items.find(x => x.poster)?.poster || '';
        const hasPausable = items.some(x => x.status === 'downloading' || x.status === 'queued');
        const hasResumable = items.some(x => x.status === 'paused' || x.status === 'failed' || x.status === 'cancelled');

        const sortedItems = [...items].sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));

        return `
          <div class="dl-series-card">
            <div class="dl-series-head" data-toggle-series="${escapeAttr(sk)}">
              <div class="dl-poster-thumb">${poster ? `<img src="${escapeAttr(poster)}" alt="" loading="lazy" />` : '<span>剧</span>'}</div>
              <div class="dl-series-info">
                <div class="dl-series-title">${escapeHtml(sk)} <span class="dl-series-count">已完成 ${doneCount}/${items.length} 集</span></div>
                <div class="dl-progress-track"><div class="dl-progress-fill ${doneCount === items.length ? 'is-done' : ''}" style="width:${avgPct}%"></div></div>
                <div class="dl-row-meta">共 ${fmtBytes(groupBytes)}${groupSpeed > 0 ? ' · ' + fmtSpeed(groupSpeed) : ''}</div>
              </div>
              <div class="dl-row-actions">
                ${hasPausable ? `<button class="btn-tonal-pill" data-series-pause="${escapeAttr(sk)}" style="height:28px;padding:0 10px;font-size:12px;">全部暂停</button>` : ''}
                ${hasResumable ? `<button class="btn-tonal-pill" data-series-resume="${escapeAttr(sk)}" style="height:28px;padding:0 10px;font-size:12px;">全部继续</button>` : ''}
                <button class="btn-tonal-pill" data-series-del="${escapeAttr(sk)}" style="height:28px;padding:0 10px;font-size:12px;color:var(--accent-danger);">删整组</button>
                <button class="btn-tonal-pill" data-toggle-series="${escapeAttr(sk)}" style="height:28px;padding:0 10px;font-size:12px;">${isOpen ? '收起 ▴' : '展开 ▾'}</button>
              </div>
            </div>
            ${isOpen ? `<div class="dl-series-body">${sortedItems.map(d => renderSingleDlRow(d, getEpisodeName(d, sk))).join('')}</div>` : ''}
          </div>
        `;
      });

      bodyHtml = `<div class="dl-list-wrap">${blocks.join('')}</div>`;
    } else {
      bodyHtml = renderEmpty('暂无下载任务', '在影片或播客详情页点击“下载”，即可离线观看与收听');
    }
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
      const isLiveItem = isLiveMedia(item);
      const isAudioItem = isAudioMedia(item);
      return `
        <div class="poster-card ${isAudioItem ? 'is-square' : ''} ${isLiveItem ? 'is-live-wide' : ''}" data-card-idx="${i}" style="${batchMode && checked ? 'outline:2px solid var(--accent-primary);border-radius:14px;' : ''}">
          <div class="poster-thumb">
            ${buildFavThumbHtml(item)}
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
        <div style="position:relative;display:inline-flex;">
          <button class="circle-icon-btn" id="fav-more-btn" title="更多操作" aria-label="更多操作">
            <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>
          </button>
          ${moreMenuOpen ? `<div class="detail-more-menu" id="fav-more-menu" style="position:absolute;top:calc(100% + 8px);right:0;left:auto;z-index:80;">${moreItemsHtml}</div>` : ''}
        </div>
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
  root.querySelector('#dl-pause-all')?.addEventListener('click', async () => {
    const targets = downloads.filter(x => x.status === 'downloading' || x.status === 'queued');
    for (const d of targets) await callHost('downloads.pause', { id: d.id });
    if (targets.length > 0) showToast(`已暂停 ${targets.length} 个任务`);
    renderFavorites(root);
  });
  root.querySelector('#dl-resume-all')?.addEventListener('click', async () => {
    const targets = downloads.filter(x => x.status === 'paused' || x.status === 'failed' || x.status === 'cancelled');
    for (const d of targets) await callHost('downloads.resume', { id: d.id });
    if (targets.length > 0) showToast(`已重新加入 ${targets.length} 个任务`);
    renderFavorites(root);
  });
  root.querySelector('#dl-retry-failed')?.addEventListener('click', async () => {
    const targets = downloads.filter(x => x.status === 'failed' || x.status === 'cancelled');
    for (const d of targets) await callHost('downloads.resume', { id: d.id });
    if (targets.length > 0) showToast(`已重试 ${targets.length} 个失败任务`);
    renderFavorites(root);
  });
  root.querySelector('#dl-clear-done')?.addEventListener('click', async () => {
    if (!downloads.some(x => x.status === 'completed')) return showToast('没有已完成的记录');
    if (await showConfirmDialog({ title: '清空下载记录', message: '确定清空所有已完成的下载记录？（不会删除本地视频文件）', confirmText: '清空', danger: true })) {
      await callHost('downloads.clearCompleted');
      showToast('已清空已完成记录');
      renderFavorites(root);
    }
  });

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
    if (item) pushRoute({ name: 'detail', params: { item: seg === 'history' ? resolveDetailTargetFromHistory(item) : item } });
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

  root.querySelectorAll('[data-toggle-series]').forEach(el => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('button') && !e.target.closest('[data-toggle-series]')?.matches('button')) return;
      e.stopPropagation();
      const sk = el.dataset.toggleSeries;
      if (expandedSeries.has(sk)) {
        expandedSeries.delete(sk);
        collapsedByUser.add(sk);
      } else {
        expandedSeries.add(sk);
        collapsedByUser.delete(sk);
      }
      renderFavorites(root);
    });
  });

  root.querySelectorAll('[data-series-pause]').forEach(b => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const sk = b.dataset.seriesPause;
    const targets = downloads.filter(x => getSeriesKey(x) === sk && (x.status === 'downloading' || x.status === 'queued'));
    for (const d of targets) await callHost('downloads.pause', { id: d.id });
    renderFavorites(root);
  }));
  root.querySelectorAll('[data-series-resume]').forEach(b => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const sk = b.dataset.seriesResume;
    const targets = downloads.filter(x => getSeriesKey(x) === sk && (x.status === 'paused' || x.status === 'failed' || x.status === 'cancelled'));
    for (const d of targets) await callHost('downloads.resume', { id: d.id });
    renderFavorites(root);
  }));
  root.querySelectorAll('[data-series-del]').forEach(b => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const sk = b.dataset.seriesDel;
    const targets = downloads.filter(x => getSeriesKey(x) === sk);
    if (targets.length === 0) return;
    if (!await showConfirmDialog({ title: '删除整组下载', message: `确定删除《${sk}》全部 ${targets.length} 个任务及本地文件？`, confirmText: '删除', danger: true })) return;
    for (const d of targets) await callHost('downloads.remove', { id: d.id });
    expandedSeries.delete(sk);
    showToast(`已删除《${sk}》下载任务`);
    renderFavorites(root);
  }));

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

  const playDownloadById = (dlId) => {
    const dl = downloads.find(x => x.id === dlId);
    if (!dl || dl.status !== 'completed') return;
    const sk = getSeriesKey(dl);
    const sameSeriesDone = downloads
      .filter(x => x.status === 'completed' && getSeriesKey(x) === sk)
      .sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
    const episodes = sameSeriesDone.length > 0
      ? sameSeriesDone.map(x => ({ title: getEpisodeName(x, sk), url: x.localUrl }))
      : [{ title: dl.title, url: dl.localUrl }];
    const epIdx = Math.max(0, sameSeriesDone.findIndex(x => x.id === dl.id));
    pushRoute({
      name: 'player',
      params: { item: { id: dl.id, sourceId: 'local', title: sk || dl.title, poster: dl.poster }, episodes, episodeIndex: epIdx }
    });
  };

  root.querySelectorAll('[data-play-btn-dl]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      playDownloadById(btn.dataset.playBtnDl);
    });
  });

  root.querySelectorAll('[data-play-dl]').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      playDownloadById(row.dataset.playDl);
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

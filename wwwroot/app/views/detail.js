import { state, notify, toggleFavorite, isFavorite, findSharedProgress, pushRoute, popRoute } from '../core/state.js';
import { loadTmdbDetail, loadTmdbSeason, searchTmdb, loadArtworkCache, getCachedArtwork } from '../core/tmdb.js';
import { loadZhuixinDetail } from '../core/zhuixin.js';
import { findSourceById, loadJsSourceDetail, resolveJsSourcePlay, searchJsSource, parseVodResponse } from '../core/source-runtime.js';
import { cleanMediaTitle, scoreMatchCandidate, isLikelyTrailer } from '../core/matcher.js';
import { renderPosterCard, escapeHtml, escapeAttr } from '../components/poster-card.js';
import { openArtworkViewer } from './artwork-modal.js';
import { callHost, showToast } from '../core/bridge.js';

const findSourceCache = new Map(); // normTitle -> { ts, matches }

function fmtPos(sec) {
  const s = Math.floor(sec || 0);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function getHistoryProgress(detail) {
  const list = state.history || [];
  return list.find(h =>
    (String(h.id) === String(detail.id) && h.sourceId === detail.sourceId) ||
    (h.title && h.title === detail.title)
  ) || null;
}

function extractQualityTags(text) {
  const matches = String(text || '').match(/(4K|2160P|1080P|720P|蓝光|藍光|超清|高清|HDR|杜比|国语版?|粤语|中字|双语)/gi) || [];
  return [...new Set(matches.map(t => t.toUpperCase()))].slice(0, 2);
}

function sortSourcesBySpeed(list) {
  return [...list].sort((a, b) => {
    const aRank = a.lastCheck?.ok === true ? 0 : (!a.lastCheck ? 1 : 2);
    const bRank = b.lastCheck?.ok === true ? 0 : (!b.lastCheck ? 1 : 2);
    if (aRank !== bRank) return aRank - bRank;
    return (a.lastCheck?.ms ?? 99999) - (b.lastCheck?.ms ?? 99999);
  });
}

export async function renderDetail(root, params) {
  const baseItem = params.item;
  await loadArtworkCache();
  const cachedArt = (baseItem.sourceId !== 'tmdb' && !baseItem.isLive && !baseItem.isAudio && !baseItem.isSquare)
    ? getCachedArtwork(baseItem.title, baseItem.year || '')
    : null;
  let detail = {
    ...baseItem,
    playSourceId: baseItem.sourceId,
    backdrop: (cachedArt?.found && cachedArt.backdrop) ? cachedArt.backdrop : (baseItem.backdrop || ''),
    poster: (cachedArt?.found && cachedArt.poster) ? cachedArt.poster : (baseItem.poster || ''),
    logoUrl: baseItem.logoUrl || cachedArt?.logoUrl || '',
    tmdbRating: cachedArt?.found ? (cachedArt.rating || '') : '',
    _hasTrueBackdrop: !!(cachedArt?.found && cachedArt.backdrop) || baseItem.sourceId === 'tmdb',
    metaLine: baseItem.subtitle || '',
    overview: (baseItem.overview && baseItem.overview !== baseItem.subtitle)
      ? baseItem.overview
      : (cachedArt?.overview || cachedArt?.fallback?.overview || '正在加载详情...'),
    cast: [],
    seasons: [],
    genres: baseItem.genres?.length ? baseItem.genres : (cachedArt?.genres || cachedArt?.fallback?.genres || []),
    countries: [],
    trailers: [],
    artwork: { posters: [], backdrops: [], logos: [] },
    recommendations: [],
    lines: []
  };
  let activeLine = 0;
  let activeArtTab = 'posters';
  let activeSeason = null;
  let seasonEpisodes = [];
  let expandOverview = false;
  let reverseOrder = false;
  let loadingDetail = true;
  let autoFinding = false;
  let loadError = '';
  let moreMenuOpen = false;
  const isAlive = () => state.route?.name === 'detail' && state.route?.params?.item === baseItem;

  const draw = () => {
    const fav = isFavorite(detail);
    const hasLines = detail.lines.length > 0;
    const rawEpisodes = hasLines ? (detail.lines[activeLine]?.episodes || []) : [];
    const currentEpisodes = reverseOrder ? [...rawEpisodes].reverse() : rawEpisodes;
    const hist = getHistoryProgress(detail);
    const sharedHist = !hist ? findSharedProgress(detail.title, detail.playSourceId || detail.sourceId) : null;
    const isSquare = !!(detail.isSquare || detail.isAudio);
    const heroBannerUrl = detail.backdrop || detail.poster || '';

    const artTabs = [
      { id: 'posters', label: `海报 · ${detail.artwork.posters.length}`, count: detail.artwork.posters.length },
      { id: 'backdrops', label: `背景 · ${detail.artwork.backdrops.length}`, count: detail.artwork.backdrops.length },
      { id: 'logos', label: `标志 · ${detail.artwork.logos.length}`, count: detail.artwork.logos.length }
    ].filter(t => t.count > 0);
    const artList = detail.artwork[activeArtTab] || [];
    const hasArt = artTabs.length > 0 || !!detail.poster || !!detail.backdrop;

    const srcId = detail.playSourceId || detail.sourceId;
    const srcObj = findSourceById(srcId);
    const srcName = detail.playSourceName || (srcObj ? (srcObj.customName || srcObj.name) : srcId);

    const infoCells = [
      detail.originalTitle && detail.originalTitle !== detail.title ? { label: '原名', val: detail.originalTitle } : null,
      detail.director ? { label: '导演 / 主创', val: detail.director } : null,
      detail.releaseDate ? { label: '上映 / 首播', val: detail.releaseDate } : null,
      detail.runtime ? { label: '片长', val: detail.runtime } : null,
      detail.countries?.length ? { label: '国家 / 地区', val: detail.countries.join(' / ') } : null,
      detail.status ? { label: '状态', val: detail.status } : null,
      detail.seasonCount ? { label: '季 / 集数', val: `${detail.seasonCount} 季 · ${detail.episodeCount || '-'} 集` } : null
    ].filter(Boolean);

    const mainPlayText = hasLines
      ? (hist && hist.episodeTitle ? `继续播放 · ${hist.episodeTitle}` : '立即播放')
      : (autoFinding ? '正在匹配片源...' : '查找片源');

    root.innerHTML = `
      <div class="detail-topbar">
        <div class="detail-topbar-left">
          <button class="circle-icon-btn" id="detail-back" aria-label="返回">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <span class="detail-topbar-title">${escapeHtml(detail.title)}</span>
        </div>
        <button class="circle-icon-btn" id="detail-more" title="更多操作" aria-label="更多">
          <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>
        </button>
      </div>

      ${moreMenuOpen ? `
        <div class="detail-more-menu" id="detail-more-menu">
          <button class="detail-more-item" data-more-act="find">查找 / 切换片源</button>
          ${hasArt ? `<button class="detail-more-item" data-more-act="art">查看海报 / 艺术图</button>` : ''}
          <button class="detail-more-item" data-more-act="copy">复制影片名称</button>
          ${detail.externalUrl ? `<button class="detail-more-item" data-more-act="ext">打开原始网页</button>` : ''}
          <button class="detail-more-item" data-more-act="refresh">刷新详情</button>
        </div>
      ` : ''}

      <section class="detail-hero-banner">
        ${heroBannerUrl ? `
          <div class="detail-backdrop-banner ${(!detail._hasTrueBackdrop && (!detail.backdrop || detail.backdrop === detail.poster)) ? 'is-poster-fallback' : ''}">
            <img src="${escapeAttr(heroBannerUrl)}" data-orig-src="${escapeAttr(heroBannerUrl)}" referrerpolicy="no-referrer" alt="" onload="if(this.naturalWidth&&this.naturalHeight&&this.naturalWidth<this.naturalHeight*1.15){this.parentElement?.classList.add('is-poster-fallback');}" onerror="window.__mhtImgError && window.__mhtImgError(this)" />
          </div>
        ` : ''}
        <div class="detail-hero-inner">
          ${detail.poster
            ? `<img id="detail-poster-zoom" class="detail-hero-poster ${isSquare ? 'is-square' : ''}" src="${escapeAttr(detail.poster)}" data-orig-src="${escapeAttr(detail.poster)}" referrerpolicy="no-referrer" alt="" onerror="window.__mhtImgError && window.__mhtImgError(this)" />`
            : `<div class="detail-hero-poster ${isSquare ? 'is-square' : ''}"></div>`}
          <div class="detail-hero-body">
            <h1 class="detail-hero-title">${escapeHtml(detail.title)}</h1>
            ${detail.tagline ? `<div class="detail-tagline">${escapeHtml(detail.tagline)}</div>` : ''}
            <div class="detail-badges">
              ${detail.tmdbRating || (detail.sourceId === 'tmdb' && detail.rating)
                ? `<span class="pill-tag pill-tag-gold">TMDB ${escapeHtml(detail.tmdbRating || detail.rating)}</span>`
                : ''}
              ${detail.sourceId !== 'tmdb' && detail.rating ? `<span class="pill-tag pill-tag-gold">★ ${escapeHtml(detail.rating)}</span>` : ''}
              ${detail.metaLine ? `<span class="pill-tag">${escapeHtml(detail.metaLine)}</span>` : ''}
              ${detail.genres?.length ? `<span class="pill-tag">${escapeHtml(detail.genres.slice(0, 3).join(' / '))}</span>` : ''}
              ${srcId !== 'tmdb' ? `<span class="pill-tag">片源：${escapeHtml(srcName)}</span>` : ''}
            </div>
            <div class="detail-hero-actions">
              <button class="btn-primary-pill" id="detail-play-btn">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
                <span>${escapeHtml(mainPlayText)}</span>
              </button>
              <button class="btn-tonal-pill" id="detail-fav-btn">
                <span>${fav ? '♥' : '♡'}</span>
                <span>${fav ? '已收藏' : '收藏'}</span>
              </button>
              ${hasLines ? `<button class="btn-tonal-pill" id="detail-find-btn">换片源</button>` : ''}
              ${hasLines && !detail.isLive ? `<button class="btn-tonal-pill" id="detail-dl-btn">↓ 下载</button>` : ''}
              ${detail.trailers?.length > 0 ? `<button class="btn-tonal-pill" id="detail-trailer-btn">预告片</button>` : ''}
            </div>
            ${sharedHist ? `
              <div style="margin-top:8px;padding:7px 12px;border-radius:10px;background:rgba(180,197,255,0.12);font-size:12px;color:var(--accent-primary);display:inline-flex;align-items:center;gap:12px;width:fit-content;">
                <span>其他片源看到 ${escapeHtml(sharedHist.episodeTitle || '第1集')}${sharedHist.positionSec > 0 ? ' · ' + fmtPos(sharedHist.positionSec) : ''}</span>
                ${hasLines ? `<button id="detail-shared-resume" style="background:none;border:none;color:var(--accent-primary);font-weight:700;cursor:pointer;font-size:12px;">续播 ›</button>` : ''}
              </div>
            ` : ''}
          </div>
        </div>
      </section>

      <div class="detail-body">
        ${loadingDetail && !hasLines ? `<div class="detail-card"><div style="color:var(--text-secondary);font-size:13px;">正在读取详情与选集...</div></div>` : ''}
        ${!loadingDetail && loadError && !hasLines ? `<div class="detail-card" style="background:rgba(242,109,109,0.12);border-color:rgba(242,109,109,0.25);"><div style="color:var(--accent-danger);font-size:13px;display:flex;align-items:center;justify-content:space-between;gap:10px;"><span>详情加载失败：${escapeHtml(loadError)}</span><button class="chip-btn" id="detail-retry-load" style="height:28px;font-size:12px;">重试</button></div></div>` : ''}
        ${hasLines ? `
          <section class="detail-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="color:var(--text-secondary);font-size:13px;font-weight:600;">${escapeHtml(srcName)} · 线路</span>
                ${detail.lines.map((l, idx) => `
                  <button class="chip-btn ${idx === activeLine ? 'is-active' : ''}" data-line-idx="${idx}" style="height:30px;padding:0 12px;font-size:12px;">${escapeHtml(l.name)}</button>
                `).join('')}
              </div>
              ${rawEpisodes.length > 1
                ? `<button class="chip-btn" id="detail-sort-ep" style="height:28px;font-size:12px;">${reverseOrder ? '倒序 ▾' : '正序 ▴'}</button>`
                : `<span style="font-size:12px;color:var(--text-muted);">共 ${rawEpisodes.length} 个可播放版本</span>`}
            </div>
            <div class="episode-grid" style="margin-top:14px;">
              ${currentEpisodes.map((ep, idx) => {
                const origIdx = reverseOrder ? (rawEpisodes.length - 1 - idx) : idx;
                const isCurrent = hist && hist.episodeTitle && hist.episodeTitle === ep.title;
                return `<button class="episode-chip ${isCurrent ? 'is-active' : ''}" data-ep-idx="${origIdx}">${escapeHtml(ep.title)}</button>`;
              }).join('')}
            </div>
          </section>
        ` : ''}

        <div class="${infoCells.length > 0 ? 'detail-overview-grid' : ''}">
          <section class="detail-card">
            <h2 class="detail-section-title">剧情简介</h2>
            <p id="detail-overview-text" style="color:var(--text-secondary);font-size:13.5px;line-height:1.7;${expandOverview ? '' : 'display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;'}">${escapeHtml(detail.overview)}</p>
            <button id="toggle-overview" class="detail-overview-toggle ${expandOverview ? 'is-expanded' : ''}" style="display:${expandOverview ? 'inline-flex' : 'none'};">
              <span>${expandOverview ? '收起简介' : '展开简介'}</span>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"/></svg>
            </button>
          </section>
          ${infoCells.length > 0 ? `
            <section class="detail-card">
              <h2 class="detail-section-title">影片信息</h2>
              <div class="detail-info-grid-compact">
                ${infoCells.map(c => `
                  <div style="min-width:0;">
                    <div class="detail-info-label">${escapeHtml(c.label)}</div>
                    <div class="detail-info-val" title="${escapeAttr(c.val)}">${escapeHtml(c.val)}</div>
                  </div>
                `).join('')}
              </div>
            </section>
          ` : ''}
        </div>

        ${detail.seasons.length > 0 ? `
          <section class="detail-card">
            <h2 class="detail-section-title">剧集分季</h2>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
              ${detail.seasons.map(s => `<button class="chip-btn ${activeSeason === s.seasonNumber ? 'is-active' : ''}" data-season-num="${s.seasonNumber}" style="height:32px;">${escapeHtml(s.name)}</button>`).join('')}
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;max-height:320px;overflow-y:auto;">
              ${seasonEpisodes.map(ep => `
                <div style="display:flex;gap:12px;padding:10px;border-radius:12px;background:var(--bg-surface);">
                  ${ep.still ? `<img src="${escapeAttr(ep.still)}" referrerpolicy="no-referrer" style="width:128px;height:72px;border-radius:8px;object-fit:cover;flex:0 0 auto;" onerror="this.style.display='none'" />` : ''}
                  <div style="min-width:0;flex:1;">
                    <div style="font-size:13.5px;font-weight:700;">${ep.episodeNumber}. ${escapeHtml(ep.name)}</div>
                    <div style="font-size:11.5px;color:var(--text-muted);margin:2px 0;">${escapeHtml(ep.airDate)}</div>
                    <div style="font-size:12px;color:var(--text-secondary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${escapeHtml(ep.overview)}</div>
                  </div>
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}

        ${detail.cast.length > 0 ? `
          <section class="detail-section" style="margin-bottom:0;">
            <div class="detail-section-head">
              <h2 class="detail-section-title">演员阵容</h2>
              <div class="detail-scroll-nav">
                <button class="detail-scroll-btn" data-scroll-target="cast" data-scroll-dir="-1" aria-label="向左滚动">‹</button>
                <button class="detail-scroll-btn" data-scroll-target="cast" data-scroll-dir="1" aria-label="向右滚动">›</button>
              </div>
            </div>
            <div class="cast-track" id="detail-track-cast">
              ${detail.cast.map(c => `
                <div class="cast-item" data-search-cast="${escapeAttr(c.name)}">
                  ${c.avatar
                    ? `<img class="cast-avatar" src="${escapeAttr(c.avatar)}" data-orig-src="${escapeAttr(c.avatar)}" referrerpolicy="no-referrer" alt="" onerror="if(window.__mhtImgError&&this.dataset.proxied!=='1'){window.__mhtImgError(this);return;}this.style.display='none';this.nextElementSibling.style.display='grid';" /><div class="cast-avatar-fallback" style="display:none;">${escapeHtml((c.name || '?').slice(0, 1))}</div>`
                    : `<div class="cast-avatar-fallback">${escapeHtml((c.name || '?').slice(0, 1))}</div>`}
                  <div class="cast-name" title="${escapeAttr(c.name)}">${escapeHtml(c.name)}</div>
                  <div class="cast-role" title="${escapeAttr(c.role)}">${escapeHtml(c.role)}</div>
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}

        ${artTabs.length > 0 ? `
          <section class="detail-section" style="margin-bottom:0;">
            <div class="detail-section-head">
              <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                <h2 class="detail-section-title">艺术图</h2>
                <div style="display:flex;gap:8px;">
                  ${artTabs.map(t => `<button class="chip-btn ${t.id === activeArtTab ? 'is-active' : ''}" data-art-tab="${t.id}" style="height:28px;font-size:12px;">${t.label}</button>`).join('')}
                </div>
              </div>
              <div class="detail-scroll-nav">
                <button class="detail-scroll-btn" data-scroll-target="art" data-scroll-dir="-1" aria-label="向左滚动">‹</button>
                <button class="detail-scroll-btn" data-scroll-target="art" data-scroll-dir="1" aria-label="向右滚动">›</button>
              </div>
            </div>
            <div class="rail-track" id="detail-track-art">
              ${artList.slice(0, 12).map((url, idx) => `
                <div style="flex:0 0 ${activeArtTab === 'posters' ? '132px' : '220px'};height:184px;border-radius:12px;overflow:hidden;background:var(--bg-surface);cursor:pointer;" data-open-art="${idx}">
                  <img src="${escapeAttr(url)}" data-orig-src="${escapeAttr(url)}" referrerpolicy="no-referrer" style="width:100%;height:100%;object-fit:cover;" onerror="if(window.__mhtImgError&&this.dataset.proxied!=='1'){window.__mhtImgError(this);return;}this.parentElement.style.display='none'" />
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}

        ${detail.recommendations.length > 0 ? `
          <section class="detail-section" style="margin-bottom:0;">
            <div class="detail-section-head">
              <h2 class="detail-section-title">你可能也喜欢</h2>
              <div class="detail-scroll-nav">
                <button class="detail-scroll-btn" data-scroll-target="rec" data-scroll-dir="-1" aria-label="向左滚动">‹</button>
                <button class="detail-scroll-btn" data-scroll-target="rec" data-scroll-dir="1" aria-label="向右滚动">›</button>
              </div>
            </div>
            <div class="rail-track" id="detail-track-rec">
              ${detail.recommendations.map((rec, i) => renderPosterCard(rec, i)).join('')}
            </div>
          </section>
        ` : ''}
      </div>
    `;

    root.querySelector('#detail-back')?.addEventListener('click', () => popRoute());
    root.querySelector('#detail-retry-load')?.addEventListener('click', () => renderDetail(root, params));
    root.querySelector('#detail-more')?.addEventListener('click', (e) => {
      e.stopPropagation();
      moreMenuOpen = !moreMenuOpen;
      draw();
    });
    if (moreMenuOpen) {
      root.querySelectorAll('[data-more-act]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const act = btn.dataset.moreAct;
          moreMenuOpen = false;
          draw();
          if (act === 'find') openFindSourcesModal(detail, applyMountedSource);
          else if (act === 'art') {
            const fallbackArt = {
              posters: detail.artwork.posters.length ? detail.artwork.posters : (detail.poster ? [detail.poster] : []),
              backdrops: detail.artwork.backdrops.length ? detail.artwork.backdrops : (detail.backdrop ? [detail.backdrop] : []),
              logos: detail.artwork.logos
            };
            openArtworkViewer(detail.title, fallbackArt, fallbackArt.posters.length ? 'posters' : 'backdrops');
          } else if (act === 'copy') {
            try { await navigator.clipboard.writeText(detail.title); showToast('已复制影片名称'); } catch { showToast(detail.title); }
          } else if (act === 'ext' && detail.externalUrl) {
            callHost('system.openExternal', { url: detail.externalUrl });
          } else if (act === 'refresh') {
            renderDetail(root, params);
            showToast('正在刷新详情');
          }
        });
      });
      const closeMore = (e) => {
        if (!e.target.closest('#detail-more-menu') && !e.target.closest('#detail-more')) {
          moreMenuOpen = false;
          document.removeEventListener('click', closeMore);
          if (state.route?.name === 'detail') draw();
        }
      };
      setTimeout(() => document.addEventListener('click', closeMore, { once: true }), 0);
    }

    root.querySelector('#detail-poster-zoom')?.addEventListener('click', () => {
      const fallbackArt = {
        posters: detail.artwork.posters.length ? detail.artwork.posters : (detail.poster ? [detail.poster] : []),
        backdrops: detail.artwork.backdrops.length ? detail.artwork.backdrops : (detail.backdrop ? [detail.backdrop] : []),
        logos: detail.artwork.logos
      };
      if (fallbackArt.posters.length || fallbackArt.backdrops.length) {
        openArtworkViewer(detail.title, fallbackArt, 'posters');
      }
    });

    root.querySelector('#toggle-overview')?.addEventListener('click', () => { expandOverview = !expandOverview; draw(); });
    if (!expandOverview) {
      requestAnimationFrame(() => {
        const descEl = root.querySelector('#detail-overview-text');
        const btnEl = root.querySelector('#toggle-overview');
        if (descEl && btnEl && descEl.scrollHeight > descEl.clientHeight + 2) {
          btnEl.style.display = 'inline-flex';
        }
      });
    }
    root.querySelector('#detail-sort-ep')?.addEventListener('click', () => { reverseOrder = !reverseOrder; draw(); });

    root.querySelector('#detail-fav-btn')?.addEventListener('click', async () => {
      const added = await toggleFavorite(detail);
      showToast(added ? '已加入收藏' : '已取消收藏');
      draw();
    });

    root.querySelector('#detail-play-btn')?.addEventListener('click', () => {
      if (hasLines && rawEpisodes.length > 0) {
        const resumeIdx = hist?.episodeTitle ? rawEpisodes.findIndex(e => e.title === hist.episodeTitle) : -1;
        playEpisode(resumeIdx >= 0 ? resumeIdx : 0, hist?.positionSec || 0);
      } else {
        openFindSourcesModal(detail, applyMountedSource);
      }
    });

    root.querySelector('#detail-find-btn')?.addEventListener('click', () => openFindSourcesModal(detail, applyMountedSource));
    root.querySelector('#detail-shared-resume')?.addEventListener('click', () => {
      if (!hasLines || !sharedHist) return;
      const idx = sharedHist.episodeTitle ? rawEpisodes.findIndex(e => e.title === sharedHist.episodeTitle) : 0;
      playEpisode(idx >= 0 ? idx : 0, sharedHist.positionSec || 0);
    });

    root.querySelector('#detail-trailer-btn')?.addEventListener('click', () => {
      const tr = detail.trailers[0];
      if (tr?.url) callHost('system.openExternal', { url: tr.url });
    });

    root.querySelector('#detail-dl-btn')?.addEventListener('click', async () => {
      if (rawEpisodes.length <= 1) {
        await enqueueEpisodeDownload(detail, rawEpisodes[0]);
      } else {
        openBatchDownloadModal(detail, rawEpisodes);
      }
    });

    root.querySelectorAll('[data-line-idx]').forEach(btn => {
      btn.addEventListener('click', () => { activeLine = Number(btn.dataset.lineIdx); draw(); });
    });
    root.querySelectorAll('[data-ep-idx]').forEach(btn => {
      btn.addEventListener('click', () => playEpisode(Number(btn.dataset.epIdx)));
    });
    root.querySelectorAll('[data-season-num]').forEach(btn => {
      btn.addEventListener('click', async () => {
        activeSeason = Number(btn.dataset.seasonNum);
        const tmdbId = detail.tmdbId || (detail.sourceId === 'tmdb' ? detail.id : '');
        if (tmdbId) {
          seasonEpisodes = await loadTmdbSeason(tmdbId, activeSeason).catch(() => []);
          draw();
        }
      });
    });
    root.querySelectorAll('[data-art-tab]').forEach(btn => {
      btn.addEventListener('click', () => { activeArtTab = btn.dataset.artTab; draw(); });
    });
    root.querySelectorAll('[data-open-art]').forEach(el => {
      el.addEventListener('click', () => openArtworkViewer(detail.title, detail.artwork, activeArtTab));
    });
    root.querySelectorAll('[data-search-cast]').forEach(el => {
      el.addEventListener('click', () => {
        const actor = el.dataset.searchCast;
        if (actor) pushRoute({ name: 'search', params: { initialQuery: actor } });
      });
    });
    root.querySelectorAll('.poster-card').forEach(el => {
      el.addEventListener('click', () => {
        const rec = detail.recommendations[Number(el.dataset.cardIdx)];
        if (rec) pushRoute({ name: 'detail', params: { item: rec } });
      });
    });
    root.querySelectorAll('[data-scroll-target]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = root.querySelector(`#detail-track-${btn.dataset.scrollTarget}`);
        const dir = Number(btn.dataset.scrollDir || 1);
        target?.scrollBy({ left: dir * 360, behavior: 'smooth' });
      });
    });
    root.querySelectorAll('.detail-body .cast-track, .detail-body .rail-track').forEach(track => {
      track.addEventListener('wheel', (e) => {
        if (e.shiftKey && Math.abs(e.deltaY) > 0) {
          e.preventDefault();
          track.scrollLeft += e.deltaY;
        }
      }, { passive: false });
    });
  };

  function applyMountedSource(mounted, silent = false) {
    detail.lines = mounted.lines || [];
    detail.playSourceId = mounted.sourceId;
    detail.playSourceName = mounted.sourceName;
    activeLine = 0;
    reverseOrder = false;
    draw();
    if (!silent) showToast(`已挂载「${mounted.sourceName}」· ${detail.lines.length} 条线路`);
  }

  async function autoFindBestSource() {
    if (detail.lines.length > 0 || detail.isLive || detail.isAudio || detail.isSquare) return;
    if (!isAlive()) return;

    const cacheKey = cleanMediaTitle(detail.title).toLowerCase();
    const cached = findSourceCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 10 * 60 * 1000 && cached.matches?.length > 0) {
      const sorted = [...cached.matches]
        .filter(m => !isLikelyTrailer(m.title))
        .sort((a, b) => b.score - a.score || a.latencyMs - b.latencyMs);
      for (const m of sorted.slice(0, 3)) {
        if (!isAlive() || detail.lines.length > 0) return;
        if (m.lines?.length > 0) {
          applyMountedSource({ sourceId: m.sourceId, sourceName: m.sourceName, lines: m.lines }, true);
          return;
        }
        if (m.kind === 'js') {
          try {
            const d = await Promise.race([
              loadJsSourceDetail(m.jsSrc, m.item),
              new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000))
            ]);
            if (d?.lines?.length > 0 && isAlive() && detail.lines.length === 0) {
              m.lines = d.lines;
              applyMountedSource({ sourceId: m.sourceId, sourceName: m.sourceName, lines: d.lines }, true);
              return;
            }
          } catch { }
        }
      }
      return;
    }

    const allJsSources = state.sources.js.filter(s => s.enabled !== false && s.category !== 'live');
    const healthyJs = allJsSources.filter(s => s.lastCheck?.ok !== false);
    const jsSources = sortSourcesBySpeed(healthyJs.length > 0 ? healthyJs : allJsSources);
    const vodSources = state.sources.vod.filter(s => s.enabled !== false);
    if (jsSources.length + vodSources.length === 0) return;

    autoFinding = true;
    draw();

    const matches = [];
    const tasks = [];
    let mounted = false;

    const tryMount = (m) => {
      if (mounted || !isAlive() || detail.lines.length > 0) return false;
      if (!m?.lines?.length || isLikelyTrailer(m.title)) return false;
      mounted = true;
      autoFinding = false;
      applyMountedSource({ sourceId: m.sourceId, sourceName: m.sourceName, lines: m.lines }, true);
      return true;
    };

    for (const jsSrc of jsSources) {
      tasks.push(async () => {
        if (!isAlive()) return;
        const t0 = performance.now();
        try {
          const list = await Promise.race([
            searchJsSource(jsSrc, detail.title, 1),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4500))
          ]);
          const latencyMs = Math.round(performance.now() - t0);
          for (const item of (list || []).slice(0, 3)) {
            const score = scoreMatchCandidate(detail.title, detail.year, item.title, item.subtitle);
            if (score > 0 || item.title.toLowerCase().includes(detail.title.toLowerCase())) {
              const m = {
                kind: 'js',
                score,
                latencyMs,
                jsSrc,
                sourceId: jsSrc.id,
                icon: jsSrc.customIcon || jsSrc.icon || '',
                sourceName: jsSrc.customName || jsSrc.name,
                title: item.title,
                tags: extractQualityTags(`${item.title} ${item.subtitle}`),
                sub: `${jsSrc.customName || jsSrc.name}${item.subtitle ? ' · ' + item.subtitle : ''}`,
                lines: null,
                item
              };
              matches.push(m);
              if (!mounted && !isLikelyTrailer(m.title) && score >= 60) {
                try {
                  const d = await Promise.race([
                    loadJsSourceDetail(jsSrc, item),
                    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4500))
                  ]);
                  if (d?.lines?.length > 0) {
                    m.lines = d.lines;
                    const totalEps = d.lines.reduce((s, l) => s + (l.episodes?.length || 0), 0);
                    m.sub = `${m.sourceName} · ${d.lines.length} 线路 · ${totalEps} 集`;
                    tryMount(m);
                  }
                } catch { }
              }
            }
          }
        } catch { }
      });
    }

    for (const vod of vodSources) {
      tasks.push(async () => {
        if (!isAlive()) return;
        const t0 = performance.now();
        try {
          const url = `${vod.url}${vod.url.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(detail.title)}`;
          const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 5, proxyUrl: state.settings.httpProxy || undefined });
          const latencyMs = Math.round(performance.now() - t0);
          const data = parseVodResponse(res.body);
          for (const v of data.list || []) {
            const lines = parseVodPlayUrls(v.vod_play_from, v.vod_play_url);
            const score = scoreMatchCandidate(detail.title, detail.year, v.vod_name, v.vod_year);
            if ((score > 0 || (v.vod_name || '').toLowerCase().includes(detail.title.toLowerCase())) && lines.length > 0) {
              const epCount = lines.reduce((sum, l) => sum + (l.episodes?.length || 0), 0);
              const m = {
                kind: 'vod',
                score,
                latencyMs,
                sourceId: vod.id,
                icon: vod.customIcon || vod.icon || '',
                sourceName: vod.customName || vod.name,
                title: v.vod_name,
                tags: extractQualityTags(`${v.vod_name} ${v.vod_remarks || ''} ${lines.map(l => l.name).join(' ')}`),
                sub: `${vod.customName || vod.name} · ${lines.length} 线路 · ${epCount} 集`,
                lines
              };
              matches.push(m);
              if (!mounted && score >= 60) tryMount(m);
            }
          }
        } catch { }
      });
    }

    let idx = 0;
    const workers = Array.from({ length: Math.min(10, tasks.length) }, async () => {
      while (idx < tasks.length && isAlive() && !(mounted && matches.length >= 4)) {
        const cur = idx++;
        await tasks[cur]();
      }
    });
    await Promise.all(workers);

    if (!mounted && isAlive() && matches.length > 0) {
      const sorted = [...matches].sort((a, b) => b.score - a.score || a.latencyMs - b.latencyMs);
      for (const m of sorted.slice(0, 3)) {
        if (m.lines?.length > 0 && tryMount(m)) break;
        if (m.kind === 'js' && !m.lines) {
          try {
            const d = await Promise.race([
              loadJsSourceDetail(m.jsSrc, m.item),
              new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000))
            ]);
            if (d?.lines?.length > 0) {
              m.lines = d.lines;
              if (tryMount(m)) break;
            }
          } catch { }
        }
      }
    }

    if (isAlive() && matches.length > 0 && cacheKey) {
      matches.sort((a, b) => b.score - a.score || a.latencyMs - b.latencyMs);
      findSourceCache.set(cacheKey, { ts: Date.now(), matches: [...matches] });
    }
    autoFinding = false;
    if (isAlive()) draw();
  }

  function playEpisode(epIdx, resumePositionSec = 0) {
    const episodes = detail.lines[activeLine]?.episodes || [];
    const targetEp = episodes[epIdx];
    const playItem = { ...detail, sourceId: detail.playSourceId || detail.sourceId, isLive: detail.isLive || !!targetEp?.isLive };
    if (targetEp?.isAudio || detail.isAudio) {
      pushRoute({ name: 'audio', params: { item: playItem, episodes, episodeIndex: epIdx, forceStart: true } });
    } else {
      pushRoute({
        name: 'player',
        params: {
          item: playItem,
          lines: detail.lines,
          lineIndex: activeLine,
          episodes,
          episodeIndex: epIdx,
          resumePositionSec
        }
      });
    }
  }

  async function enrichWithTmdb() {
    if (baseItem.sourceId === 'tmdb' || baseItem.isLive || baseItem.isAudio || baseItem.isSquare) return;
    if (baseItem.sourceId === 'builtin_radio' || baseItem.sourceId === 'builtin_podcasts') return;
    try {
      const query = cleanMediaTitle(detail.title || baseItem.title);
      if (!query) return;
      const candidates = await searchTmdb(query);
      if (!candidates || candidates.length === 0) return;
      let best = candidates[0];
      let bestScore = -1;
      for (const c of candidates.slice(0, 6)) {
        const s = scoreMatchCandidate(query, detail.year || '', c.title, c.year || '');
        if (s > bestScore) { bestScore = s; best = c; }
      }
      if (!best || bestScore <= 0) return;
      const tmdb = await loadTmdbDetail(best.mediaType, best.id);
      if (!tmdb || state.route?.name !== 'detail') return;

      detail = {
        ...detail,
        tmdbId: tmdb.id,
        tmdbRating: tmdb.rating || '',
        backdrop: tmdb.backdrop || detail.backdrop || '',
        _hasTrueBackdrop: !!(tmdb.backdrop || detail._hasTrueBackdrop),
        poster: tmdb.poster || detail.poster || '',
        logoUrl: tmdb.logoUrl || detail.logoUrl || '',
        tagline: detail.tagline || tmdb.tagline || '',
        originalTitle: detail.originalTitle || tmdb.originalTitle || '',
        director: detail.director || tmdb.director || '',
        releaseDate: detail.releaseDate || tmdb.releaseDate || '',
        runtime: detail.runtime || tmdb.runtime || '',
        status: detail.status || tmdb.status || '',
        countries: detail.countries?.length ? detail.countries : (tmdb.countries || []),
        genres: detail.genres?.length ? detail.genres : (tmdb.genres || []),
        metaLine: detail.metaLine || tmdb.metaLine || '',
        overview: (!detail.overview || detail.overview.startsWith('正在加载') || detail.overview === '暂无简介') ? tmdb.overview : detail.overview,
        cast: detail.cast?.length ? detail.cast : (tmdb.cast || []),
        seasons: detail.seasons?.length ? detail.seasons : (tmdb.seasons || []),
        seasonCount: detail.seasonCount || tmdb.seasonCount || 0,
        episodeCount: detail.episodeCount || tmdb.episodeCount || 0,
        artwork: (detail.artwork?.posters?.length || detail.artwork?.backdrops?.length) ? detail.artwork : tmdb.artwork,
        recommendations: detail.recommendations?.length ? detail.recommendations : (tmdb.recommendations || []),
        trailers: detail.trailers?.length ? detail.trailers : (tmdb.trailers || []),
        externalUrl: detail.externalUrl || tmdb.externalUrl || ''
      };
      if (detail.seasons.length > 0 && activeSeason === null) {
        activeSeason = detail.seasons[0].seasonNumber;
        seasonEpisodes = await loadTmdbSeason(tmdb.id, activeSeason).catch(() => []);
      }
      if (state.route?.name === 'detail') draw();
    } catch { }
  }

  draw();

  try {
    if (baseItem.sourceId === 'tmdb') {
      const full = await loadTmdbDetail(baseItem.mediaType || 'movie', baseItem.id);
      detail = { ...detail, ...full, playSourceId: 'tmdb' };
      if (detail.seasons.length > 0) {
        activeSeason = detail.seasons[0].seasonNumber;
        seasonEpisodes = await loadTmdbSeason(detail.id, activeSeason).catch(() => []);
      }
    } else if (baseItem.sourceId === 'zhuixin') {
      const full = await loadZhuixinDetail(baseItem.id);
      if (full) detail = { ...detail, ...full, playSourceId: 'zhuixin' };
      enrichWithTmdb();
    } else if (baseItem.raw && baseItem.raw.vod_play_url) {
      detail.lines = parseVodPlayUrls(baseItem.raw.vod_play_from, baseItem.raw.vod_play_url);
      detail.overview = baseItem.raw.vod_content?.replace(/<[^>]+>/g, '') || detail.overview;
      enrichWithTmdb();
    } else {
      const jsSrc = findSourceById(baseItem.sourceId);
      if (jsSrc) {
        const res = await loadJsSourceDetail(jsSrc, baseItem);
        if (res) detail = { ...detail, ...res, playSourceId: baseItem.sourceId };
      }
      enrichWithTmdb();
    }
  } catch (e) {
    console.warn('detail load error', e);
    loadError = e?.message || '未知错误';
    if (detail.overview === '正在加载详情...') {
      detail.overview = '暂未获取到简介，可点击「找片源」跨源搜索该影片。';
    }
  } finally {
    loadingDetail = false;
    if (isAlive()) {
      draw();
      if (detail.lines.length === 0) autoFindBestSource();
    }
  }
}

async function enqueueEpisodeDownload(detail, ep) {
  if (!ep?.url && !ep?.link) return showToast('暂无可下载资源');
  let dlUrl = ep.url || '';
  let dlHeaders = ep.headers || {};
  const srcId = detail.playSourceId || detail.sourceId;
  if (!dlUrl && ep.link) {
    try {
      const src = findSourceById(srcId);
      if (src) {
        const resolved = await resolveJsSourcePlay(src, ep, { purpose: 'download' });
        if (resolved.length > 0 && resolved[0].url) {
          dlUrl = resolved[0].url;
          dlHeaders = resolved[0].headers || {};
        }
      }
    } catch (e) {
      showToast(`解析下载失败 (${ep.title}): ${e.message}`);
      return false;
    }
  }
  if (!dlUrl) {
    showToast(`${ep.title} 不支持直链或 M3U8 下载`);
    return false;
  }
  await callHost('downloads.start', {
    title: `${detail.title}_${ep.title}`,
    url: dlUrl,
    headers: dlHeaders,
    poster: detail.poster
  });
  return true;
}

function openBatchDownloadModal(detail, episodes) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;
  const selected = new Set([0]);

  const render = () => {
    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="dl-batch-backdrop">
        <div class="sheet-card">
          <div class="sheet-handle"></div>
          <div class="sheet-head">
            <button class="sheet-done-btn" id="dl-batch-toggle-all" style="justify-self:start;">${selected.size === episodes.length ? '全不选' : '全选'}</button>
            <div class="sheet-title">选择下载集数</div>
            <button class="sheet-done-btn" id="dl-batch-close">关闭</button>
          </div>
          <div class="sheet-body">
            <div class="episode-grid" style="max-height:52vh;overflow-y:auto;margin-bottom:16px;">
              ${episodes.map((ep, i) => `
                <button class="episode-chip ${selected.has(i) ? 'is-active' : ''}" data-dl-ep="${i}">${escapeHtml(ep.title)}</button>
              `).join('')}
            </div>
            <button class="btn-primary-pill" id="dl-batch-confirm" style="width:100%;">加入下载队列 (${selected.size} 集)</button>
          </div>
        </div>
      </div>
    `;
    modalRoot.querySelector('#dl-batch-close')?.addEventListener('click', () => { modalRoot.innerHTML = ''; });
    modalRoot.querySelector('#dl-batch-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'dl-batch-backdrop') modalRoot.innerHTML = '';
    });
    modalRoot.querySelector('#dl-batch-toggle-all')?.addEventListener('click', () => {
      if (selected.size === episodes.length) selected.clear();
      else episodes.forEach((_, i) => selected.add(i));
      render();
    });
    modalRoot.querySelectorAll('[data-dl-ep]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.dlEp);
        if (selected.has(idx)) selected.delete(idx);
        else selected.add(idx);
        render();
      });
    });
    modalRoot.querySelector('#dl-batch-confirm')?.addEventListener('click', async () => {
      if (selected.size === 0) return showToast('请至少选择一集');
      const indices = [...selected].sort((a, b) => a - b);
      modalRoot.innerHTML = '';
      showToast(`正在加入 ${indices.length} 个下载任务...`);
      let ok = 0;
      for (const idx of indices) {
        const res = await enqueueEpisodeDownload(detail, episodes[idx]);
        if (res) ok++;
      }
      if (ok > 0) showToast(`已加入 ${ok} 个下载任务`);
    });
  };
  render();
}

function parseVodPlayUrls(fromStr = '', urlStr = '') {
  const froms = String(fromStr).split('$$$');
  const groups = String(urlStr).split('$$$');
  return groups.map((g, i) => ({
    name: froms[i] || `线路 ${i + 1}`,
    episodes: g.split('#').filter(Boolean).map(seg => {
      const [title, url] = seg.split('$');
      return { title: url ? title : '正片', url: url || title };
    })
  }));
}

function openFindSourcesModal(detail, onMountSource, forceRefresh = false) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  const cacheKey = cleanMediaTitle(detail.title).toLowerCase();
  const cachedEntry = !forceRefresh ? findSourceCache.get(cacheKey) : null;
  const useCache = cachedEntry && (Date.now() - cachedEntry.ts < 10 * 60 * 1000);

  const jsSources = sortSourcesBySpeed(state.sources.js.filter(s => s.enabled !== false && s.category !== 'live'));
  const vodSources = state.sources.vod.filter(s => s.enabled !== false);
  const totalSources = jsSources.length + vodSources.length;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="find-src-backdrop">
      <div class="sheet-card">
        <div class="sheet-handle"></div>
        <div class="sheet-head">
          <button class="sheet-done-btn" id="find-src-refresh" style="justify-self:start;">刷新</button>
          <div class="sheet-title">查找片源</div>
          <button class="sheet-done-btn" id="find-src-close">完成</button>
        </div>
        <div class="sheet-body" id="find-src-body">
          <div id="find-src-status" style="font-size:12.5px;color:var(--text-secondary);margin-bottom:12px;">${useCache ? '已命中缓存结果 · 点击「刷新」可重新探测' : `正在从 ${totalSources} 个源中搜索《${escapeHtml(detail.title)}》...`}</div>
          <div id="find-src-list"></div>
        </div>
      </div>
    </div>
  `;

  let closed = false;
  const close = () => { closed = true; modalRoot.innerHTML = ''; };
  modalRoot.querySelector('#find-src-close')?.addEventListener('click', close);
  modalRoot.querySelector('#find-src-refresh')?.addEventListener('click', () => {
    closed = true;
    openFindSourcesModal(detail, onMountSource, true);
  });
  modalRoot.querySelector('#find-src-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'find-src-backdrop') close();
  });

  if (totalSources === 0) {
    const statusEl = modalRoot.querySelector('#find-src-status');
    if (statusEl) statusEl.innerHTML = '暂无可用的 JS / VOD 源，请先在「设置 → 内容源」中导入';
    return;
  }

  const matches = useCache ? [...cachedEntry.matches] : [];
  let finished = useCache ? totalSources : 0;
  let refreshTimer = null;

  const scheduleRefreshList = (immediate = false) => {
    if (closed) return;
    if (immediate) {
      if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
      refreshList();
      return;
    }
    if (!refreshTimer) {
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        refreshList();
      }, 100);
    }
  };

  const refreshList = () => {
    if (closed) return;
    const statusEl = modalRoot.querySelector('#find-src-status');
    const listEl = modalRoot.querySelector('#find-src-list');
    if (!listEl) return;

    if (statusEl) {
      statusEl.textContent = finished < totalSources
        ? `正在并行匹配 ${finished} / ${totalSources} 个源 · 已找到 ${matches.length} 条结果`
        : `${useCache ? '缓存命中 · ' : ''}共 ${matches.length} 条结果（${totalSources} 个源）`;
    }

    matches.sort((a, b) => b.score - a.score || a.latencyMs - b.latencyMs);
    if (matches.length === 0) {
      if (finished >= totalSources) {
        listEl.innerHTML = `<div style="padding:28px 0;text-align:center;color:var(--text-secondary);">暂未匹配到可播放片源</div>`;
      }
      return;
    }

    listEl.innerHTML = `<div class="grouped-card">${matches.map((m, idx) => {
      const msColor = m.latencyMs < 500 ? '#67cf90' : (m.latencyMs < 1500 ? '#e5b15d' : 'var(--text-muted)');
      const tagsHtml = (m.tags || []).map(t => `<span class="pill-tag" style="padding:1px 6px;font-size:10.5px;">${escapeHtml(t)}</span>`).join('');
      const trailerBadge = isLikelyTrailer(m.title) ? `<span class="pill-tag" style="padding:1px 6px;font-size:10.5px;background:rgba(242,109,109,0.16);color:var(--accent-danger);">疑似预告</span>` : '';
      return `
        <div class="grouped-row" data-pick-match="${idx}">
          <div class="row-icon-box">${m.icon ? `<img src="${escapeAttr(m.icon)}" style="width:100%;height:100%;object-fit:cover;border-radius:8px;" onerror="this.style.display='none'" />` : '▶'}</div>
          <div class="row-main">
            <div class="row-title" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span>${escapeHtml(m.title)}</span>
              ${trailerBadge}
              ${tagsHtml}
            </div>
            <div class="row-sub">${escapeHtml(m.sub)}</div>
          </div>
          <div class="row-trail" style="font-size:11.5px;color:${msColor};font-weight:600;font-variant-numeric:tabular-nums;">${m.latencyMs}ms</div>
        </div>
      `;
    }).join('')}</div>`;

    listEl.querySelectorAll('[data-pick-match]').forEach(row => {
      row.addEventListener('click', async () => {
        const m = matches[Number(row.dataset.pickMatch)];
        if (!m) return;
        if (m.kind === 'vod') {
          close();
          onMountSource({ sourceId: m.sourceId, sourceName: m.sourceName, lines: m.lines });
          return;
        }
        if (m.lines && m.lines.length > 0) {
          close();
          onMountSource({ sourceId: m.sourceId, sourceName: m.sourceName, lines: m.lines });
          return;
        }
        try {
          row.style.opacity = '0.6';
          const d = await loadJsSourceDetail(m.jsSrc, m.item);
          close();
          if (d?.lines?.length > 0) {
            onMountSource({ sourceId: m.sourceId, sourceName: m.sourceName, lines: d.lines });
          } else {
            pushRoute({ name: 'detail', params: { item: m.item } });
          }
        } catch (e) {
          close();
          showToast(`读取片源失败：${e.message}`);
        }
      });
    });
  };

  if (useCache) {
    refreshList();
    return;
  }

  (async () => {
    const taskFns = [];

    for (const jsSrc of jsSources) {
      taskFns.push(async () => {
        if (closed) return;
        const t0 = performance.now();
        try {
          const list = await Promise.race([
            searchJsSource(jsSrc, detail.title, 1),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000))
          ]);
          const latencyMs = Math.round(performance.now() - t0);
          for (const item of list.slice(0, 4)) {
            const score = scoreMatchCandidate(detail.title, detail.year, item.title, item.subtitle);
            if (score > 0 || item.title.toLowerCase().includes(detail.title.toLowerCase())) {
              matches.push({
                kind: 'js',
                score,
                latencyMs,
                jsSrc,
                sourceId: jsSrc.id,
                icon: jsSrc.customIcon || jsSrc.icon || '',
                sourceName: jsSrc.customName || jsSrc.name,
                title: item.title,
                tags: extractQualityTags(`${item.title} ${item.subtitle}`),
                sub: `${jsSrc.customName || jsSrc.name}${item.subtitle ? ' · ' + item.subtitle : ''}`,
                lines: null,
                item
              });
            }
          }
        } catch { } finally {
          finished++;
          scheduleRefreshList(finished >= totalSources);
        }
      });
    }

    for (const vod of vodSources) {
      taskFns.push(async () => {
        if (closed) return;
        const t0 = performance.now();
        try {
          const url = `${vod.url}${vod.url.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(detail.title)}`;
          const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 6, proxyUrl: state.settings.httpProxy || undefined });
          const latencyMs = Math.round(performance.now() - t0);
          const data = parseVodResponse(res.body);
          for (const v of data.list || []) {
            const lines = parseVodPlayUrls(v.vod_play_from, v.vod_play_url);
            const score = scoreMatchCandidate(detail.title, detail.year, v.vod_name, v.vod_year);
            if (score > 0 || (v.vod_name || '').toLowerCase().includes(detail.title.toLowerCase())) {
              const epCount = lines.reduce((sum, l) => sum + (l.episodes?.length || 0), 0);
              matches.push({
                kind: 'vod',
                score,
                latencyMs,
                sourceId: vod.id,
                icon: vod.customIcon || vod.icon || '',
                sourceName: vod.customName || vod.name,
                title: v.vod_name,
                tags: extractQualityTags(`${v.vod_name} ${v.vod_remarks || ''} ${lines.map(l => l.name).join(' ')}`),
                sub: `${vod.customName || vod.name} · ${lines.length} 线路 · ${epCount} 集`,
                lines
              });
            }
          }
        } catch { } finally {
          finished++;
          scheduleRefreshList(finished >= totalSources);
        }
      });
    }

    let idx = 0;
    const workers = Array.from({ length: Math.min(10, taskFns.length) }, async () => {
      while (idx < taskFns.length && !closed) {
        const cur = idx++;
        await taskFns[cur]();
      }
    });
    await Promise.all(workers);
    scheduleRefreshList(true);

    // Probe top 6 JS candidates in background to show line/episode counts & quality tags
    const topJs = matches.filter(m => m.kind === 'js' && !m.lines).slice(0, 6);
    await Promise.all(topJs.map(async (m) => {
      if (closed) return;
      try {
        const d = await Promise.race([
          loadJsSourceDetail(m.jsSrc, m.item),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000))
        ]);
        if (d?.lines?.length > 0 && !closed) {
          m.lines = d.lines;
          const totalEps = d.lines.reduce((s, l) => s + (l.episodes?.length || 0), 0);
          m.tags = extractQualityTags(`${m.title} ${d.lines.map(l => l.name).join(' ')}`);
          m.sub = `${m.sourceName} · ${d.lines.length} 线路 · ${totalEps} 集`;
          refreshList();
        }
      } catch { }
    }));
    if (!closed && matches.length > 0 && cacheKey) {
      findSourceCache.set(cacheKey, { ts: Date.now(), matches: [...matches] });
    }
  })();
}

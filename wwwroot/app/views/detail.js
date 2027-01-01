import { state, notify, toggleFavorite, updateFavoritePreferredSource, isFavorite, findSharedProgress, pushRoute, popRoute } from '../core/state.js';
import { loadTmdbDetail, loadTmdbSeason, searchTmdb, loadArtworkCache, getCachedArtwork, setCustomArtwork } from '../core/tmdb.js';
import { loadZhuixinDetail } from '../core/zhuixin.js';
import { findSourceById, loadJsSourceDetail, resolveJsSourcePlay, searchJsSource, parseVodResponse, resolveSourceBaseUrlAsync } from '../core/source-runtime.js';
import { loadWebSourceDetail, resolveWebEpisodeStream } from '../core/web-source.js';
import { cleanMediaTitle, scoreMatchCandidate, isLikelyTrailer } from '../core/matcher.js';
import { renderPosterCard, escapeHtml, escapeAttr } from '../components/poster-card.js';
import { refreshLiquidGlass } from '../components/liquid-glass.js';
import { triggerHeartBurst } from '../components/micro-motion.js';
import { svgIcon } from '../components/icons.js';
import { openArtworkViewer } from './artwork-modal.js';
import { callHost, showToast } from '../core/bridge.js';
import { logDiag, formatSourceError } from '../core/diagnostics.js';

const findSourceCache = new Map(); // normTitle -> { ts, matches }
const detailSessionCache = new Map(); // `${sourceId}:${id}` -> session snapshot

export function syncDetailMountedSource(sessionKey, patch = {}) {
  if (!sessionKey || !detailSessionCache.has(sessionKey)) return;
  const cached = detailSessionCache.get(sessionKey);
  if (!cached || !cached.detail) return;
  if (Array.isArray(patch.lines) && patch.lines.length > 0) cached.detail.lines = patch.lines;
  if (patch.sourceId) {
    cached.detail.playSourceId = patch.sourceId;
    cached.detail.preferredPlaySourceId = patch.sourceId;
  }
  if (patch.sourceName) {
    cached.detail.playSourceName = patch.sourceName;
    cached.detail.preferredPlaySourceName = patch.sourceName;
  }
  if (patch.remark) {
    cached.detail.metaLine = patch.remark;
    cached.detail.preferredPlayRemark = patch.remark;
  }
  if (typeof patch.activeLine === 'number') cached.activeLine = patch.activeLine;
  cached.manualSourceLocked = true;
}

const SVG_HEART_EMPTY = svgIcon('heart', 15);
const SVG_HEART_FILLED = svgIcon('heartFill', 15);

function stripLeadingSourcePrefix(text, srcName) {
  const s = String(text || '').trim();
  if (!s || !srcName) return s;
  const esc = srcName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return s.replace(new RegExp(`^${esc}\\s*[·|\\-/]\\s*`, 'i'), '').trim();
}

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

function isCommunityPost(d) {
  if (!d) return false;
  if (d.sourceId === 'tmdb' || d.sourceId === 'zhuixin') return false;
  if (Array.isArray(d.article) && d.article.length > 0) return true;
  if (Array.isArray(d.comments) && d.comments.length > 0) return true;
  if (d.externalUrl && !d.tmdbId && !(d.seasons?.length > 0) && d.mediaType !== 'movie' && d.mediaType !== 'tv') {
    const src = findSourceById(d.sourceId);
    const sName = `${src?.customName || src?.name || ''}`;
    if (/\/archives\/\d+/i.test(d.externalUrl) || /吃瓜|黑料|大赛|资讯|社区|论坛/.test(sName)) {
      return true;
    }
  }
  return false;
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
  const sessionKey = `${baseItem.sourceId}:${baseItem.id}`;
  const cachedSession = !params.forceRefresh ? detailSessionCache.get(sessionKey) : null;

  await loadArtworkCache();
  const cachedArt = (baseItem.sourceId !== 'tmdb' && !baseItem.isLive && !baseItem.isAudio && !baseItem.isSquare)
    ? getCachedArtwork(baseItem.title, baseItem.year || '')
    : null;
  const baseSrcObj = findSourceById(baseItem.sourceId);
  const baseSrcName = baseSrcObj ? (baseSrcObj.customName || baseSrcObj.name) : '';
  const hasSavedPreferred = Boolean(
    baseItem.preferredPlaySourceId &&
    Array.isArray(baseItem.lines) &&
    baseItem.lines.length > 0
  );
  let detail = {
    ...baseItem,
    playSourceId: hasSavedPreferred ? baseItem.preferredPlaySourceId : baseItem.sourceId,
    playSourceName: hasSavedPreferred ? (baseItem.preferredPlaySourceName || '') : (baseItem.playSourceName || ''),
    backdrop: (cachedArt?.found && cachedArt.backdrop) ? cachedArt.backdrop : (baseItem.backdrop || ''),
    poster: (cachedArt?.found && cachedArt.poster) ? cachedArt.poster : (baseItem.poster || ''),
    logoUrl: baseItem.logoUrl || cachedArt?.logoUrl || '',
    tmdbRating: cachedArt?.found ? (cachedArt.rating || '') : '',
    _hasTrueBackdrop: !!(cachedArt?.found && cachedArt.backdrop) || baseItem.sourceId === 'tmdb',
    metaLine: hasSavedPreferred && baseItem.preferredPlayRemark
      ? baseItem.preferredPlayRemark
      : stripLeadingSourcePrefix(baseItem.subtitle || '', baseSrcName),
    overview: (baseItem.overview && baseItem.overview !== baseItem.subtitle)
      ? baseItem.overview
      : (cachedArt?.overview || cachedArt?.fallback?.overview || '正在加载详情...'),
    cast: Array.isArray(baseItem.cast) ? baseItem.cast : [],
    seasons: Array.isArray(baseItem.seasons) ? baseItem.seasons : [],
    genres: baseItem.genres?.length ? baseItem.genres : (cachedArt?.genres || cachedArt?.fallback?.genres || []),
    countries: Array.isArray(baseItem.countries) ? baseItem.countries : [],
    trailers: Array.isArray(baseItem.trailers) ? baseItem.trailers : [],
    artwork: (baseItem.artwork && (baseItem.artwork.posters?.length || baseItem.artwork.backdrops?.length || baseItem.artwork.logos?.length))
      ? baseItem.artwork
      : { posters: [], backdrops: [], logos: [] },
    recommendations: Array.isArray(baseItem.recommendations) ? baseItem.recommendations : [],
    collection: baseItem.collection || null,
    article: baseItem.article || [],
    comments: baseItem.comments || [],
    tags: baseItem.tags || [],
    prevNext: baseItem.prevNext || null,
    lines: hasSavedPreferred ? baseItem.lines : []
  };
  let activeLine = 0;
  let activeArtTab = 'posters';
  let activeSeason = null;
  let seasonEpisodes = [];
  let expandOverview = false;
  let reverseOrder = false;
  let epRangeIndex = -1;
  let epSearchQuery = '';
  let epExpandedAll = false;
  let loadingDetail = true;
  let manualSourceLocked = hasSavedPreferred;
  let autoFinding = false;
  let loadError = '';
  let moreMenuOpen = false;
  const isAlive = () => state.route?.name === 'detail' && state.route?.params?.item === baseItem;

  const saveSessionSnapshot = (loaded = true) => {
    detailSessionCache.set(sessionKey, {
      detail: { ...detail },
      activeLine,
      reverseOrder,
      activeSeason,
      seasonEpisodes: [...seasonEpisodes],
      manualSourceLocked,
      loaded
    });
  };

  if (cachedSession?.loaded) {
    detail = { ...cachedSession.detail };
    activeLine = cachedSession.activeLine || 0;
    reverseOrder = Boolean(cachedSession.reverseOrder);
    activeSeason = cachedSession.activeSeason ?? null;
    seasonEpisodes = Array.isArray(cachedSession.seasonEpisodes) ? [...cachedSession.seasonEpisodes] : [];
    manualSourceLocked = Boolean(cachedSession.manualSourceLocked);
    loadingDetail = false;
  }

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

    const renderRichParagraph = (rawText) => {
      const escaped = escapeHtml(rawText || '');
      return escaped.replace(/#([^\s#<>&"']{1,30})/g, (_, tag) =>
        `<button type="button" class="article-hashtag" data-search-tag="${escapeAttr(tag)}">#${tag}</button>`
      );
    };

    const isPostLike = isCommunityPost(detail);
    const hasRichArticle = Array.isArray(detail.article) && detail.article.length > 0;
    const isPostOnly = !hasLines && !loadingDetail && !loadError && isPostLike;
    const cleanPrevNextTitle = (t) => String(t || '').replace(/^(?:上一篇|下一篇)\s*[:：]\s*/i, '').trim();
    const openOriginalPost = () => {
      if (detail.externalUrl) {
        callHost('browser.loginWeb', {
          url: detail.externalUrl,
          title: detail.title,
          mode: 'reader',
          proxyUrl: state.settings.httpProxy || undefined
        });
      } else {
        root.querySelector('#detail-article-card, #detail-overview-card')?.scrollIntoView({ behavior: 'smooth' });
      }
    };

    const mainPlayText = hasLines
      ? (hist && hist.episodeTitle ? `继续播放 · ${hist.episodeTitle}` : '立即播放')
      : (loadError ? '重新加载' : (isPostOnly ? '阅读原帖' : (autoFinding ? '正在匹配片源...' : '查找片源')));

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

      ${(() => {
        const cinemaTheme = state.settings.cinemaTheme || 'appletv';
        const isCinemaMode = cinemaTheme !== 'classic';
        const hasTrueBackdrop = Boolean(heroBannerUrl && (detail._hasTrueBackdrop || (detail.backdrop && detail.backdrop !== detail.poster)));
        const useFullbleed = isCinemaMode && hasTrueBackdrop && !isPostLike;
        return `
      <section class="detail-hero-banner ${useFullbleed ? 'is-fullbleed-cinema' : ''}">
        ${heroBannerUrl ? `
          <div class="detail-backdrop-banner ${(!detail._hasTrueBackdrop && (!detail.backdrop || detail.backdrop === detail.poster)) ? 'is-poster-fallback' : ''}">
            <img src="${escapeAttr(heroBannerUrl)}" data-orig-src="${escapeAttr(heroBannerUrl)}" referrerpolicy="no-referrer" alt="" onload="if(this.naturalWidth&&this.naturalHeight&&this.naturalWidth<this.naturalHeight*1.15){this.parentElement?.classList.add('is-poster-fallback');this.closest('.detail-hero-banner')?.classList.remove('is-fullbleed-cinema');}" onerror="window.__mhtImgError && window.__mhtImgError(this)" />
          </div>
          ${useFullbleed ? `<div class="progressive-blur-edge"></div><div class="hero-feather-scrim"></div>` : ''}
        ` : ''}
        <div class="detail-hero-inner">
          ${detail.poster
            ? `<img id="detail-poster-zoom" class="detail-hero-poster ${isSquare ? 'is-square' : ''}" src="${escapeAttr(detail.poster)}" data-orig-src="${escapeAttr(detail.poster)}" referrerpolicy="no-referrer" alt="" onerror="window.__mhtImgError && window.__mhtImgError(this)" />`
            : ''}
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
            </div>
            ${useFullbleed && detail.overview ? `<p class="detail-hero-inline-desc">${escapeHtml(detail.overview)}</p>` : ''}
            <div class="detail-hero-actions">
              <button class="btn-primary-pill" id="detail-play-btn">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
                <span>${escapeHtml(mainPlayText)}</span>
              </button>
              <button class="btn-tonal-pill" id="detail-fav-btn" data-lg="detail-fav" data-lg-radius="999" data-lg-bezel="14" data-lg-scale="38" data-lg-blur="0.4">
                <span style="display:inline-flex;align-items:center;">${fav ? SVG_HEART_FILLED : SVG_HEART_EMPTY}</span>
                <span>${fav ? '已收藏' : '收藏'}</span>
              </button>
              ${hasLines && isPostLike && detail.externalUrl ? `<button class="btn-tonal-pill" id="detail-post-btn" data-lg="detail-post" data-lg-radius="999" data-lg-bezel="14" data-lg-scale="38" data-lg-blur="0.4">查看原帖</button>` : ''}
              ${hasLines ? `<button class="btn-tonal-pill" id="detail-find-btn" data-lg="detail-find" data-lg-radius="999" data-lg-bezel="14" data-lg-scale="38" data-lg-blur="0.4">换片源</button>` : ''}
              ${hasLines && !detail.isLive ? `<button class="btn-tonal-pill" id="detail-dl-btn" data-lg="detail-dl" data-lg-radius="999" data-lg-bezel="14" data-lg-scale="38" data-lg-blur="0.4">${svgIcon('download', 14)}<span>下载</span></button>` : ''}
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
      </section>`; })()}

      <div class="detail-body">
        ${loadingDetail && !hasLines ? `<div class="detail-card"><div style="color:var(--text-secondary);font-size:13px;">正在读取详情与选集...</div></div>` : ''}
        ${!loadingDetail && loadError && !hasLines ? (() => {
          const errSrc = findSourceById(detail.playSourceId || detail.sourceId);
          const showVerifyBtn = Boolean(errSrc && /(403|401|验证|校验|登录|拒绝|安全|AUTH_REQUIRED|CHALLENGE)/i.test(loadError));
          return `<div class="detail-card" style="background:rgba(242,109,109,0.12);border-color:rgba(242,109,109,0.25);"><div style="color:var(--accent-danger);font-size:13px;display:flex;align-items:center;justify-content:space-between;gap:10px;"><span>详情加载失败：${escapeHtml(loadError)}</span><div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">${showVerifyBtn ? `<button class="chip-btn" id="detail-verify-web" style="height:28px;font-size:12px;">去网页验证</button>` : ''}<button class="chip-btn" id="detail-retry-load" style="height:28px;font-size:12px;">重试</button></div></div></div>`;
        })() : ''}
        ${hasLines ? (() => {
          const epTotal = rawEpisodes.length;
          const isSuperLong = epTotal > 30;
          const chunkSize = epTotal > 300 ? 100 : 50;
          const rangeCount = isSuperLong ? Math.ceil(epTotal / chunkSize) : 1;
          const histDispIdx = hist?.episodeTitle ? currentEpisodes.findIndex(e => e.title === hist.episodeTitle) : -1;
          const histRangeIdx = histDispIdx >= 0 ? Math.floor(histDispIdx / chunkSize) : 0;
          const q = epSearchQuery.trim().toLowerCase();
          const curRange = (epRangeIndex >= 0 && epRangeIndex < rangeCount) ? epRangeIndex : histRangeIdx;

          let visibleEntries = currentEpisodes.map((ep, idx) => ({
            ep,
            origIdx: reverseOrder ? (epTotal - 1 - idx) : idx,
            dispIdx: idx
          }));

          if (q) {
            visibleEntries = visibleEntries.filter(x =>
              String(x.ep.title || '').toLowerCase().includes(q) ||
              String(x.origIdx + 1) === q
            );
          } else if (isSuperLong && !epExpandedAll) {
            const start = curRange * chunkSize;
            visibleEntries = visibleEntries.slice(start, start + chunkSize);
          }

          const isWideEp = visibleEntries.some(x => String(x.ep.title || '').length > 12);
          const extractEpNum = (epObj) => {
            const m = String(epObj?.title || '').match(/(?:第\s*0*(\d+)|(?:EP?|E)\s*0*(\d+)|^0*(\d+)(?:\D|$))/i);
            return m ? Number(m[1] || m[2] || m[3] || 0) : 0;
          };
          const rangesHtml = (isSuperLong && !q && !epExpandedAll) ? `
            <div class="ep-range-bar" role="tablist" aria-label="集数分段">
              ${Array.from({ length: rangeCount }, (_, rIdx) => {
                const startIdx = rIdx * chunkSize;
                const endIdx = Math.min(epTotal, (rIdx + 1) * chunkSize) - 1;
                const sNum = startIdx + 1;
                const eNum = endIdx + 1;
                const firstN = extractEpNum(currentEpisodes[startIdx]);
                const lastN = extractEpNum(currentEpisodes[endIdx]);
                const label = (firstN > 0 && lastN > 0)
                  ? `${firstN}-${lastN}`
                  : (reverseOrder ? `${epTotal - sNum + 1}-${epTotal - eNum + 1}` : `${sNum}-${eNum}`);
                const hasHist = histDispIdx >= 0 && Math.floor(histDispIdx / chunkSize) === rIdx;
                return `<button type="button" class="ep-range-pill ${rIdx === curRange ? 'is-active' : ''}" data-ep-range="${rIdx}"><span>${label}</span>${hasHist ? `<span class="ep-range-dot" title="当前观看分段"></span>` : ''}</button>`;
              }).join('')}
            </div>
          ` : '';

          return `
          <section class="detail-card">
            <div class="ep-section-head">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="color:var(--text-secondary);font-size:13px;font-weight:600;">${escapeHtml(srcName)} · 线路</span>
                ${detail.lines.map((l, idx) => `
                  <button class="chip-btn ${idx === activeLine ? 'is-active' : ''}" data-line-idx="${idx}" style="height:30px;padding:0 12px;font-size:12px;">${escapeHtml(l.name)}</button>
                `).join('')}
              </div>
              <div class="ep-head-tools">
                ${epTotal > 12 ? `
                  <div class="ep-jump-box">
                    ${svgIcon('search', 13)}
                    <input id="detail-ep-search" type="text" value="${escapeAttr(epSearchQuery)}" placeholder="跳集/搜集号..." aria-label="搜索或跳转集数" />
                    ${q ? `<button type="button" id="detail-ep-search-clear" class="ep-jump-clear" aria-label="清空">${svgIcon('close', 12)}</button>` : ''}
                  </div>
                ` : ''}
                ${isSuperLong && !q ? `<button type="button" class="chip-btn" id="detail-ep-expand" style="height:28px;font-size:12px;">${epExpandedAll ? '分页显示' : `展开全部 (${epTotal})`}</button>` : ''}
                ${epTotal > 1
                  ? `<button type="button" class="chip-btn" id="detail-sort-ep" style="height:28px;font-size:12px;display:inline-flex;align-items:center;gap:4px;">${reverseOrder ? `${svgIcon('sortDesc', 13)}<span>倒序</span>` : `${svgIcon('sortAsc', 13)}<span>正序</span>`}</button>`
                  : `<span style="font-size:12px;color:var(--text-muted);font-variant-numeric:tabular-nums;">共 ${epTotal} 个可播放版本</span>`}
              </div>
            </div>
            ${rangesHtml}
            <div class="episode-grid ${isWideEp ? 'is-wide-ep-grid' : ''}" style="margin-top:12px;">
              ${visibleEntries.length === 0
                ? `<div style="grid-column:1/-1;padding:18px 0;text-align:center;font-size:12.5px;color:var(--text-muted);">未找到匹配「${escapeHtml(epSearchQuery)}」的剧集</div>`
                : visibleEntries.map(({ ep, origIdx }) => {
                  const isCurrent = hist && hist.episodeTitle && hist.episodeTitle === ep.title;
                  return `<button class="episode-chip ${isCurrent ? 'is-active' : ''}" data-ep-idx="${origIdx}" title="${escapeAttr(ep.title)}">${escapeHtml(ep.title)}</button>`;
                }).join('')}
            </div>
          </section>`;
        })() : ''}

        ${!hasRichArticle ? `
        <div class="${infoCells.length > 0 ? 'detail-overview-grid' : ''}">
          <section class="detail-card" id="detail-overview-card">
            <h2 class="detail-section-title">${isPostLike ? '帖子内容' : '剧情简介'}</h2>
            <p id="detail-overview-text" style="color:var(--text-secondary);font-size:13.5px;line-height:1.7;white-space:pre-line;${expandOverview ? '' : 'display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;'}">${escapeHtml(detail.overview)}</p>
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
        ` : (infoCells.length > 0 ? `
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
        ` : '')}

        ${detail.collection?.parts?.length > 1 ? `
          <section class="detail-section" style="margin-bottom:0;">
            <div class="detail-section-head">
              <h2 class="detail-section-title">${escapeHtml(detail.collection.name)} · 共 ${detail.collection.parts.length} 部</h2>
              <div class="detail-scroll-nav">
                <button class="detail-scroll-btn" data-scroll-target="collection" data-scroll-dir="-1" aria-label="向左滚动">‹</button>
                <button class="detail-scroll-btn" data-scroll-target="collection" data-scroll-dir="1" aria-label="向右滚动">›</button>
              </div>
            </div>
            <div class="rail-track" id="detail-track-collection">
              ${detail.collection.parts.map((part, pIdx) => `
                <div class="collection-card ${part.isCurrent ? 'is-current' : ''}" data-collection-idx="${pIdx}">
                  <div class="poster-thumb">
                    <span class="collection-part-badge">${part.isCurrent ? `第${part.partIndex}部 · 当前` : `第${part.partIndex}部`}</span>
                    ${part.poster ? `<img src="${escapeAttr(part.poster)}" data-orig-src="${escapeAttr(part.poster)}" loading="lazy" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover;" onerror="window.__mhtImgError && window.__mhtImgError(this)" />` : ''}
                  </div>
                  <div class="poster-title">${escapeHtml(part.title)}</div>
                  ${part.year ? `<div class="poster-sub">${escapeHtml(part.year)}</div>` : ''}
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}

        ${detail.seasons.length > 0 ? `
          <section class="detail-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
              <h2 class="detail-section-title" style="margin:0;">剧集分季</h2>
              <button type="button" class="chip-btn" id="detail-match-season" style="height:28px;font-size:12px;">匹配本季片源</button>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
              ${detail.seasons.map(s => `<button class="chip-btn ${activeSeason === s.seasonNumber ? 'is-active' : ''}" data-season-num="${s.seasonNumber}" style="height:32px;">${escapeHtml(s.name)}</button>`).join('')}
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;max-height:320px;overflow-y:auto;">
              ${seasonEpisodes.map(ep => `
                <div class="season-ep-card" data-season-ep-num="${ep.episodeNumber}" title="点击匹配或播放第 ${ep.episodeNumber} 集">
                  ${ep.still ? `
                    <div class="season-ep-thumb">
                      <img src="${escapeAttr(ep.still)}" referrerpolicy="no-referrer" onerror="this.parentElement.style.display='none'" />
                      <div class="season-ep-play">▶</div>
                    </div>
                  ` : ''}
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

        ${hasRichArticle ? `
          <section class="detail-card" id="detail-article-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid rgba(255,255,255,0.06);">
              <div style="display:flex;align-items:baseline;gap:10px;">
                <h2 class="detail-section-title" style="margin:0;">文章正文</h2>
                ${(() => {
                  const imgCnt = detail.article.filter(b => b.type === 'image').length;
                  const vidCnt = detail.article.filter(b => b.type === 'video').length;
                  const parts = [];
                  if (imgCnt) parts.push(`${imgCnt} 图`);
                  if (vidCnt) parts.push(`${vidCnt} 视频`);
                  return parts.length ? `<span style="font-size:12px;color:var(--text-muted);">${parts.join(' · ')}</span>` : '';
                })()}
              </div>
              <button type="button" class="chip-btn" id="detail-copy-article" style="height:28px;font-size:12px;">复制正文</button>
            </div>
            <div class="detail-article-flow">
              ${(() => {
                let vidSeq = 0;
                return detail.article.map((blk, bIdx) => {
                  if (blk.type === 'image' && blk.image) {
                    return `<figure class="detail-article-figure" data-article-img="${bIdx}"><img src="${escapeAttr(blk.image)}" data-orig-src="${escapeAttr(blk.image)}" referrerpolicy="no-referrer" loading="lazy" alt="" onerror="window.__mhtImgError && window.__mhtImgError(this)" /></figure>`;
                  }
                  if (blk.type === 'link') {
                    return `<button type="button" class="article-link-btn" data-article-link-idx="${bIdx}"><span>${escapeHtml(blk.text || '查看详情')}</span><span class="article-link-btn-tag">${blk.targetId ? '查看详情 ↗' : '打开链接 ↗'}</span></button>`;
                  }
                  if (blk.type === 'video') {
                    const curSeq = vidSeq++;
                    const thumb = blk.poster || detail.poster || '';
                    return `
                      <div class="article-video-card" data-article-ep-id="${escapeAttr(blk.episodeId || '')}" data-article-vid-seq="${curSeq}">
                        <div class="article-video-thumb">
                          ${thumb ? `<img src="${escapeAttr(thumb)}" data-orig-src="${escapeAttr(thumb)}" referrerpolicy="no-referrer" alt="" onerror="window.__mhtImgError && window.__mhtImgError(this)" />` : ''}
                          <div class="article-video-play">▶</div>
                        </div>
                        <div style="min-width:0;flex:1;">
                          <div style="font-size:13.5px;font-weight:700;color:var(--text-primary);">${escapeHtml(blk.title || `站内视频 ${curSeq + 1}`)}</div>
                          <div style="font-size:12px;color:var(--text-muted);margin-top:3px;">点击直接播放原站视频</div>
                        </div>
                      </div>
                    `;
                  }
                  return blk.text ? `<p class="detail-article-p">${renderRichParagraph(blk.text)}</p>` : '';
                }).join('');
              })()}
            </div>
            ${Array.isArray(detail.tags) && detail.tags.length > 0 ? `
              <div class="article-tags-row">
                ${detail.tags.map(t => `<button type="button" class="article-hashtag" data-search-tag="${escapeAttr(t)}">#${escapeHtml(t)}</button>`).join('')}
              </div>
            ` : ''}
            ${detail.prevNext && (detail.prevNext.prev || detail.prevNext.next) ? `
              <div class="article-prevnext-row">
                ${detail.prevNext.prev ? (() => {
                  const pt = cleanPrevNextTitle(detail.prevNext.prev.title);
                  return `<button type="button" class="article-prevnext-btn" data-prevnext-id="${escapeAttr(detail.prevNext.prev.id || '')}" data-prevnext-title="${escapeAttr(pt)}">
                    <span style="font-size:11px;color:var(--text-muted);">‹ 上一篇</span>
                    <span style="font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(pt)}</span>
                  </button>`;
                })() : ''}
                ${detail.prevNext.next ? (() => {
                  const nt = cleanPrevNextTitle(detail.prevNext.next.title);
                  return `<button type="button" class="article-prevnext-btn" data-prevnext-id="${escapeAttr(detail.prevNext.next.id || '')}" data-prevnext-title="${escapeAttr(nt)}">
                    <span style="font-size:11px;color:var(--text-muted);">下一篇 ›</span>
                    <span style="font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(nt)}</span>
                  </button>`;
                })() : ''}
              </div>
            ` : ''}
          </section>
        ` : ''}

        ${Array.isArray(detail.comments) && detail.comments.length > 0 ? `
          <section class="detail-card" id="detail-comments-card">
            <h2 class="detail-section-title">原站评论 · ${detail.comments.length}</h2>
            <div class="detail-comments-list">
              ${detail.comments.map(c => {
                const name = String(c.author || '匿名').trim() || '匿名';
                const ch = name[0].toUpperCase();
                let h = 0;
                for (let i = 0; i < name.length; i++) h = ((h << 5) - h + name.charCodeAt(i)) | 0;
                const colors = ['#6d28d9','#1d4ed8','#0f766e','#be185d','#b45309','#4338ca','#0369a1','#9f1239'];
                const bg = colors[Math.abs(h) % colors.length];
                return `
                  <div class="detail-comment-item">
                    <div class="detail-comment-avatar" style="background:${bg};">${escapeHtml(ch)}</div>
                    <div class="detail-comment-body">
                      <div class="detail-comment-meta">
                        <span class="detail-comment-author">${escapeHtml(name)}</span>
                        ${c.time ? `<span class="detail-comment-time">${escapeHtml(c.time)}</span>` : ''}
                        ${c.likes ? `<span class="detail-comment-likes">♥ ${escapeHtml(String(c.likes))}</span>` : ''}
                      </div>
                      <div class="detail-comment-text">${escapeHtml(c.text || '')}</div>
                      ${Array.isArray(c.replies) && c.replies.length > 0 ? `
                        <div class="detail-comment-replies">
                          ${c.replies.map(r => `
                            <div class="detail-comment-reply">
                              <span class="detail-comment-author">${escapeHtml(r.author || '匿名')}</span>${r.time ? ` <span class="detail-comment-time">${escapeHtml(r.time)}</span>` : ''}：<span>${escapeHtml(r.text || '')}</span>
                            </div>
                          `).join('')}
                        </div>
                      ` : ''}
                    </div>
                  </div>
                `;
              }).join('')}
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
    root.querySelector('#detail-retry-load')?.addEventListener('click', () => renderDetail(root, { ...params, forceRefresh: true }));
    root.querySelector('#detail-verify-web')?.addEventListener('click', async () => {
      const errSrc = findSourceById(detail.playSourceId || detail.sourceId);
      if (!errSrc) return;
      const targetUrl = (/^https?:\/\//i.test(detail.externalUrl || '') ? detail.externalUrl : '') || await resolveSourceBaseUrlAsync(errSrc);
      if (!targetUrl) {
        showToast('未解析到该内容源站点地址');
        return;
      }
      const res = await callHost('browser.loginWeb', {
        url: targetUrl,
        title: `${errSrc?.name || '内容源'} · 网页验证`,
        proxyUrl: state.settings.httpProxy || undefined
      });
      if (res?.ok) {
        try {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith(`mht_ss_${errSrc.id}_sess_`)) localStorage.removeItem(k);
          }
        } catch { }
        showToast(`已完成校验并同步 ${res.cookieCount || 0} 条 Cookie，正在重新加载...`);
        renderDetail(root, { ...params, forceRefresh: true });
      }
    });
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
            renderDetail(root, { ...params, forceRefresh: true });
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
    root.querySelector('#detail-sort-ep')?.addEventListener('click', () => { reverseOrder = !reverseOrder; epRangeIndex = 0; saveSessionSnapshot(); draw(); });
    root.querySelector('#detail-ep-expand')?.addEventListener('click', () => { epExpandedAll = !epExpandedAll; draw(); });
    root.querySelectorAll('[data-ep-range]').forEach(btn => {
      btn.addEventListener('click', () => { epRangeIndex = Number(btn.dataset.epRange); draw(); });
    });
    const epSearchInput = root.querySelector('#detail-ep-search');
    if (epSearchInput) {
      epSearchInput.addEventListener('input', (e) => {
        epSearchQuery = e.target.value;
        const pos = epSearchInput.selectionStart || epSearchQuery.length;
        draw();
        const nextInp = root.querySelector('#detail-ep-search');
        if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(pos, pos); }
      });
      epSearchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const num = parseInt(epSearchQuery.trim(), 10);
          if (num > 0 && num <= rawEpisodes.length) {
            const chunkSize = rawEpisodes.length > 300 ? 100 : 50;
            const targetDispIdx = reverseOrder ? (rawEpisodes.length - num) : (num - 1);
            epSearchQuery = '';
            epExpandedAll = false;
            epRangeIndex = Math.max(0, Math.floor(targetDispIdx / chunkSize));
            draw();
            root.querySelector(`[data-ep-idx="${num - 1}"]`)?.focus();
          }
        }
      });
    }
    root.querySelector('#detail-ep-search-clear')?.addEventListener('click', () => { epSearchQuery = ''; draw(); });

    root.querySelector('#detail-fav-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const added = await toggleFavorite(detail, true);
      showToast(added ? '已加入收藏' : '已取消收藏');
      saveSessionSnapshot();
      const iconHost = btn?.querySelector('span');
      const labelHost = btn?.querySelectorAll('span')?.[1];
      if (iconHost) iconHost.innerHTML = added ? SVG_HEART_FILLED : SVG_HEART_EMPTY;
      if (labelHost) labelHost.textContent = added ? '已收藏' : '收藏';
      if (added && btn) triggerHeartBurst(btn);
    });

    root.querySelector('#detail-play-btn')?.addEventListener('click', () => {
      if (hasLines && rawEpisodes.length > 0) {
        const resumeIdx = hist?.episodeTitle ? rawEpisodes.findIndex(e => e.title === hist.episodeTitle) : -1;
        playEpisode(resumeIdx >= 0 ? resumeIdx : 0, hist?.positionSec || 0);
      } else if (loadError) {
        renderDetail(root, { ...params, forceRefresh: true });
      } else if (isPostOnly) {
        openOriginalPost();
      } else {
        openFindSourcesModal(detail, applyMountedSource);
      }
    });
    root.querySelector('#detail-post-btn')?.addEventListener('click', openOriginalPost);
    root.querySelector('#detail-copy-article')?.addEventListener('click', async () => {
      const plain = (detail.article || [])
        .filter(b => b.type === 'text' && b.text)
        .map(b => b.text)
        .join('\n\n');
      if (!plain) return;
      try {
        await navigator.clipboard.writeText(plain);
        showToast('已复制帖子正文');
      } catch {
        showToast('复制失败，请手动划选文本复制');
      }
    });
    root.querySelectorAll('[data-search-tag]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.searchTag || '';
        if (!tag) return;
        pushRoute({
          name: 'search',
          params: { initialQuery: tag, sourceId: detail.sourceId, sourceName: srcName }
        });
      });
    });
    root.querySelectorAll('[data-article-link-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const blk = (detail.article || [])[Number(btn.dataset.articleLinkIdx)];
        if (!blk) return;
        if (blk.targetId) {
          pushRoute({
            name: 'detail',
            params: { item: { id: blk.targetId, sourceId: detail.sourceId, title: blk.text || detail.title } }
          });
        } else if (blk.url) {
          callHost('browser.loginWeb', {
            url: blk.url,
            title: blk.text || detail.title,
            mode: 'reader',
            proxyUrl: state.settings.httpProxy || undefined
          });
        }
      });
    });
    root.querySelectorAll('[data-article-ep-id]').forEach(card => {
      card.addEventListener('click', () => {
        const epId = card.dataset.articleEpId || '';
        const seq = Number(card.dataset.articleVidSeq || 0);
        if (!hasLines || rawEpisodes.length === 0) {
          showToast('当前视频暂不可播放');
          return;
        }
        let idx = rawEpisodes.findIndex(e =>
          (epId && (String(e.id || '').includes(epId) || String(e.link || '').includes(epId)))
        );
        if (idx < 0) idx = Math.min(seq, rawEpisodes.length - 1);
        playEpisode(Math.max(0, idx));
      });
    });
    root.querySelectorAll('[data-prevnext-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nid = btn.dataset.prevnextId;
        if (!nid) return;
        pushRoute({
          name: 'detail',
          params: { item: { id: nid, sourceId: detail.sourceId, title: btn.dataset.prevnextTitle || detail.title } }
        });
      });
    });
    root.querySelectorAll('[data-article-img]').forEach(fig => {
      fig.addEventListener('click', () => {
        const imgs = (detail.article || []).filter(b => b.type === 'image' && b.image).map(b => b.image);
        if (imgs.length) openArtworkViewer(detail.title, { posters: imgs, backdrops: [], logos: [] }, 'posters');
      });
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
        const res = await enqueueEpisodeDownload(detail, rawEpisodes[0]);
        if (res?.ok) showToast(`已加入下载队列：${detail.title}`);
      } else {
        const curLineName = (detail.lines || [])[activeLine]?.name || '';
        openBatchDownloadModal(detail, rawEpisodes, curLineName);
      }
    });

    root.querySelectorAll('[data-line-idx]').forEach(btn => {
      btn.addEventListener('click', () => { activeLine = Number(btn.dataset.lineIdx); epRangeIndex = -1; epSearchQuery = ''; saveSessionSnapshot(); draw(); });
    });
    root.querySelectorAll('[data-ep-idx]').forEach(btn => {
      btn.addEventListener('click', () => playEpisode(Number(btn.dataset.epIdx)));
    });
    const findSeasonEpIdx = (epList, epNum) => {
      if (!Array.isArray(epList) || epList.length === 0) return -1;
      const idx = epList.findIndex(e => {
        const m = String(e.title || '').match(/(?:第\s*0*(\d+)\s*[集话期]|(?:EP?|E)\s*0*(\d+)|^0*(\d+)$)/i);
        return m && Number(m[1] || m[2] || m[3] || 0) === epNum;
      });
      if (idx >= 0) return idx;
      return Math.max(0, Math.min(epNum - 1, epList.length - 1));
    };
    const buildSeasonQuery = () => {
      const base = cleanMediaTitle(detail.title);
      return (activeSeason && activeSeason > 1) ? `${base} 第${activeSeason}季` : base;
    };
    root.querySelectorAll('[data-collection-idx]').forEach(el => {
      el.addEventListener('click', () => {
        const part = detail.collection?.parts?.[Number(el.dataset.collectionIdx)];
        if (part && !part.isCurrent) {
          pushRoute({ name: 'detail', params: { item: part } });
        }
      });
    });
    root.querySelector('#detail-match-season')?.addEventListener('click', () => {
      openFindSourcesModal(detail, applyMountedSource, { initialQuery: buildSeasonQuery() });
    });
    root.querySelectorAll('[data-season-ep-num]').forEach(card => {
      card.addEventListener('click', () => {
        const epNum = Number(card.dataset.seasonEpNum || 1);
        if (hasLines && rawEpisodes.length > 0) {
          const idx = findSeasonEpIdx(rawEpisodes, epNum);
          if (idx >= 0) playEpisode(idx);
          return;
        }
        showToast(`请选择片源后自动播放第 ${epNum} 集`);
        openFindSourcesModal(detail, (mounted) => {
          applyMountedSource(mounted, true, true);
          const eps = (mounted.lines?.[0]?.episodes) || [];
          const idx = findSeasonEpIdx(eps, epNum);
          if (idx >= 0) playEpisode(idx);
        }, { initialQuery: buildSeasonQuery() });
      });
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
    const applyCustomArtwork = async (kind, url) => {
      if (kind === 'reset') {
        const restored = await setCustomArtwork(detail.title, detail.year || '', { clear: true });
        detail.poster = restored?.poster || detail._defaultPoster || baseItem.poster || '';
        detail.backdrop = restored?.backdrop || detail._defaultBackdrop || '';
        detail._hasTrueBackdrop = Boolean(detail.backdrop && detail.backdrop !== detail.poster);
        detail._hasCustomArtwork = false;
        saveSessionSnapshot();
        draw();
        showToast('已恢复默认海报与背景');
        return;
      }
      if (!url) return;
      if (!detail._defaultPoster && detail.poster) detail._defaultPoster = detail.poster;
      if (!detail._defaultBackdrop && detail.backdrop) detail._defaultBackdrop = detail.backdrop;
      if (kind === 'poster') {
        await setCustomArtwork(detail.title, detail.year || '', { customPoster: url });
        detail.poster = url;
        showToast('已设为封面海报');
      } else if (kind === 'backdrop') {
        await setCustomArtwork(detail.title, detail.year || '', { customBackdrop: url });
        detail.backdrop = url;
        detail._hasTrueBackdrop = true;
        showToast('已设为详情页背景');
      }
      detail._hasCustomArtwork = true;
      saveSessionSnapshot();
      draw();
    };

    const showArtContextMenu = (x, y, imgUrl) => {
      document.querySelectorAll('.pc-sb-ctx-menu').forEach(m => m.remove());
      const menu = document.createElement('div');
      menu.className = 'pc-sb-ctx-menu';
      menu.style.left = `${Math.min(x, window.innerWidth - 200)}px`;
      menu.style.top = `${Math.min(y, window.innerHeight - 160)}px`;
      const addItem = (label, danger, onClick) => {
        const b = document.createElement('button');
        b.className = `pc-sb-ctx-item ${danger ? 'is-danger' : ''}`;
        b.textContent = label;
        b.addEventListener('click', (ev) => {
          ev.stopPropagation();
          menu.remove();
          onClick();
        });
        menu.appendChild(b);
      };
      addItem('设为封面海报', false, () => applyCustomArtwork('poster', imgUrl));
      addItem('设为详情页背景', false, () => applyCustomArtwork('backdrop', imgUrl));
      const curArt = getCachedArtwork(detail.title, detail.year || '');
      if (detail._hasCustomArtwork || curArt?.customPoster || curArt?.customBackdrop) {
        const sep = document.createElement('div');
        sep.className = 'pc-sb-ctx-divider';
        menu.appendChild(sep);
        addItem('恢复默认海报 / 背景', true, () => applyCustomArtwork('reset', ''));
      }
      document.body.appendChild(menu);
      const close = () => { menu.remove(); window.removeEventListener('click', close); window.removeEventListener('contextmenu', close); };
      setTimeout(() => { window.addEventListener('click', close); window.addEventListener('contextmenu', close); }, 10);
    };

    root.querySelectorAll('[data-open-art]').forEach(el => {
      el.addEventListener('click', () => openArtworkViewer(detail.title, detail.artwork, activeArtTab, { onApplyArtwork: applyCustomArtwork }));
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const artIdx = Number(el.dataset.openArt || 0);
        const imgUrl = (detail.artwork[activeArtTab] || [])[artIdx] || '';
        if (imgUrl) showArtContextMenu(e.clientX, e.clientY, imgUrl);
      });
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
    refreshLiquidGlass();
  };

  function applyMountedSource(mounted, silent = false, isManual = true) {
    detail.lines = mounted.lines || [];
    detail.playSourceId = mounted.sourceId;
    detail.playSourceName = mounted.sourceName;
    detail.preferredPlaySourceId = mounted.sourceId;
    detail.preferredPlaySourceName = mounted.sourceName;
    const totalEps = detail.lines.reduce((sum, l) => sum + (l.episodes?.length || 0), 0);
    const nextMeta = stripLeadingSourcePrefix(mounted.remark || '', mounted.sourceName)
      || (totalEps > 0 ? `共 ${totalEps} 集` : '');
    if (nextMeta) {
      detail.metaLine = nextMeta;
      detail.preferredPlayRemark = nextMeta;
    }
    if (isManual) manualSourceLocked = true;
    activeLine = 0;
    reverseOrder = false;
    updateFavoritePreferredSource(detail, {
      preferredPlaySourceId: detail.preferredPlaySourceId,
      preferredPlaySourceName: detail.preferredPlaySourceName,
      preferredPlayRemark: detail.preferredPlayRemark,
      lines: detail.lines
    }).catch(() => {});
    saveSessionSnapshot();
    draw();
    if (!silent) showToast(`已挂载「${mounted.sourceName}」· ${detail.lines.length} 条线路`);
  }

  async function autoFindBestSource() {
    if (manualSourceLocked || detail.lines.length > 0 || detail.isLive || detail.isAudio || detail.isSquare) return;
    if (isCommunityPost(detail)) return;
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
          applyMountedSource({ sourceId: m.sourceId, sourceName: m.sourceName, lines: m.lines, remark: m.remark }, true, false);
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
              applyMountedSource({ sourceId: m.sourceId, sourceName: m.sourceName, lines: d.lines, remark: m.remark }, true, false);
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
      if (mounted || manualSourceLocked || !isAlive() || detail.lines.length > 0) return false;
      if (!m?.lines?.length || isLikelyTrailer(m.title)) return false;
      mounted = true;
      autoFinding = false;
      applyMountedSource({ sourceId: m.sourceId, sourceName: m.sourceName, lines: m.lines, remark: m.remark }, true, false);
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

  async function playEpisode(epIdx, resumePositionSec = 0) {
    const episodes = detail.lines[activeLine]?.episodes || [];
    const targetEp = episodes[epIdx];
    if (targetEp?.isWebPlayPage && !/\.(m3u8|mp4|flv)(\?|$)/i.test(targetEp.url)) {
      showToast('正在解析网页视频流...');
      try {
        const srcObj = findSourceById(detail.playSourceId || detail.sourceId);
        const resolved = await resolveWebEpisodeStream(srcObj, targetEp);
        targetEp.url = resolved.url;
        targetEp.headers = resolved.headers || {};
        targetEp.isWebPlayPage = false;
      } catch (err) {
        showToast(err?.message || '解析视频流失败');
        return;
      }
    }
    const playItem = {
      ...detail,
      originSourceId: detail.originSourceId || detail.sourceId,
      originId: detail.originId || detail.id,
      playSourceId: detail.playSourceId || detail.sourceId,
      sourceId: detail.playSourceId || detail.sourceId,
      isLive: detail.isLive || !!targetEp?.isLive
    };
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
    if (isCommunityPost(detail)) return;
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
        collection: detail.collection || tmdb.collection || null,
        recommendations: detail.recommendations?.length ? detail.recommendations : (tmdb.recommendations || []),
        trailers: detail.trailers?.length ? detail.trailers : (tmdb.trailers || []),
        externalUrl: detail.externalUrl || tmdb.externalUrl || ''
      };
      if (detail.seasons.length > 0 && activeSeason === null) {
        activeSeason = detail.seasons[0].seasonNumber;
        seasonEpisodes = await loadTmdbSeason(tmdb.id, activeSeason).catch(() => []);
      }
      if (state.route?.name === 'detail') {
        saveSessionSnapshot(true);
        draw();
      }
    } catch { }
  }

  draw();
  if (cachedSession?.loaded) {
    const needsTmdbBackfill = !detail.isLive && !detail.isAudio && !detail.isSquare && !isCommunityPost(detail)
      && (!(detail.cast?.length) || !(detail.artwork?.posters?.length || detail.artwork?.backdrops?.length) || !detail.backdrop);
    if (needsTmdbBackfill) {
      if (baseItem.sourceId === 'tmdb') {
        loadTmdbDetail(baseItem.mediaType || 'movie', baseItem.id).then(async (full) => {
          if (!full || !isAlive()) return;
          detail = {
            ...full,
            ...detail,
            backdrop: detail.backdrop || full.backdrop || '',
            _hasTrueBackdrop: Boolean(detail.backdrop || full.backdrop || detail._hasTrueBackdrop),
            poster: detail.poster || full.poster || '',
            logoUrl: detail.logoUrl || full.logoUrl || '',
            cast: detail.cast?.length ? detail.cast : (full.cast || []),
            seasons: detail.seasons?.length ? detail.seasons : (full.seasons || []),
            artwork: (detail.artwork?.posters?.length || detail.artwork?.backdrops?.length) ? detail.artwork : (full.artwork || { posters: [], backdrops: [], logos: [] }),
            recommendations: detail.recommendations?.length ? detail.recommendations : (full.recommendations || []),
            trailers: detail.trailers?.length ? detail.trailers : (full.trailers || []),
            collection: detail.collection || full.collection || null
          };
          if (detail.seasons.length > 0 && activeSeason === null) {
            activeSeason = detail.seasons[0].seasonNumber;
            seasonEpisodes = await loadTmdbSeason(detail.id, activeSeason).catch(() => []);
          }
          if (isAlive()) {
            saveSessionSnapshot(true);
            draw();
          }
        }).catch(() => {});
      } else {
        enrichWithTmdb();
      }
    }
    return;
  }

  try {
    if (baseItem.sourceId === 'tmdb') {
      const full = await loadTmdbDetail(baseItem.mediaType || 'movie', baseItem.id);
      const keepLines = manualSourceLocked ? detail.lines : (full?.lines || detail.lines);
      const keepPlayId = manualSourceLocked ? detail.playSourceId : 'tmdb';
      const keepPlayName = manualSourceLocked ? detail.playSourceName : detail.playSourceName;
      const keepMeta = manualSourceLocked ? detail.metaLine : (full?.metaLine || detail.metaLine);
      detail = { ...detail, ...full, lines: keepLines, playSourceId: keepPlayId, playSourceName: keepPlayName, metaLine: keepMeta };
      if (detail.seasons.length > 0) {
        activeSeason = detail.seasons[0].seasonNumber;
        seasonEpisodes = await loadTmdbSeason(detail.id, activeSeason).catch(() => []);
      }
    } else if (baseItem.sourceId === 'zhuixin') {
      const full = await loadZhuixinDetail(baseItem.id);
      if (full) {
        detail = {
          ...detail,
          ...full,
          lines: manualSourceLocked ? detail.lines : (full.lines || detail.lines),
          playSourceId: manualSourceLocked ? detail.playSourceId : 'zhuixin',
          playSourceName: manualSourceLocked ? detail.playSourceName : detail.playSourceName
        };
      }
      enrichWithTmdb();
    } else if (baseItem.raw && baseItem.raw.vod_play_url) {
      if (!manualSourceLocked)
        detail.lines = parseVodPlayUrls(baseItem.raw.vod_play_from, baseItem.raw.vod_play_url);
      detail.overview = baseItem.raw.vod_content?.replace(/<[^>]+>/g, '') || detail.overview;
      enrichWithTmdb();
    } else {
      const jsSrc = findSourceById(baseItem.sourceId);
      if (jsSrc && jsSrc.url && !jsSrc.code && state.sources.web?.some(w => w.id === jsSrc.id)) {
        const res = await loadWebSourceDetail(jsSrc, baseItem);
        if (res) {
          detail = {
            ...detail,
            ...res,
            lines: manualSourceLocked ? detail.lines : (res.lines || detail.lines),
            playSourceId: manualSourceLocked ? detail.playSourceId : baseItem.sourceId
          };
        }
      } else if (jsSrc) {
        const res = await loadJsSourceDetail(jsSrc, baseItem);
        if (res) {
          detail = {
            ...detail,
            ...res,
            lines: manualSourceLocked ? detail.lines : (res.lines || detail.lines),
            playSourceId: manualSourceLocked ? detail.playSourceId : baseItem.sourceId,
            playSourceName: manualSourceLocked ? detail.playSourceName : detail.playSourceName
          };
        }
      }
      enrichWithTmdb();
    }
  } catch (e) {
    console.warn('detail load error', e);
    loadError = formatSourceError(e);
    if (detail.overview === '正在加载详情...') {
      detail.overview = '详情加载失败，请点击重试。';
    }
  } finally {
    loadingDetail = false;
    if (isAlive()) {
      saveSessionSnapshot(true);
      draw();
      if (!manualSourceLocked && !loadError && detail.lines.length === 0) autoFindBestSource();
    }
  }
}

function cleanDownloadError(err) {
  const raw = String(err?.message || err || '').trim();
  if (!raw) return '暂不支持下载';
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const obj = JSON.parse(jsonMatch[0]);
      if (obj?.message) return String(obj.message);
    } catch { }
  }
  return raw.replace(/^[A-Z0-9_]+:\s*/i, '').slice(0, 80);
}

function pickBestDownloadStream(streams) {
  if (!Array.isArray(streams) || streams.length === 0) return null;
  const valid = streams.filter(s => s && (s.url || s.manifest));
  if (valid.length === 0) return null;
  const score = (s) => {
    const label = `${s.quality || ''} ${s.name || ''} ${s.title || ''} ${s.url || ''}`.toUpperCase();
    let v = 50;
    if (/4K|2160|UHD/.test(label)) v = 400;
    else if (/2K|1440/.test(label)) v = 300;
    else if (/蓝光|藍光|1080/.test(label)) v = 200;
    else if (/720|超清/.test(label)) v = 100;
    if (s.url && /\.(MP4|MKV)(\?|$)/i.test(s.url)) v += 10;
    return v;
  };
  return [...valid].sort((a, b) => score(b) - score(a))[0];
}

async function enqueueEpisodeDownload(detail, ep, { silent = false } = {}) {
  if (!ep?.url && !ep?.link) {
    logDiag('warn', 'download', `${detail.title} (${ep?.title || '未知集'}): 暂无可下载资源`);
    if (!silent) showToast('暂无可下载资源');
    return { ok: false, error: '暂无可下载资源' };
  }
  let dlUrl = ep.url || '';
  let dlHeaders = ep.headers || {};
  let dlManifest = '';
  let dlBaseUrl = '';
  const srcId = detail.playSourceId || detail.sourceId;
  if (!dlUrl && ep.link) {
    const src = findSourceById(srcId);
    if (src) {
      let resolved = [];
      let lastErr = null;
      try {
        resolved = await resolveJsSourcePlay(src, ep, { purpose: 'download' });
      } catch (e) {
        lastErr = e;
      }
      let picked = pickBestDownloadStream(resolved);
      if (!picked) {
        try {
          resolved = await resolveJsSourcePlay(src, ep, {});
          picked = pickBestDownloadStream(resolved);
        } catch (e2) {
          lastErr = lastErr || e2;
        }
      }
      if (picked?.cencDash || picked?.cenc) {
        const msg = '该源为加密防盗流，暂不支持离线下载';
        logDiag('warn', 'download', `${detail.title} (${ep.title}): ${msg}`);
        if (!silent) showToast(`${ep.title}：${msg}`);
        return { ok: false, error: msg };
      }
      if (picked && (picked.url || picked.manifest)) {
        dlUrl = picked.url || '';
        dlHeaders = picked.headers || {};
        dlManifest = picked.manifest || '';
        dlBaseUrl = picked.baseUrl || dlUrl;
      } else {
        const msg = cleanDownloadError(lastErr || '解析播放地址失败');
        logDiag('error', 'download', `${detail.title} (${ep.title}): ${msg}`);
        if (!silent) showToast(`下载解析失败 (${ep.title}): ${msg}`);
        return { ok: false, error: msg };
      }
    }
  }
  if (!dlUrl && !dlManifest) {
    logDiag('warn', 'download', `${detail.title} (${ep.title}): 不支持直链或 M3U8 下载`);
    if (!silent) showToast(`${ep.title} 不支持直链或 M3U8 下载`);
    return { ok: false, error: '不支持直链或 M3U8 下载' };
  }
  try {
    await callHost('downloads.start', {
      title: `${detail.title}_${ep.title}`,
      seriesTitle: detail.title,
      episodeTitle: ep.title,
      url: dlUrl,
      manifest: dlManifest || undefined,
      baseUrl: dlBaseUrl || undefined,
      headers: dlHeaders,
      poster: detail.poster
    });
    return { ok: true };
  } catch (err) {
    const msg = cleanDownloadError(err);
    logDiag('error', 'download', `${detail.title} (${ep.title}): 启动下载失败 - ${msg}`);
    if (!silent) showToast(`启动下载失败: ${msg}`);
    return { ok: false, error: msg };
  }
}

async function openBatchDownloadModal(detail, episodes, lineName = '') {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  let existingList = [];
  try { existingList = (await callHost('downloads.list')) || []; } catch { }
  const existingMap = new Map();
  for (const d of existingList) {
    const epKey = d.seriesTitle === detail.title && d.episodeTitle
      ? d.episodeTitle
      : (String(d.title || '').startsWith(`${detail.title}_`) ? String(d.title).slice(detail.title.length + 1) : '');
    if (epKey && !existingMap.has(epKey)) existingMap.set(epKey, d.status);
  }

  const isLockedEp = (ep) => {
    const st = existingMap.get(ep.title);
    return st === 'completed' || st === 'downloading' || st === 'queued';
  };

  const firstAvail = episodes.findIndex(ep => !isLockedEp(ep));
  const selected = new Set(firstAvail >= 0 ? [firstAvail] : []);
  let lastClickedIdx = firstAvail >= 0 ? firstAvail : 0;
  let rangeStart = 1;
  let rangeEnd = Math.min(episodes.length, 20);

  const render = () => {
    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="dl-batch-backdrop">
        <div class="sheet-card" style="max-width:620px;">
          <div class="sheet-handle"></div>
          <div class="sheet-head">
            <button class="sheet-done-btn" id="dl-batch-open-dir" style="justify-self:start;">打开目录</button>
            <div class="sheet-title" style="text-align:center;">
              <div>选择下载集数</div>
              <div style="font-size:11.5px;font-weight:400;color:var(--text-secondary);margin-top:2px;">
                ${lineName ? `${escapeHtml(lineName)} · ` : ''}共 ${episodes.length} 集
              </div>
            </div>
            <button class="sheet-done-btn" id="dl-batch-close">关闭</button>
          </div>
          <div class="sheet-body">
            <div class="dl-batch-tools">
              <button class="chip-btn" id="dl-act-avail" style="height:28px;font-size:12px;">全选未下</button>
              <button class="chip-btn" id="dl-act-first10" style="height:28px;font-size:12px;">前 10 集</button>
              <button class="chip-btn" id="dl-act-last10" style="height:28px;font-size:12px;">最新 10 集</button>
              <button class="chip-btn" id="dl-act-invert" style="height:28px;font-size:12px;">反选</button>
              <button class="chip-btn" id="dl-act-clear" style="height:28px;font-size:12px;">清空</button>
            </div>
            <div class="dl-range-row">
              <span>区间选集：第</span>
              <input id="dl-range-start" type="number" min="1" max="${episodes.length}" value="${rangeStart}" />
              <span>至</span>
              <input id="dl-range-end" type="number" min="1" max="${episodes.length}" value="${rangeEnd}" />
              <span>集</span>
              <button class="btn-tonal-pill" id="dl-range-apply" style="height:28px;padding:0 12px;font-size:12px;">选中区间</button>
            </div>
            <div class="episode-grid" style="max-height:46vh;overflow-y:auto;margin-bottom:14px;">
              ${episodes.map((ep, i) => {
                const st = existingMap.get(ep.title);
                const locked = st === 'completed' || st === 'downloading' || st === 'queued';
                const badge = st === 'completed' ? '已下' : (st === 'downloading' || st === 'queued' ? '队列' : '');
                return `
                  <button class="episode-chip ${selected.has(i) ? 'is-active' : ''} ${locked ? 'is-downloaded' : ''}" data-dl-ep="${i}" title="${locked ? '已在下载列表或已下载' : '点击选择，按住 Shift 可连选'}">
                    <span>${escapeHtml(ep.title)}</span>
                    ${badge ? `<span class="dl-ep-badge">${badge}</span>` : ''}
                  </button>
                `;
              }).join('')}
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
              <span style="font-size:12px;color:var(--text-muted);">提示：按住 Shift 点击可连续选集</span>
              <button class="btn-primary-pill" id="dl-batch-confirm" style="min-width:170px;">下载已选 (${selected.size} 集)</button>
            </div>
          </div>
        </div>
      </div>
    `;

    modalRoot.querySelector('#dl-batch-close')?.addEventListener('click', () => { modalRoot.innerHTML = ''; });
    modalRoot.querySelector('#dl-batch-open-dir')?.addEventListener('click', () => callHost('downloads.openFolder'));
    modalRoot.querySelector('#dl-batch-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'dl-batch-backdrop') modalRoot.innerHTML = '';
    });

    modalRoot.querySelector('#dl-act-avail')?.addEventListener('click', () => {
      selected.clear();
      episodes.forEach((ep, i) => { if (!isLockedEp(ep)) selected.add(i); });
      render();
    });
    modalRoot.querySelector('#dl-act-first10')?.addEventListener('click', () => {
      selected.clear();
      for (let i = 0; i < Math.min(10, episodes.length); i++) {
        if (!isLockedEp(episodes[i])) selected.add(i);
      }
      render();
    });
    modalRoot.querySelector('#dl-act-last10')?.addEventListener('click', () => {
      selected.clear();
      for (let i = Math.max(0, episodes.length - 10); i < episodes.length; i++) {
        if (!isLockedEp(episodes[i])) selected.add(i);
      }
      render();
    });
    modalRoot.querySelector('#dl-act-invert')?.addEventListener('click', () => {
      episodes.forEach((ep, i) => {
        if (isLockedEp(ep)) return;
        if (selected.has(i)) selected.delete(i);
        else selected.add(i);
      });
      render();
    });
    modalRoot.querySelector('#dl-act-clear')?.addEventListener('click', () => {
      selected.clear();
      render();
    });

    const applyRange = () => {
      const sVal = Number(modalRoot.querySelector('#dl-range-start')?.value || 1);
      const eVal = Number(modalRoot.querySelector('#dl-range-end')?.value || episodes.length);
      rangeStart = Math.max(1, Math.min(episodes.length, sVal));
      rangeEnd = Math.max(1, Math.min(episodes.length, eVal));
      const lo = Math.min(rangeStart, rangeEnd) - 1;
      const hi = Math.max(rangeStart, rangeEnd) - 1;
      for (let i = lo; i <= hi; i++) {
        if (!isLockedEp(episodes[i])) selected.add(i);
      }
      render();
    };
    modalRoot.querySelector('#dl-range-apply')?.addEventListener('click', applyRange);
    modalRoot.querySelector('#dl-range-end')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') applyRange();
    });

    modalRoot.querySelectorAll('[data-dl-ep]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const idx = Number(btn.dataset.dlEp);
        if (isLockedEp(episodes[idx])) return showToast('该集已在下载队列或已下载');
        if (e.shiftKey && lastClickedIdx !== null && lastClickedIdx >= 0 && lastClickedIdx < episodes.length) {
          const lo = Math.min(lastClickedIdx, idx);
          const hi = Math.max(lastClickedIdx, idx);
          const targetAdd = !selected.has(idx);
          for (let k = lo; k <= hi; k++) {
            if (isLockedEp(episodes[k])) continue;
            if (targetAdd) selected.add(k);
            else selected.delete(k);
          }
        } else {
          if (selected.has(idx)) selected.delete(idx);
          else selected.add(idx);
        }
        lastClickedIdx = idx;
        render();
      });
    });

    modalRoot.querySelector('#dl-batch-confirm')?.addEventListener('click', async () => {
      if (selected.size === 0) return showToast('请至少选择一集');
      const indices = [...selected].sort((a, b) => a - b);
      modalRoot.innerHTML = '';
      showToast(`正在解析并加入 ${indices.length} 个下载任务...`);

      let ok = 0;
      let fail = 0;
      let firstErr = '';
      let cursor = 0;
      const workerCount = Math.min(3, indices.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < indices.length) {
          const idx = indices[cursor++];
          const res = await enqueueEpisodeDownload(detail, episodes[idx], { silent: true });
          if (res?.ok) {
            ok++;
          } else {
            fail++;
            if (!firstErr && res?.error) firstErr = res.error;
          }
        }
      });
      await Promise.all(workers);

      if (ok > 0 && fail === 0) {
        showToast(`已加入 ${ok} 个下载任务`);
      } else if (ok > 0 && fail > 0) {
        showToast(`已加入 ${ok} 个任务，${fail} 集解析失败`);
      } else {
        showToast(`下载失败：${firstErr || '该源暂不支持解析'}`, 3200);
      }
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

function openFindSourcesModal(detail, onMountSource, forceRefreshOrOpts = false) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  const opts = (typeof forceRefreshOrOpts === 'object' && forceRefreshOrOpts !== null)
    ? forceRefreshOrOpts
    : { forceRefresh: Boolean(forceRefreshOrOpts) };
  const forceRefresh = Boolean(opts.forceRefresh);
  const searchQuery = String(opts.initialQuery || detail.title || '').trim();
  const cacheKey = cleanMediaTitle(searchQuery).toLowerCase();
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
          <div id="find-src-status" style="font-size:12.5px;color:var(--text-secondary);margin-bottom:12px;">${useCache ? '已命中缓存结果 · 点击「刷新」可重新探测' : `正在从 ${totalSources} 个源中搜索《${escapeHtml(searchQuery)}》...`}</div>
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
            searchJsSource(jsSrc, searchQuery, 1),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000))
          ]);
          const latencyMs = Math.round(performance.now() - t0);
          for (const item of list.slice(0, 4)) {
            const score = scoreMatchCandidate(searchQuery, detail.year, item.title, item.subtitle);
            if (score > 0 || item.title.toLowerCase().includes(searchQuery.toLowerCase())) {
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
          const url = `${vod.url}${vod.url.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(searchQuery)}`;
          const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 6, proxyUrl: state.settings.httpProxy || undefined });
          const latencyMs = Math.round(performance.now() - t0);
          const data = parseVodResponse(res.body);
          for (const v of data.list || []) {
            const lines = parseVodPlayUrls(v.vod_play_from, v.vod_play_url);
            const score = scoreMatchCandidate(searchQuery, detail.year, v.vod_name, v.vod_year);
            if (score > 0 || (v.vod_name || '').toLowerCase().includes(searchQuery.toLowerCase())) {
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

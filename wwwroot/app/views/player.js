import { state, notify, pushHistory, updateFavoritePreferredSource, saveSettings, popRoute, clearRoutes, normalizeMediaTitle, THEME_COLORS, normalizeThemeColor, resolveEffectiveThemeColor } from '../core/state.js';
import { syncDetailMountedSource } from './detail.js';
import { svgIcon } from '../components/icons.js';
import { callHost, onHostEvent, showToast } from '../core/bridge.js';
import { findSourceById, resolveJsSourcePlay, loadJsSourceDetail, loadJsSourceProgrammes, buildMediaProxyUrl, registerMemoryHls, updateMemoryHls, invokeMediaPlaylist, invokeJsSource, createSourceHlsLoader, searchJsSource, parseVodResponse } from '../core/source-runtime.js';
import { groupProgrammesByDate, getReminders, toggleReminder, loadXmltvProgrammes, testLineLatency } from '../core/m3u.js';
import { searchDandanEpisodes, fetchDandanComments, fetchNativeDanmaku, getSavedDanmakuMatch, saveDanmakuMatch } from '../core/danmaku.js';
import { scoreMatchCandidate } from '../core/matcher.js';
import { logDiag, formatSourceError } from '../core/diagnostics.js';
import { escapeHtml } from '../components/poster-card.js';
import { setActiveSettingsSection } from './settings.js';
import { refreshLiquidGlass } from '../components/liquid-glass.js';

const SVG_PREV = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="19 20 9 12 19 4 19 20"/><rect x="5" y="4" width="2.5" height="16" rx="1"/></svg>`;
const SVG_NEXT = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 4 15 12 5 20 5 4"/><rect x="16.5" y="4" width="2.5" height="16" rx="1"/></svg>`;
const SVG_PLAY = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
const SVG_PAUSE = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`;
const SVG_LOCK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
const SVG_UNLOCK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.6"/></svg>`;
const SVG_VOL = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>`;
const SVG_PIP = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="14" rx="2"/><rect x="12" y="10" width="7" height="5" rx="1" fill="currentColor" stroke="none"/></svg>`;
const SVG_FULL = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
const SVG_EXIT_FULL = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

let activePlayerCleanup = null;
let activePlayerParams = null;
let drawerEpRangeIdx = -1;
let drawerEpQuery = '';

export function disposeActivePlayer() {
  window.__mhtPlayerHandleBack = null;
  document.getElementById('dm-pick-panel')?.remove();
  callHost('mpv.danmakuClear', {}).catch(() => {});
  if (activePlayerCleanup) {
    const fn = activePlayerCleanup;
    activePlayerCleanup = null;
    activePlayerParams = null;
    try { fn(); } catch { }
  }
}

export function renderPlayer(root, params) {
  if (activePlayerParams === params && root.querySelector('#player-shell')) {
    return;
  }
  disposeActivePlayer();
  activePlayerParams = params;
  callHost('webView.hide', { stopMedia: true }).catch(() => {});
  window.__mhtPauseBgAudio?.();

  const item = params.item;
  const origSourceId = item.originSourceId || item.sourceId;
  const origId = item.originId || item.id;
  const origDetailKey = `${origSourceId}:${origId}`;
  const curItemKey = `${item.sourceId}:${item.id}`;
  let lines = params.lines || [{ name: '默认线路', episodes: params.episodes || [] }];
  let lineIndex = params.lineIndex || 0;
  let episodes = lines[lineIndex]?.episodes || params.episodes || [];
  let epIndex = params.episodeIndex || 0;
  let drawerOpen = false;
  let drawerTab = item.isLive ? 'epg' : 'episodes';
  const prefetchedPlayMap = new Map();
  let prefetchingEpKey = '';
  let stageResizeObs = null;
  let playbackRate = Number(state.settings.defaultSpeed || 1.0);
  let aspectMode = state.settings.aspectMode || 'fit'; // fit | crop | stretch | pan
  let danmakuOn = !!state.settings.danmakuEnabled;
  let engine = (params.preferredEngine && state.hostPaths?.mpvAvailable) ? params.preferredEngine : (state.settings.playerEngine || 'web'); // web | mpv | mpv_hw
  let geekOn = !!state.settings.geekOverlay;
  let locked = false;
  let topMost = false;
  let hls = null;
  let hudTimer = null;
  let saveTimer = null;
  let seekSaveTimer = null;
  let seekDeltaTimer = null;
  let pendingSeekDelta = 0;
  let seekDeltaTarget = null;
  let seekLockUntil = 0;
  let mpvPollTimer = null;
  let liveManifestTimer = null;
  let danmakuList = [];
  let danmakuCursor = 0;
  let lastDanmakuEmitSec = -1;
  let danmakuLoadSeq = 0;
  let currentNativeDanmaku = null;
  const getActiveSource = () => findSourceById(item.playSourceId || item.sourceId);
  let epgGroups = [];
  let epgExpanded = new Set();
  let catchupRange = null;
  let resolvedStreams = [];
  let streamIndex = 0;
  let hlsLevels = [];
  let activeHlsLevel = -1;
  let autoSwitchedToMpv = false;
  let offMpvClick = null;
  let offMpvDblClick = null;
  let offMpvAction = null;
  let offWinState = null;
  let offWinStateChanged = null;
  let syncMpvBoundsFn = null;
  let disposed = false;
  let playSeq = 0;
  let switchSeq = 0;
  let isFullscreen = false;
  let errorOverlayActive = false;
  let userLiveShifted = false;
  let livePausedAt = 0;
  let noVideoTicks = 0;
  let autoSwitchedSoftDecode = false;
  const canonicalTitle = String(params.originTitle || item.title || '').trim();
  let lastDrawerScrollTop = 0;
  let currentVolume = typeof state.settings.playerVolume === 'number' ? state.settings.playerVolume : 1;
  let preMuteVolume = currentVolume > 0 ? currentVolume : 1;
  let miniBarEnabled = state.settings.miniProgressBar !== false;
  let osdTimer = null;
  let clockTimer = null;
  let openPopoverTag = '';
  let moreDropdownOpen = false;
  let switchDropdownOpen = false;
  let crossSourceMatches = [];
  let crossSourceLoadedKey = '';
  let crossSourceStatus = '';
  let crossSourceSearching = false;
  let switchingSourceIdx = -1;
  let lastValidPlaySec = Number(params.resumePositionSec || 0) > 3 ? Math.floor(Number(params.resumePositionSec)) : 0;
  let lineStatusMap = new Map();
  let switchingLineIdx = -1;
  let rollbackWatchdogTimer = null;
  let lsPrevInterp = null;
  let lsToggleBusy = false;
  let aspectOverride = state.settings.aspectOverride || 'auto';
  let videoZoom = Number(state.settings.videoZoom || 0);
  let audioDelaySec = 0;
  let subDelaySec = 0;
  let videoBrightness = 0;
  let videoContrast = 0;
  let videoSaturation = 0;
  let skipIntroPromptText = '';
  let skipIntroPromptTimer = null;
  let skipIntroShownForKey = '';
  let liveStallTicks = 0;
  let lastLiveTimePos = -1;
  let liveReconnectCount = 0;
  let lastGoodSnapshot = null;
  const pushSwitchSourcesToOverlay = (status, list) => {
    crossSourceStatus = status;
    callHost('mpv.updateSwitchSources', {
      status,
      items: list.map((m, i) => ({ index: i, title: m.title, sub: m.sub, latencyMs: m.latencyMs || 0, tags: m.tags || [] }))
    }).catch(() => {});
  };
  let nextPromptTimer = null;
  let nextPromptCountdown = 0;
  let nextPromptDismissed = false;
  let nextPromptPrefix = '';
  let movieEndedPromptActive = false;
  let movieEndedDismissed = false;
  let mpvTracksCache = { audio: [], sub: [] };
  let mpvState = { paused: false, timePos: 0, duration: 0, bufferedEnd: 0, width: 0, height: 0, dropped: 0 };

  const isMovieContent = (durSec = 0) => {
    if (item.isLive) return false;
    if (episodes.length <= 1) return true;
    if (item.mediaType === 'movie') return true;
    if (durSec > 4500 && episodes.length <= 6) {
      const epNumRe = /第?\s*\d+\s*[集话話期]|^0?\d{1,3}$|ep\.?\s*\d+/i;
      const curTitle = String(episodes[epIndex]?.title || '');
      const nxtTitle = String(episodes[epIndex + 1]?.title || '');
      if (!epNumRe.test(curTitle) && !epNumRe.test(nxtTitle)) return true;
    }
    return false;
  };

  const showKey = `${item.sourceId}:${item.id}`;
  const getShowSkip = () => state.settings.perShowSkip?.[showKey] || {
    intro: Number(state.settings.skipIntroSec || 0),
    outro: Number(state.settings.skipOutroSec || 0)
  };

  const normTitle = normalizeMediaTitle(item.title);
  const histEntry = state.history.find(h =>
    `${h.sourceId}:${h.id}` === showKey ||
    (!item.isLive && !h.isLive && normTitle && normalizeMediaTitle(h.title) === normTitle)
  );
  const curEpTitle = episodes[epIndex]?.title || '';
  const epMatchesHist = Boolean(
    histEntry &&
    (episodes.length <= 1 || histEntry.episodeIndex === epIndex || (curEpTitle && histEntry.episodeTitle === curEpTitle))
  );
  const histFinished = Boolean(
    histEntry && histEntry.durationSec > 60 && histEntry.positionSec >= histEntry.durationSec - 15
  );

  let pendingSeekSec = 0;
  if (params.resumePositionSec > 0) {
    pendingSeekSec = params.resumePositionSec;
  } else if (epMatchesHist && !histFinished && histEntry.positionSec > 3 && !item.isLive && state.settings.rememberProgress) {
    pendingSeekSec = histEntry.positionSec;
  } else if (getShowSkip().intro > 0 && !item.isLive) {
    pendingSeekSec = getShowSkip().intro;
  }

  const getCurTime = () => {
    if (engine !== 'web') return mpvState.timePos || 0;
    const v = root.querySelector('#video-el');
    return v ? (v.currentTime || 0) : 0;
  };
  const getDurTime = () => {
    if (engine !== 'web') return mpvState.duration || 0;
    const v = root.querySelector('#video-el');
    return v && isFinite(v.duration) ? v.duration : 0;
  };

  const getEffectivePlaySec = () => {
    if (item.isLive) return 0;
    const cur = Math.floor(getCurTime());
    const dur = Math.floor(getDurTime());
    if (dur > 0 && cur > 3) {
      lastValidPlaySec = cur;
      return cur;
    }
    return lastValidPlaySec;
  };

  const saveProgress = (force = false, allowZeroPos = false) => {
    if (item.sourceId === 'web_cinema' || String(item.sourceId || '').startsWith('web_')) return;
    const rawPos = item.isLive ? 0 : Math.floor(getCurTime());
    const rawDur = item.isLive ? 0 : Math.floor(getDurTime());
    if (!item.isLive && !allowZeroPos && rawDur <= 0) {
      if (!force || lastValidPlaySec <= 3) return;
    }
    const curPos = item.isLive ? 0 : ((rawDur > 0 && rawPos > 2) ? rawPos : (lastValidPlaySec > 0 ? lastValidPlaySec : (allowZeroPos ? 1 : 0)));
    if (!item.isLive && !force && curPos <= 2) return;
    if (!item.isLive && !allowZeroPos && curPos <= 0) return;
    pushHistory({
      ...item,
      sourceId: item.sourceId,
      playSourceId: item.sourceId,
      lines,
      episodeIndex: epIndex,
      lineIndex,
      episodeTitle: episodes[epIndex]?.title || '',
      positionSec: curPos,
      durationSec: rawDur > 0 ? rawDur : 0
    });
  };

  const setMpvModalGuard = (modalOpen) => {
    if (engine === 'web') return;
    callHost('mpv.setVisible', { visible: !modalOpen }).catch(() => {});
  };

  function setStatusOverlay(mode, text = '') {
    const ov = root.querySelector('#pl-status-overlay');
    if (!ov) return;
    const appEl = document.getElementById('app');
    errorOverlayActive = mode === 'error';
    if (mode === 'hidden') {
      ov.className = 'pl-status-overlay';
      ov.innerHTML = '';
      if (engine !== 'web') appEl?.classList.add('is-mpv-active');
      return;
    }
    appEl?.classList.remove('is-mpv-active');
    if (mode === 'loading') {
      ov.className = 'pl-status-overlay is-visible is-interactive';
      ov.innerHTML = `
        <div class="pl-spinner"></div>
        <div id="pl-loading-text" style="font-size:13.5px;color:#f5f5f7;">${escapeHtml(text)}</div>
        <button class="pl-pill-btn" id="pl-load-back" style="margin-top:4px;height:30px;color:#ffffff;background:rgba(255,255,255,0.14);border:1px solid rgba(255,255,255,0.22);">返回</button>
      `;
      ov.querySelector('#pl-load-back')?.addEventListener('click', () => {
        disposeActivePlayer();
        popRoute();
      });
      return;
    }
    if (mode === 'error') {
      ov.className = 'pl-status-overlay is-visible is-interactive';
      ov.innerHTML = `
        <div style="font-size:15px;font-weight:700;color:#fff;">播放遇到问题</div>
        <div style="font-size:13px;color:var(--text-secondary);max-width:460px;">${escapeHtml(text)}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:4px;">
          <button class="pl-pill-btn" id="pl-err-back">返回</button>
          <button class="pl-pill-btn is-active" id="pl-err-retry">重试当前线路</button>
          ${streamIndex + 1 < resolvedStreams.length ? `<button class="pl-pill-btn" id="pl-err-next-stream">切换备用清晰度</button>` : ''}
          ${lines.length > 1 ? `<button class="pl-pill-btn" id="pl-err-next-line">切换下一线路</button>` : ''}
          ${engine === 'web' && state.hostPaths?.mpvAvailable ? `<button class="pl-pill-btn" id="pl-err-mpv">切换 MPV 内核</button>` : ''}
          ${!item.isLive ? `<button class="pl-pill-btn" id="pl-err-switch-src">侧边栏换源</button>` : ''}
        </div>
      `;
      ov.querySelector('#pl-err-back')?.addEventListener('click', () => {
        disposeActivePlayer();
        popRoute();
      });
      ov.querySelector('#pl-err-retry')?.addEventListener('click', async () => {
        resolvedStreams = [];
        streamIndex = 0;
        prefetchedPlayMap.clear();
        if (!item.isLive) {
          setStatusOverlay('loading', '正在刷新剧集信息并重试...');
          await refreshCurrentSourceDetailAndMatchEp();
        }
        loadCurrentStream(false, { detailRefreshed: true });
      });
      ov.querySelector('#pl-err-next-stream')?.addEventListener('click', () => {
        streamIndex = (streamIndex + 1) % resolvedStreams.length;
        draw();
      });
      ov.querySelector('#pl-err-next-line')?.addEventListener('click', async () => {
        resolvedStreams = [];
        streamIndex = 0;
        lineIndex = (lineIndex + 1) % lines.length;
        const targetLine = lines[lineIndex];
        if ((!targetLine?.episodes || targetLine.episodes.length === 0) && targetLine?.id && item.sourceId) {
          setStatusOverlay('loading', `正在加载「${targetLine.name || '下一线路'}」...`);
          try {
            const src = getActiveSource();
            if (src) {
              const d = await loadJsSourceDetail(src, { ...item, lineId: targetLine.id });
              const loaded = d?.lines?.find(l => l.id === targetLine.id) || d?.lines?.[0];
              if (loaded?.episodes?.length) lines[lineIndex] = { ...targetLine, episodes: loaded.episodes };
            }
          } catch { }
        }
        episodes = lines[lineIndex]?.episodes || [];
        epIndex = Math.min(epIndex, Math.max(0, episodes.length - 1));
        if (episodes.length === 0) {
          setStatusOverlay('error', '该线路暂无可用剧集，请切换其他线路或换源');
          return;
        }
        draw();
      });
      ov.querySelector('#pl-err-switch-src')?.addEventListener('click', () => {
        drawerOpen = true;
        drawerTab = 'sources';
        ensureSwitchSourcesLoaded(false);
        draw();
      });
      ov.querySelector('#pl-err-mpv')?.addEventListener('click', () => {
        engine = 'mpv_hw';
        saveSettings({ playerEngine: engine });
        draw();
      });
    }
  }

  const draw = () => {
    const showHtmlDrawer = drawerOpen && (engine === 'web' || errorOverlayActive);
    document.getElementById('app')?.classList.toggle('has-player-drawer', showHtmlDrawer);
    document.getElementById('app')?.classList.remove('is-mpv-active');
    const ep = episodes[epIndex] || {};
    const aspectLabel = { fit: '适应', crop: '裁切', stretch: '拉伸', pan: '全景' }[aspectMode] || '适应';
    const engineLabel = { web: 'WebView2', mpv: 'MPV', mpv_hw: 'MPV 硬解' }[engine] || 'WebView2';
    const lineName = lines[lineIndex]?.name || '';

    root.innerHTML = `
      <div class="player-shell" id="player-shell" style="background:${engine === 'web' ? '#000' : 'transparent'};">
        <div class="player-stage" id="player-stage">
          <video id="video-el" class="player-video" style="${getAspectStyle(aspectMode)};${engine === 'web' ? '' : 'display:none;'}" autoplay playsinline></video>
          <div class="player-danmaku-layer" id="danmaku-layer" style="opacity:${(state.settings.danmakuOpacity || 85) / 100};height:${state.settings.danmakuArea || 50}%;"></div>
          <div class="pl-osd" id="pl-osd"></div>
          <div class="pl-status-overlay" id="pl-status-overlay"></div>
          <div class="pl-next-card" id="pl-next-card">
            <span id="pl-next-text" style="font-weight:600;">5 秒后播放下一集</span>
            <button class="pl-pill-btn is-active" id="pl-next-confirm" style="height:28px;">立即播放</button>
            <button class="pl-pill-btn" id="pl-next-cancel" style="height:28px;">取消</button>
          </div>
          <div class="pl-more-dropdown" id="pl-more-dropdown"></div>
          <div class="pl-more-dropdown" id="pl-switch-dropdown" style="right:88px;"></div>
          <button class="pl-edge-handle" id="pl-edge-handle" style="${engine === 'web' ? '' : 'display:none;'}" title="${drawerOpen ? '收起侧栏' : '展开选集 / 换源'}">${drawerOpen ? '收起 ›' : '‹ 选集'}</button>

          ${geekOn && engine === 'web' ? `
            <div id="pl-geek" style="position:absolute;top:64px;left:22px;padding:10px 14px;border-radius:10px;background:rgba(10,12,16,0.78);font-size:12px;color:#d6deeb;pointer-events:none;z-index:20;">
              <div>引擎: ${engineLabel} · 速度: ${playbackRate}x</div>
              <div>分辨率: <span id="gk-res">${mpvState.width || '-'}×${mpvState.height || '-'}</span> · 丢帧: <span id="gk-drop">${mpvState.dropped || 0}</span></div>
            </div>
          ` : ''}

          <div class="player-hud-top" style="${engine !== 'web' ? 'display:none;' : (locked ? 'opacity:0;pointer-events:none;' : '')}">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
              <button class="circle-icon-btn" id="pl-back" data-lg="pl-back" data-lg-radius="999" data-lg-bezel="12" data-lg-scale="28" aria-label="返回" style="width:38px;height:38px;flex:0 0 auto;">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
              </button>
              <div class="pl-title-pill" data-lg="pl-title" data-lg-radius="999" data-lg-bezel="14" data-lg-scale="28" style="min-width:0;display:inline-flex;align-items:center;gap:8px;max-width:min(580px,62vw);">
                <span id="pl-title-text" style="font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  ${escapeHtml(item.title)} · ${escapeHtml(ep.title || '正片')}${catchupRange ? ' (回看)' : ''}
                </span>
                ${lineName ? `<span class="pill-tag" style="flex:0 0 auto;">${escapeHtml(lineName)}</span>` : ''}
              </div>
            </div>
            <div class="player-ctrl-group" style="flex:0 0 auto;">
              <span class="pl-clock" id="pl-clock">${fmtClock()}</span>
              <button class="pl-pill-btn" id="pl-more-opts" data-lg="pl-more" data-lg-radius="999" data-lg-bezel="12" data-lg-scale="26">更多</button>
            </div>
          </div>

          <button class="pl-lock-btn" id="pl-lock" style="${engine !== 'web' ? 'display:none;' : ''}" title="${locked ? '解锁播放器' : '锁定播放器'}">${locked ? SVG_LOCK : SVG_UNLOCK}</button>

          <div class="player-hud-bottom" data-lg="player-dock" data-lg-radius="28" data-lg-bezel="20" data-lg-scale="26" data-lg-blur="3" style="${engine !== 'web' ? 'display:none;' : (locked ? 'opacity:0;pointer-events:none;' : '')}">
            <div class="player-seek-row">
              <span id="pl-cur" style="font-size:12px;min-width:44px;font-variant-numeric:tabular-nums;">00:00</span>
              <div class="player-seek-track" id="pl-seek-track">
                <div class="pl-seek-tip" id="pl-seek-tip">00:00</div>
                <div class="player-seek-rail">
                  <div class="player-seek-buf" id="pl-seek-buf"></div>
                  <div class="player-seek-fill" id="pl-seek-fill"></div>
                </div>
                <input id="pl-seek" class="player-seek-input" type="range" min="0" max="100" value="0" step="0.1" />
              </div>
              <span id="pl-dur" style="font-size:12px;min-width:44px;text-align:right;font-variant-numeric:tabular-nums;">${item.isLive && !catchupRange ? 'LIVE' : '00:00'}</span>
            </div>
            <div class="player-controls-row">
              <div class="player-ctrl-group">
                <button class="circle-icon-btn" id="pl-prev" title="上一集" style="width:36px;height:36px;">${SVG_PREV}</button>
                <button class="circle-icon-btn" id="pl-toggle" style="width:40px;height:40px;background:var(--accent-primary);color:var(--accent-primary-text);" title="播放/暂停">${SVG_PAUSE}</button>
                <button class="circle-icon-btn" id="pl-next" title="下一集" style="width:36px;height:36px;">${SVG_NEXT}</button>
                <div style="display:flex;align-items:center;gap:6px;margin-left:6px;color:var(--text-secondary);">
                  ${SVG_VOL}
                  <input id="pl-vol" type="range" min="0" max="1" step="0.05" value="${currentVolume}" style="width:76px;accent-color:var(--accent-primary);cursor:pointer;" />
                  <span id="pl-vol-pct" style="font-size:11.5px;color:rgba(255,255,255,0.82);min-width:34px;font-variant-numeric:tabular-nums;">${Math.round(currentVolume * 100)}%</span>
                </div>
              </div>
              <div class="player-ctrl-group">
                <div class="pl-popover-wrap" id="pl-stream-wrap" style="${resolvedStreams.length > 1 || hlsLevels.length > 1 ? '' : 'display:none;'}">
                  <button class="pl-pill-btn" id="pl-stream">${escapeHtml(getActiveStreamLabel())}</button>
                  <div class="pl-popover-menu" id="pl-stream-menu"></div>
                </div>
                <div class="pl-popover-wrap" id="pl-speed-wrap">
                  <button class="pl-pill-btn" id="pl-speed">${playbackRate}x</button>
                  <div class="pl-popover-menu" id="pl-speed-menu"></div>
                </div>
                <div class="pl-popover-wrap" id="pl-aspect-wrap">
                  <button class="pl-pill-btn" id="pl-aspect">${aspectLabel}</button>
                  <div class="pl-popover-menu" id="pl-aspect-menu"></div>
                </div>
                <button class="pl-pill-btn ${danmakuOn ? 'is-active' : ''}" id="pl-danmaku">弹幕</button>
                <div class="pl-popover-wrap" id="pl-engine-wrap">
                  <button class="pl-pill-btn" id="pl-engine">${engineLabel}</button>
                  <div class="pl-popover-menu" id="pl-engine-menu"></div>
                </div>
                <button class="pl-pill-btn ${drawerOpen ? 'is-active' : ''}" id="pl-drawer-toggle">${item.isLive ? '节目单' : '选集 / 换源'}</button>
                <button class="circle-icon-btn" id="pl-topmost" style="width:32px;height:32px;${topMost ? 'background:var(--accent-primary);color:var(--accent-primary-text);' : ''}" title="置顶小窗">${SVG_PIP}</button>
                <button class="circle-icon-btn" id="pl-fullscreen" style="width:32px;height:32px;" title="${isFullscreen ? '退出全屏 (Esc)' : '全屏 (F)'}">${isFullscreen ? SVG_EXIT_FULL : SVG_FULL}</button>
              </div>
            </div>
          </div>
          <div class="pl-mini-bar ${miniBarEnabled && !item.isLive && engine === 'web' ? 'is-enabled' : ''}" id="pl-mini-bar">
            <div class="pl-mini-buf" id="pl-mini-buf"></div>
            <div class="pl-mini-fill" id="pl-mini-fill"></div>
          </div>
        </div>

        ${drawerOpen && (engine === 'web' || errorOverlayActive) ? renderDrawer(lines, lineIndex, episodes, epIndex, item, drawerTab, epgGroups, epgExpanded, crossSourceMatches, crossSourceStatus, crossSourceSearching, switchingSourceIdx, lineStatusMap, switchingLineIdx, canonicalTitle, true) : ''}
      </div>
    `;

    bindEvents();
    refreshLiquidGlass();
    loadCurrentStream();
  };

  function bindEvents() {
    if (root._cleanupKeys) { root._cleanupKeys(); root._cleanupKeys = null; }
    const shell = root.querySelector('#player-shell');
    const stage = root.querySelector('#player-stage');
    const video = root.querySelector('#video-el');
    const seek = root.querySelector('#pl-seek');
    const seekFill = root.querySelector('#pl-seek-fill');
    const seekBuf = root.querySelector('#pl-seek-buf');
    const cur = root.querySelector('#pl-cur');
    const dur = root.querySelector('#pl-dur');
    const toggleBtn = root.querySelector('#pl-toggle');

    const showOsd = (text) => {
      if (engine !== 'web') {
        callHost('mpv.osd', { text }).catch(() => {});
        return;
      }
      const osd = root.querySelector('#pl-osd');
      if (!osd) return;
      osd.textContent = text;
      osd.classList.add('is-visible');
      clearTimeout(osdTimer);
      osdTimer = setTimeout(() => osd.classList.remove('is-visible'), 900);
    };

    const setVolume = (nextVol, persist = true) => {
      currentVolume = Math.max(0, Math.min(1, Math.round(nextVol * 100) / 100));
      if (currentVolume > 0) preMuteVolume = currentVolume;
      const volSlider = root.querySelector('#pl-vol');
      if (volSlider) volSlider.value = String(currentVolume);
      const volPctEl = root.querySelector('#pl-vol-pct');
      if (volPctEl) volPctEl.textContent = `${Math.round(currentVolume * 100)}%`;
      if (engine !== 'web') {
        const boost = Number(state.settings.audioBoost || 100);
        callHost('mpv.setProp', { name: 'volume', value: String(Math.round(currentVolume * boost)) });
      } else if (video) {
        video.volume = currentVolume;
      }
      if (persist) saveSettings({ playerVolume: currentVolume }, true);
      const effPct = engine !== 'web' ? Math.round(currentVolume * Number(state.settings.audioBoost || 100)) : Math.round(currentVolume * 100);
      showOsd(currentVolume <= 0.001 ? '已静音' : `音量 ${effPct}%`);
      syncMpvOverlay();
    };

    const toggleMute = () => {
      if (currentVolume > 0.001) setVolume(0, false);
      else setVolume(preMuteVolume > 0.05 ? preMuteVolume : 0.8, false);
    };

    const switchToEpisode = (targetIdx) => {
      if (targetIdx < 0) {
        showOsd('已是第一集');
        return;
      }
      if (targetIdx >= episodes.length) {
        showOsd('已是最后一集');
        return;
      }
      if (targetIdx === epIndex) return;
      if (!item.isLive) saveProgress(true);
      cancelAutoNext();
      catchupRange = null;
      epIndex = targetIdx;
      lastValidPlaySec = 0;
      resolvedStreams = [];
      streamIndex = 0;
      pendingSeekSec = 0;
      nextPromptDismissed = false;
      if (!item.isLive) saveProgress(true, true);
      const ep = episodes[epIndex] || {};
      const epLabel = ep.title || `第 ${epIndex + 1} 集`;
      const titleEl = root.querySelector('#pl-title-text');
      if (titleEl) titleEl.textContent = `${item.title} · ${ep.title || '正片'}`;
      loadCurrentStream(false);
      updateDrawer(true);
      syncMpvOverlay();
      showOsd(`正在播放：${epLabel}`);
    };

    const stepSpeed = (dir) => {
      const rates = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0];
      let idx = rates.indexOf(playbackRate);
      if (idx < 0) idx = 2;
      idx = Math.max(0, Math.min(rates.length - 1, idx + dir));
      playbackRate = rates[idx];
      setRate(playbackRate, true);
      const spBtn = root.querySelector('#pl-speed');
      if (spBtn) spBtn.textContent = `${playbackRate}x`;
      showOsd(`倍速 ${playbackRate}x`);
      syncMpvOverlay();
    };

    const syncWinControlsHide = (hudHidden) => {
      const appEl = document.getElementById('app');
      if (!appEl) return;
      appEl.classList.toggle('player-hud-hidden', Boolean(hudHidden && !drawerOpen && !openPopoverTag && !moreDropdownOpen && !switchDropdownOpen));
    };

    const syncMpvBounds = () => {
      if (engine === 'web') return;
      const st = root.querySelector('#player-stage');
      if (!st) return;
      const r = st.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      callHost('mpv.setBounds', {
        x: Math.round(r.left * dpr),
        y: Math.round(r.top * dpr),
        width: Math.max(100, Math.round(r.width * dpr)),
        height: Math.max(100, Math.round(r.height * dpr))
      }).catch(() => {});
    };
    syncMpvBoundsFn = syncMpvBounds;

    const bumpHud = () => {
      shell?.classList.remove('hud-hidden');
      syncWinControlsHide(false);
      clearTimeout(hudTimer);
      hudTimer = setTimeout(() => {
        if (openPopoverTag || moreDropdownOpen || switchDropdownOpen) return;
        shell?.classList.add('hud-hidden');
        syncWinControlsHide(true);
      }, 2500);
    };
    syncMpvBounds();
    if (stageResizeObs) { stageResizeObs.disconnect(); stageResizeObs = null; }
    if (stage && typeof ResizeObserver !== 'undefined') {
      stageResizeObs = new ResizeObserver(() => syncMpvBounds());
      stageResizeObs.observe(stage);
    }
    clockTimer = setInterval(() => {
      const clk = root.querySelector('#pl-clock');
      if (clk) clk.textContent = fmtClock();
    }, 15000);
    const edgeHandle = root.querySelector('#pl-edge-handle');
    stage?.addEventListener('mousemove', (e) => {
      bumpHud();
      if (edgeHandle) {
        const rect = stage.getBoundingClientRect();
        edgeHandle.classList.toggle('is-hint', rect.right - e.clientX <= 42);
      }
    });
    stage?.addEventListener('mouseleave', () => edgeHandle?.classList.remove('is-hint'));
    stage?.addEventListener('mousedown', bumpHud);

    let clickTimer = null;
    stage?.addEventListener('click', (e) => {
      if (e.target.closest('.player-hud-top, .player-hud-bottom, #pl-lock, #pl-edge-handle, .pl-popover-wrap, #pl-more-dropdown, #pl-switch-dropdown, #pl-next-card, .pl-status-overlay.is-interactive')) return;
      if (openPopoverTag) { closeAllPopovers(); return; }
      if (moreDropdownOpen) { closeMoreDropdown(); return; }
      if (switchDropdownOpen) { closeSwitchDropdown(); return; }
      if (engine === 'web' && drawerOpen) {
        drawerOpen = false;
        updateDrawer(true);
        bumpHud();
        return;
      }
      clearTimeout(clickTimer);
      clickTimer = setTimeout(() => {
        if (locked) { bumpHud(); return; }
        toggleBtn?.click();
        const pausedNow = engine !== 'web' ? !mpvState.paused : Boolean(video?.paused);
        showOsd(pausedNow ? '已暂停' : '继续播放');
        bumpHud();
      }, 220);
    });
    stage?.addEventListener('dblclick', (e) => {
      if (e.target.closest('.player-hud-top, .player-hud-bottom, #pl-lock, #pl-edge-handle, .pl-popover-wrap, #pl-more-dropdown, #pl-switch-dropdown, #pl-next-card, .pl-status-overlay.is-interactive')) return;
      clearTimeout(clickTimer);
      toggleFullscreenPlayer();
    });
    stage?.addEventListener('wheel', (e) => {
      if (e.target.closest('.pl-popover-menu, #pl-more-dropdown, #pl-switch-dropdown, .pl-status-overlay.is-interactive')) return;
      if (Math.abs(e.deltaY) > 0) {
        e.preventDefault();
        setVolume(currentVolume + (e.deltaY < 0 ? 0.05 : -0.05));
      }
    }, { passive: false });

    async function toggleFullscreenPlayer(enable) {
      const willEnter = typeof enable === 'boolean' ? enable : !isFullscreen;
      if (willEnter && drawerOpen) {
        drawerOpen = false;
        updateDrawer(false);
      }
      const arg = typeof enable === 'boolean' ? { enable } : {};
      try {
        const fs = await callHost('window.fullscreen', arg);
        isFullscreen = Boolean(fs);
        const fsBtn = root.querySelector('#pl-fullscreen');
        if (fsBtn) {
          fsBtn.innerHTML = isFullscreen ? SVG_EXIT_FULL : SVG_FULL;
          fsBtn.title = isFullscreen ? '退出全屏 (Esc)' : '全屏 (F)';
        }
        if (isFullscreen && drawerOpen) {
          drawerOpen = false;
          updateDrawer(true);
        }
        syncMpvOverlay();
      } catch { }
    }

    async function handleEscapeKey() {
      if (openPopoverTag) { closeAllPopovers(); return; }
      if (moreDropdownOpen) { closeMoreDropdown(); return; }
      if (switchDropdownOpen) { closeSwitchDropdown(); return; }
      if (isFullscreen) {
        await toggleFullscreenPlayer(false);
        showOsd('已退出全屏');
        return;
      }
      root.querySelector('#pl-back')?.click();
    }

    callHost('window.getState').then(st => {
      if (disposed) return;
      isFullscreen = Boolean(st?.fullscreen);
      if (isFullscreen && drawerOpen) {
        drawerOpen = false;
        updateDrawer(false);
      }
    }).catch(() => {});

    if (offWinState) offWinState();
    offWinState = onHostEvent('window.state', (st) => {
      if (disposed) return;
      if (typeof st?.fullscreen === 'boolean') {
        isFullscreen = st.fullscreen;
        const fsBtn = root.querySelector('#pl-fullscreen');
        if (fsBtn) {
          fsBtn.innerHTML = isFullscreen ? SVG_EXIT_FULL : SVG_FULL;
          fsBtn.title = isFullscreen ? '退出全屏 (Esc)' : '全屏 (F)';
        }
        if (isFullscreen && drawerOpen) {
          drawerOpen = false;
          updateDrawer(true);
        }
      }
      if (typeof st?.topMost === 'boolean') {
        topMost = st.topMost;
        const pmBtn = root.querySelector('#pl-topmost');
        if (pmBtn) {
          pmBtn.style.background = topMost ? 'var(--accent-primary)' : '';
          pmBtn.style.color = topMost ? 'var(--accent-primary-text)' : '';
        }
      }
      syncMpvOverlay();
    });
    if (offWinStateChanged) offWinStateChanged();
    offWinStateChanged = onHostEvent('window.stateChanged', (st) => {
      if (disposed) return;
      let dirty = false;
      if (typeof st?.fullscreen === 'boolean' && st.fullscreen !== isFullscreen) {
        isFullscreen = st.fullscreen;
        const fsBtn = root.querySelector('#pl-fullscreen');
        if (fsBtn) {
          fsBtn.innerHTML = isFullscreen ? SVG_EXIT_FULL : SVG_FULL;
          fsBtn.title = isFullscreen ? '退出全屏 (Esc)' : '全屏 (F)';
        }
        if (isFullscreen && drawerOpen) {
          drawerOpen = false;
          updateDrawer(true);
        }
        dirty = true;
      }
      if (typeof st?.topMost === 'boolean' && st.topMost !== topMost) {
        topMost = st.topMost;
        const pmBtn = root.querySelector('#pl-topmost');
        if (pmBtn) {
          pmBtn.style.background = topMost ? 'var(--accent-primary)' : '';
          pmBtn.style.color = topMost ? 'var(--accent-primary-text)' : '';
        }
        dirty = true;
      }
      if (dirty) syncMpvOverlay();
    });

    const onResize = () => syncMpvBounds();
    window.addEventListener('resize', onResize);
    if (offMpvClick) offMpvClick();
    if (offMpvDblClick) offMpvDblClick();
    if (offMpvAction) offMpvAction();
    offMpvClick = onHostEvent('mpv.click', () => { toggleBtn?.click(); bumpHud(); });
    offMpvDblClick = onHostEvent('mpv.dblclick', () => { toggleFullscreenPlayer(); });
    offMpvAction = onHostEvent('mpv.action', (act) => {
      if (!act?.action || disposed) return;
      switch (act.action) {
        case 'back': root.querySelector('#pl-back')?.click(); break;
        case 'escape': handleEscapeKey(); break;
        case 'openSwitchDrawer':
        case 'switchSource': openSwitchDrawer(); break;
        case 'openSwitchSource': {
          const cacheKey = `${item.sourceId || ''}:${item.id || ''}:${item.title || ''}`;
          if (crossSourceLoadedKey === cacheKey && (crossSourceMatches.length > 0 || crossSourceSearching || crossSourceStatus)) {
            pushSwitchSourcesToOverlay(crossSourceStatus || `跨源换源 · 共 ${crossSourceMatches.length} 条结果`, crossSourceMatches);
            break;
          }
          crossSourceLoadedKey = cacheKey;
          crossSourceSearching = true;
          pushSwitchSourcesToOverlay('正在搜索其他启用内容源...', []);
          startCrossSourceSearch((status, list) => {
            pushSwitchSourcesToOverlay(status, list);
          }).finally(() => { crossSourceSearching = false; });
          break;
        }
        case 'refreshSwitchSource': {
          if (crossSourceSearching) break;
          const cacheKey = `${item.sourceId || ''}:${item.id || ''}:${item.title || ''}`;
          crossSourceLoadedKey = cacheKey;
          crossSourceSearching = true;
          pushSwitchSourcesToOverlay('正在重新搜索可用内容源...', []);
          startCrossSourceSearch((status, list) => {
            pushSwitchSourcesToOverlay(status, list);
          }).finally(() => { crossSourceSearching = false; });
          break;
        }
        case 'pickSwitchSource': {
          const idx = Number(act.value || 0);
          const picked = crossSourceMatches[idx];
          if (picked) mountCrossSourceMatch(picked, idx);
          break;
        }
        case 'more': openMorePlayerOptions(); break;
        case 'winMin': callHost('window.minimize'); break;
        case 'winMax': callHost('window.maximize'); break;
        case 'winClose': callHost('window.close'); break;
        case 'toggle':
          toggleBtn?.click();
          showOsd(mpvState.paused ? '继续播放' : '已暂停');
          break;
        case 'prev': switchToEpisode(epIndex - 1); break;
        case 'next': switchToEpisode(epIndex + 1); break;
        case 'nextConfirm': confirmAutoNext(); break;
        case 'nextCancel': cancelAutoNext(); break;
        case 'seek': seekTo(Number(act.value || 0)); break;
        case 'seekExact': seekTo(Number(act.value || 0), true); break;
        case 'seekDelta': queueSeekDelta(Number(act.value || 0)); break;
        case 'seekDeltaSynced': {
          const d = getDurTime();
          const base = Number(mpvState.timePos || 0);
          const rawNext = base + Number(act.value || 0);
          mpvState.timePos = Math.max(0, d > 0 ? Math.min(d, rawNext) : rawNext);
          seekLockUntil = Date.now() + 2200;
          updateLiveShiftOnSeek(mpvState.timePos);
          syncMpvOverlay();
          clearTimeout(seekSaveTimer);
          seekSaveTimer = setTimeout(() => saveProgress(false), 1500);
          break;
        }
        case 'seekSynced': {
          mpvState.timePos = Math.max(0, Number(act.value || 0));
          seekLockUntil = Date.now() + 2200;
          updateLiveShiftOnSeek(mpvState.timePos);
          syncMpvOverlay();
          clearTimeout(seekSaveTimer);
          seekSaveTimer = setTimeout(() => saveProgress(false), 1500);
          break;
        }
        case 'setVolume': setVolume(Number(act.value ?? 1)); break;
        case 'volumeDelta': setVolume(currentVolume + Number(act.value || 0)); break;
        case 'mute': toggleMute(); break;
        case 'speed': root.querySelector('#pl-speed')?.click(); break;
        case 'speedStep': stepSpeed(Number(act.value || 1)); break;
        case 'selectSpeed': {
          const r = Number(act.value || 1);
          playbackRate = r;
          setRate(playbackRate, true);
          const spBtn = root.querySelector('#pl-speed');
          if (spBtn) spBtn.textContent = `${playbackRate}x`;
          showOsd(`倍速 ${playbackRate}x`);
          syncMpvOverlay();
          break;
        }
        case 'setRateTemp': {
          const r = Number(act.value || 0);
          setRate(r > 0 ? r : playbackRate);
          break;
        }
        case 'aspect': root.querySelector('#pl-aspect')?.click(); break;
        case 'selectAspect': applyAspectChoice(String(act.value || 'fit')); break;
        case 'danmaku': root.querySelector('#pl-danmaku')?.click(); break;
        case 'engine': root.querySelector('#pl-engine')?.click(); break;
        case 'selectEngine': applyEngineChoice(String(act.value || 'web')); break;
        case 'drawer': root.querySelector('#pl-drawer-toggle')?.click(); break;
        case 'drawerTab': {
          const nextTab = String(act.value || 'episodes');
          drawerOpen = true;
          drawerTab = nextTab;
          if (nextTab === 'sources') ensureSwitchSourcesLoaded(false);
          updateDrawer(false);
          break;
        }
        case 'drawerClose':
          drawerOpen = false;
          updateDrawer(false);
          syncMpvOverlay();
          break;
        case 'pickLine': {
          const lIdx = Number(act.value ?? -1);
          if (lIdx >= 0 && lIdx < lines.length) {
            switchLineWithRollback(lIdx);
          }
          break;
        }
        case 'speedTestLines': speedTestAllLines(); break;
        case 'pickEpisode': {
          const eIdx = Number(act.value ?? -1);
          if (eIdx >= 0 && eIdx < episodes.length && eIdx !== epIndex) {
            if (!item.isLive) saveProgress(true);
            cancelAutoNext();
            epIndex = eIdx;
            lastValidPlaySec = 0;
            resolvedStreams = [];
            streamIndex = 0;
            catchupRange = null;
            pendingSeekSec = 0;
            nextPromptDismissed = false;
            if (!item.isLive) saveProgress(true, true);
            const ep = episodes[epIndex] || {};
            const titleEl = root.querySelector('#pl-title-text');
            if (titleEl) titleEl.textContent = `${item.title} · ${ep.title || '正片'}`;
            loadCurrentStream(false);
            updateDrawer(true);
            syncMpvOverlay();
          }
          break;
        }
        case 'pickEpg': {
          const val = String(act.value || '');
          if (val === '__live__') {
            catchupRange = null;
            const ep = episodes[epIndex] || {};
            const titleEl = root.querySelector('#pl-title-text');
            if (titleEl) titleEl.textContent = `${item.title} · ${ep.title || '正片'}`;
            resolvedStreams = [];
            streamIndex = 0;
            loadCurrentStream(false);
            updateDrawer(true);
            showOsd('已返回直播');
            break;
          }
          const [dk, idxStr] = val.split('|');
          const prog = epgGroups.find(x => x.dateKey === dk)?.items[Number(idxStr)];
          if (prog) {
            catchupRange = { startTime: prog.startTime, endTime: prog.endTime };
            const ep = episodes[epIndex] || {};
            const titleEl = root.querySelector('#pl-title-text');
            if (titleEl) titleEl.textContent = `${item.title} · ${ep.title || '正片'} (回看)`;
            resolvedStreams = [];
            streamIndex = 0;
            loadCurrentStream(false);
            updateDrawer(true);
            showOsd(`正在回看：${prog.title}`);
          }
          break;
        }
        case 'pickLiveChannel': {
          const cIdx = Number(act.value ?? -1);
          if (episodes.length > 1 && cIdx >= 0 && cIdx < episodes.length) {
            epIndex = cIdx;
            resolvedStreams = [];
            streamIndex = 0;
            catchupRange = null;
            epgGroups = [];
            epgExpanded.clear();
            liveStallTicks = 0;
            liveReconnectCount = 0;
            clearInterval(liveManifestTimer);
            liveManifestTimer = null;
            loadCurrentStream(false);
            updateDrawer(true);
            break;
          }
          const chList = state.liveChannelCache?.[item.sourceId] || [];
          const ch = chList[cIdx];
          if (ch) {
            catchupRange = null;
            epgGroups = [];
            epgExpanded.clear();
            resolvedStreams = [];
            streamIndex = 0;
            lines = [];
            lineIndex = 0;
            episodes = [{ title: '直播', link: ch.link }];
            epIndex = 0;
            item.id = ch.id;
            item.title = ch.title;
            item.poster = ch.poster;
            item.link = ch.link;
            params.lazyLiveDetail = true;
            liveStallTicks = 0;
            liveReconnectCount = 0;
            clearInterval(liveManifestTimer);
            liveManifestTimer = null;
            playSeq++;
            const myChSeq = playSeq;
            const titleEl = root.querySelector('#pl-title-text');
            if (titleEl) titleEl.textContent = `${item.title} · 直播`;
            showOsd(`切换频道：${ch.title}`);
            syncMpvOverlay();
            updateDrawer(false);
            (async () => {
              try {
                const src = getActiveSource();
                if (src) {
                  const detail = await loadJsSourceDetail(src, ch);
                  if (disposed || myChSeq !== playSeq) return;
                  if (detail?.lines?.length) {
                    lines = detail.lines;
                    lineIndex = 0;
                    episodes = detail.lines[0]?.episodes?.length ? detail.lines[0].episodes : [{ title: ch.title || '直播', link: ch.link, url: ch.url || '' }];
                  } else if (detail?.episodes?.length) {
                    episodes = detail.episodes;
                  } else {
                    episodes = [{ title: ch.title || '直播', link: ch.link, url: ch.url || '' }];
                  }
                  epIndex = 0;
                }
              } catch { }
              if (disposed || myChSeq !== playSeq) return;
              loadCurrentStream(false);
              updateDrawer(false);
            })();
          }
          break;
        }
        case 'backToLive': {
          if (!item.isLive) break;
          userLiveShifted = false;
          livePausedAt = 0;
          if (catchupRange) {
            catchupRange = null;
            resolvedStreams = [];
            streamIndex = 0;
            const ep = episodes[epIndex] || {};
            const titleEl = root.querySelector('#pl-title-text');
            if (titleEl) titleEl.textContent = `${item.title} · ${ep.title || '正片'}`;
            loadCurrentStream(false);
            updateDrawer(true);
            showOsd('已回到实时直播');
          } else if (mpvState.duration > 15 && (mpvState.duration - mpvState.timePos) > 12) {
            seekTo(Math.max(0, mpvState.duration - 1.5));
            showOsd('已回到实时直播');
          } else {
            resolvedStreams = [];
            streamIndex = 0;
            liveStallTicks = 0;
            liveReconnectCount = 0;
            lastLiveTimePos = -1;
            loadCurrentStream(false);
            showOsd('正在刷新直播流...');
          }
          break;
        }
        case 'setEnhance': {
          const cfg = act.value && typeof act.value === 'object' ? act.value : {};
          const next = {};
          if (cfg.preset !== undefined) next.enhancePreset = String(cfg.preset || 'raw');
          if (cfg.deband !== undefined) next.enhanceDeband = Boolean(cfg.deband);
          if (cfg.rtxHdr !== undefined) next.enhanceRtxHdr = Boolean(cfg.rtxHdr);
          if (cfg.interpolation !== undefined) next.enhanceInterpolation = Boolean(cfg.interpolation);
          saveSettings(next, true).then(() => {
            applyMpvEnhanceFromSettings();
            const presetLabelMap = {
              raw: '原画直出',
              anime_balanced: '动漫 · 均衡',
              anime_ultra: '动漫 · 极致',
              cinema_clear: '影视 · 清晰',
              rtx_vsr: 'NVIDIA RTX 超分'
            };
            if (cfg.preset !== undefined) showOsd(`画质：${presetLabelMap[state.settings.enhancePreset] || '已更新'}`);
            else if (cfg.interpolation !== undefined) showOsd(state.settings.enhanceInterpolation ? '已开启 MPV 平滑补帧' : '已关闭 MPV 平滑补帧');
            else if (cfg.deband !== undefined) showOsd(state.settings.enhanceDeband ? '已开启去色带' : '已关闭去色带');
            else if (cfg.rtxHdr !== undefined) showOsd(state.settings.enhanceRtxHdr ? '已开启 RTX 视频 HDR' : '已关闭 RTX 视频 HDR');
            syncMpvOverlay();
          });
          break;
        }
        case 'toggleLs': toggleLosslessScaling(Boolean(act.value)); break;
        case 'setAudioEnhance': {
          const cfg = act.value && typeof act.value === 'object' ? act.value : {};
          const next = {};
          if (cfg.mode !== undefined) next.audioEnhanceMode = String(cfg.mode || 'off');
          if (cfg.boost !== undefined) next.audioBoost = Number(cfg.boost || 100);
          saveSettings(next, true).then(() => {
            applyMpvAudioEnhanceFromSettings();
            const modeLabels = { off: '原声', loud: '音量放大', voice: '人声清晰', bass: '影院低音' };
            if (cfg.mode !== undefined) showOsd(`声音增强：${modeLabels[state.settings.audioEnhanceMode] || '原声'}`);
            else if (cfg.boost !== undefined) showOsd(`音量增益：${state.settings.audioBoost}%`);
            syncMpvOverlay();
          });
          break;
        }
        case 'openEnhanceSettings':
          if (engine !== 'web') callHost('mpv.stop').catch(() => {});
          setActiveSettingsSection('enhance');
          clearRoutes();
          state.tab = 'settings';
          notify();
          break;
        case 'setVideoLayout': {
          const cfg = act.value && typeof act.value === 'object' ? act.value : {};
          if (cfg.fillMode !== undefined) aspectMode = String(cfg.fillMode || 'fit');
          if (cfg.aspectOverride !== undefined) aspectOverride = String(cfg.aspectOverride || 'auto');
          if (cfg.zoom !== undefined) videoZoom = Number(cfg.zoom || 0);
          saveSettings({ aspectMode, aspectOverride, videoZoom }, true);
          applyMpvAspect(aspectMode);
          const arTxt = aspectOverride !== 'auto' ? aspectOverride : '';
          const zTxt = Math.abs(videoZoom) > 0.02 ? `${Math.round(Math.pow(2, videoZoom) * 100)}%` : '';
          showOsd(`画面：${[aspectMode === 'crop' ? '铺满' : (aspectMode === 'stretch' ? '拉伸' : '适应'), arTxt, zTxt].filter(Boolean).join(' · ')}`);
          syncMpvOverlay();
          break;
        }
        case 'setDanmakuConfig': {
          const cfg = act.value && typeof act.value === 'object' ? act.value : {};
          const next = {};
          if (cfg.fontSize !== undefined) next.danmakuFontSize = Number(cfg.fontSize);
          if (cfg.opacity !== undefined) next.danmakuOpacity = Number(cfg.opacity);
          if (cfg.area !== undefined) next.danmakuArea = Number(cfg.area);
          if (cfg.speed !== undefined) next.danmakuSpeed = Number(cfg.speed);
          saveSettings(next, true).then(() => {
            showOsd('已更新弹幕显示设置');
            syncMpvOverlay();
          });
          break;
        }
        case 'rematchDanmaku':
          openDanmakuPickerModal();
          break;
        case 'stepAudioDelay': {
          audioDelaySec = Math.round((audioDelaySec + Number(act.value || 0)) * 100) / 100;
          callHost('mpv.setProp', { name: 'audio-delay', value: String(audioDelaySec) });
          showOsd(`音频延迟：${audioDelaySec >= 0 ? '+' : ''}${audioDelaySec.toFixed(1)}s`);
          break;
        }
        case 'resetAudioDelay':
          audioDelaySec = 0;
          callHost('mpv.setProp', { name: 'audio-delay', value: '0' });
          showOsd('已重置音频延迟');
          break;
        case 'stepSubDelay': {
          subDelaySec = Math.round((subDelaySec + Number(act.value || 0)) * 100) / 100;
          callHost('mpv.setProp', { name: 'sub-delay', value: String(subDelaySec) });
          showOsd(`字幕延迟：${subDelaySec >= 0 ? '+' : ''}${subDelaySec.toFixed(1)}s`);
          break;
        }
        case 'resetSubDelay':
          subDelaySec = 0;
          callHost('mpv.setProp', { name: 'sub-delay', value: '0' });
          showOsd('已重置字幕延迟');
          break;
        case 'stepVideoEq': {
          const eq = act.value && typeof act.value === 'object' ? act.value : {};
          videoBrightness = Number(eq.brightness ?? videoBrightness);
          videoContrast = Number(eq.contrast ?? videoContrast);
          videoSaturation = Number(eq.saturation ?? videoSaturation);
          callHost('mpv.setVideoEq', { brightness: videoBrightness, contrast: videoContrast, saturation: videoSaturation });
          showOsd(`色彩：亮${videoBrightness} 对${videoContrast} 饱${videoSaturation}`);
          break;
        }
        case 'resetVideoEq':
          videoBrightness = 0; videoContrast = 0; videoSaturation = 0;
          callHost('mpv.setVideoEq', { brightness: 0, contrast: 0, saturation: 0 });
          showOsd('已重置画面色彩');
          break;
        case 'loadExternalSub': {
          const path = String(act.value || '');
          if (path) {
            callHost('mpv.loadSub', { path }).then((ok) => {
              showOsd(ok ? '已加载外挂字幕' : '外挂字幕加载失败');
              callHost('mpv.getTracks').then(tr => { if (tr) { mpvTracksCache = tr; syncMpvOverlay(); } }).catch(() => {});
            });
          }
          break;
        }
        case 'skipIntroNow': {
          const introSec = Number(getShowSkip().intro || 0);
          if (introSec > 0) {
            skipIntroPromptText = '';
            clearTimeout(skipIntroPromptTimer);
            seekTo(introSec);
            showOsd(`已跳过片头 ${introSec}s`);
            syncMpvOverlay();
          }
          break;
        }
        case 'topMost': root.querySelector('#pl-topmost')?.click(); break;
        case 'fullscreen': toggleFullscreenPlayer(); break;
        case 'geek': geekOn = !geekOn; updateGeekOverlay(); syncMpvOverlay(); break;
        case 'toggleMiniBar':
          miniBarEnabled = !miniBarEnabled;
          saveSettings({ miniProgressBar: miniBarEnabled }, true);
          root.querySelector('#pl-mini-bar')?.classList.toggle('is-enabled', miniBarEnabled && !item.isLive && engine === 'web');
          syncMpvOverlay();
          break;
        case 'setIntroSec': {
          const sec = Math.max(0, Math.floor(Number(act.value || 0)));
          setShowSkip({ intro: sec }, `跳过片头：${sec}s`);
          break;
        }
        case 'setOutroSec': {
          const sec = Math.max(0, Math.floor(Number(act.value || 0)));
          setShowSkip({ outro: sec }, `跳过片尾：${sec}s`);
          break;
        }
        case 'setIntroNow': setShowSkip({ intro: Math.floor(getCurTime()) }, `已设片头 ${Math.floor(getCurTime())}s`); break;
        case 'setOutroNow': {
          const rem = Math.max(0, Math.floor(getDurTime() - getCurTime()));
          setShowSkip({ outro: rem }, `已设片尾 ${rem}s`);
          break;
        }
        case 'stepIntro': {
          const next = Math.max(0, (getShowSkip().intro || 0) + Number(act.value || 0));
          setShowSkip({ intro: next }, `跳过片头：${next}s`);
          break;
        }
        case 'stepOutro': {
          const next = Math.max(0, (getShowSkip().outro || 0) + Number(act.value || 0));
          setShowSkip({ outro: next }, `跳过片尾：${next}s`);
          break;
        }
        case 'resetSkip': resetShowSkip(); break;
        case 'dmOffset': {
          const nextOff = Number(state.settings.danmakuOffsetSec || 0) + Number(act.value || 0);
          saveSettings({ danmakuOffsetSec: nextOff }, true);
          showOsd(`弹幕偏移：${nextOff}s`);
          syncMpvOverlay();
          break;
        }
        case 'dmSearch': openDanmakuPickerModal(); break;
        case 'setAudioTrack':
          callHost('mpv.setTrack', { type: 'audio', id: String(act.value || '') });
          syncMpvOverlay();
          break;
        case 'setSubTrack':
          callHost('mpv.setTrack', { type: 'sub', id: String(act.value || 'no') });
          syncMpvOverlay();
          break;
        case 'openExternal': {
          const u = resolvedStreams[streamIndex]?.url || episodes[epIndex]?.url;
          if (u) callHost('system.openExternalPlayer', { url: u });
          break;
        }
        case 'selectStream': {
          const nextIdx = Number(act.value || 0);
          if (resolvedStreams.length > 1 && nextIdx !== streamIndex) {
            if (!item.isLive && getCurTime() > 3) pendingSeekSec = getCurTime();
            streamIndex = nextIdx;
            syncStreamButton();
            showOsd(`清晰度：${resolvedStreams[streamIndex]?.name || '默认'}`);
            loadCurrentStream();
          }
          break;
        }
      }
    });
    bumpHud();

    let tempBoost = false;
    let rightHoldTimer = null;
    let rightBoostActive = false;
    const onKeyDown = (e) => {
      if (state.route?.name !== 'player') return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
        if (e.code === 'Escape') { document.activeElement.blur(); }
        return;
      }
      if (e.key === 'Shift' && !tempBoost) {
        tempBoost = true;
        setRate(2.0);
        showOsd('2.0x 倍速播放中');
      }
      if (e.code === 'Space') {
        e.preventDefault();
        toggleBtn?.click();
        const pausedNow = engine !== 'web' ? !mpvState.paused : Boolean(video?.paused);
        showOsd(pausedNow ? '已暂停' : '继续播放');
      }
      else if (e.code === 'ArrowRight') {
        e.preventDefault();
        if (!e.repeat && !rightHoldTimer && !rightBoostActive) {
          rightHoldTimer = setTimeout(() => {
            rightHoldTimer = null;
            rightBoostActive = true;
            setRate(2.0);
            showOsd('2.0x 倍速播放中');
          }, 260);
        }
      }
      else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        queueSeekDelta(-5);
      }
      else if (e.code === 'ArrowUp') {
        e.preventDefault();
        setVolume(currentVolume + 0.05);
      }
      else if (e.code === 'ArrowDown') {
        e.preventDefault();
        setVolume(currentVolume - 0.05);
      }
      else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); toggleMute(); }
      else if (e.key === '[') { e.preventDefault(); stepSpeed(-1); }
      else if (e.key === ']') { e.preventDefault(); stepSpeed(1); }
      else if (e.code === 'Tab') { e.preventDefault(); geekOn = !geekOn; updateGeekOverlay(); syncMpvOverlay(); }
      else if (e.key === 'f' || e.key === 'F') { toggleFullscreenPlayer(); }
      else if (e.code === 'Escape') {
        e.preventDefault();
        handleEscapeKey();
      }
    };
    const onKeyUp = (e) => {
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
      if (e.key === 'Shift' && tempBoost) {
        tempBoost = false;
        setRate(playbackRate);
        showOsd(`恢复 ${playbackRate}x`);
      }
      if (e.code === 'ArrowRight') {
        if (rightHoldTimer) {
          clearTimeout(rightHoldTimer);
          rightHoldTimer = null;
        }
        if (rightBoostActive) {
          rightBoostActive = false;
          setRate(playbackRate);
          showOsd(`恢复 ${playbackRate}x`);
        } else {
          queueSeekDelta(5);
        }
      }
    };
    const onDocClick = (e) => {
      if (openPopoverTag && !e.target.closest('.pl-popover-wrap')) closeAllPopovers();
      if (moreDropdownOpen && !e.target.closest('#pl-more-dropdown') && !e.target.closest('#pl-more-opts')) closeMoreDropdown();
      if (switchDropdownOpen && !e.target.closest('#pl-switch-dropdown') && !e.target.closest('#pl-switch-src')) closeSwitchDropdown();
    };
    window.__mhtPlayerHandleBack = () => {
      if (openPopoverTag) {
        closeAllPopovers();
        return true;
      }
      if (moreDropdownOpen) {
        closeMoreDropdown();
        return true;
      }
      if (switchDropdownOpen) {
        closeSwitchDropdown();
        return true;
      }
      if (drawerOpen) {
        drawerOpen = false;
        updateDrawer(false);
        syncMpvOverlay();
        return true;
      }
      saveProgress(true);
      disposeActivePlayer();
      popRoute();
      return true;
    };
    document.addEventListener('click', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    root._cleanupKeys = () => {
      clearTimeout(clickTimer);
      clearTimeout(rightHoldTimer);
      document.removeEventListener('click', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('resize', onResize);
      if (offMpvClick) { offMpvClick(); offMpvClick = null; }
      if (offMpvDblClick) { offMpvDblClick(); offMpvDblClick = null; }
      if (offMpvAction) { offMpvAction(); offMpvAction = null; }
      if (offWinState) { offWinState(); offWinState = null; }
    };

    root.querySelector('#pl-back')?.addEventListener('click', () => {
      saveProgress(true);
      disposeActivePlayer();
      popRoute();
    });
    root.querySelector('#pl-next-confirm')?.addEventListener('click', () => confirmAutoNext());
    root.querySelector('#pl-next-cancel')?.addEventListener('click', () => cancelAutoNext());

    root.querySelector('#pl-lock')?.addEventListener('click', () => {
      locked = !locked;
      const topHud = root.querySelector('.player-hud-top');
      const botHud = root.querySelector('.player-hud-bottom');
      refreshLiquidGlass();
      const lockBtn = root.querySelector('#pl-lock');
      if (topHud) {
        topHud.style.opacity = locked ? '0' : '';
        topHud.style.pointerEvents = locked ? 'none' : '';
      }
      if (botHud) {
        botHud.style.opacity = locked ? '0' : '';
        botHud.style.pointerEvents = locked ? 'none' : '';
      }
      if (lockBtn) {
        lockBtn.title = locked ? '解锁播放器' : '锁定播放器';
        lockBtn.innerHTML = locked ? SVG_LOCK : SVG_UNLOCK;
      }
    });
    root.querySelector('#pl-topmost')?.addEventListener('click', async () => {
      topMost = await callHost('window.setTopMost', { topMost: !topMost });
      showToast(topMost ? '已开启置顶小窗' : '已取消置顶');
      const btn = root.querySelector('#pl-topmost');
      if (btn) {
        btn.style.background = topMost ? 'var(--accent-primary)' : '';
        btn.style.color = topMost ? 'var(--accent-primary-text)' : '';
      }
    });

    async function applyEngineChoice(nextEng) {
      if (nextEng === engine) return;
      if (nextEng !== 'web') {
        const mpvOk = await callHost('mpv.available');
        if (!mpvOk) return showToast('未检测到 libmpv-2.dll，仅可使用 WebView2');
      }
      if (!item.isLive && getCurTime() > 3) pendingSeekSec = getCurTime();
      engine = nextEng;
      await saveSettings({ playerEngine: engine }, true);
      draw();
    }

    function applyAspectChoice(mode) {
      aspectMode = mode;
      saveSettings({ aspectMode }, true);
      if (video) video.style.cssText = `${getAspectStyle(aspectMode)};${engine === 'web' ? '' : 'display:none;'}`;
      applyMpvAspect(aspectMode);
      const label = { fit: '适应', crop: '裁切', stretch: '拉伸', pan: '全景' }[aspectMode] || '适应';
      const aspectBtn = root.querySelector('#pl-aspect');
      if (aspectBtn) aspectBtn.textContent = label;
      showOsd(`画面：${label}`);
      syncMpvOverlay();
    }

    async function setShowSkip(patch, toastText) {
      const curSkip = getShowSkip();
      const map = { ...(state.settings.perShowSkip || {}), [showKey]: { ...curSkip, ...patch } };
      await saveSettings({ perShowSkip: map }, true);
      showOsd(toastText);
      syncMpvOverlay();
    }

    async function resetShowSkip() {
      const map = { ...(state.settings.perShowSkip || {}) };
      delete map[showKey];
      await saveSettings({ perShowSkip: map }, true);
      showOsd('已重置本剧片头片尾为默认');
      syncMpvOverlay();
    }

    function closeAllPopovers() {
      openPopoverTag = '';
      root.querySelectorAll('.pl-popover-menu.is-open').forEach(m => m.classList.remove('is-open'));
      root.querySelectorAll('#pl-stream, #pl-speed, #pl-aspect, #pl-engine').forEach(b => b.classList.remove('is-active'));
      bumpHud();
    }

    function openBottomListMenu(tag) {
      if (drawerOpen) {
        drawerOpen = false;
        updateDrawer(false);
      }
      if (openPopoverTag === tag) { closeAllPopovers(); return; }
      closeAllPopovers();
      closeMoreDropdown();
      const menu = root.querySelector(`#pl-${tag}-menu`);
      const trigger = root.querySelector(`#pl-${tag}`);
      if (!menu || !trigger) return;

      let rows = [];
      if (tag === 'stream') {
        if (resolvedStreams.length > 1) {
          rows = resolvedStreams.map((s, idx) => ({
            label: s.name || `线路 ${idx + 1}`,
            selected: idx === streamIndex,
            onPick: () => {
              if (idx === streamIndex) return;
              if (!item.isLive && getCurTime() > 3) pendingSeekSec = getCurTime();
              streamIndex = idx;
              syncStreamButton();
              showOsd(`清晰度：${resolvedStreams[streamIndex]?.name || '默认'}`);
              loadCurrentStream();
            }
          }));
        } else if (hlsLevels.length > 1) {
          rows = [{ index: -1, label: '自动' }, ...hlsLevels].map(lv => ({
            label: lv.label,
            selected: lv.index === activeHlsLevel,
            onPick: () => {
              activeHlsLevel = lv.index;
              if (hls) hls.currentLevel = activeHlsLevel;
              syncStreamButton();
              showOsd(activeHlsLevel === -1 ? '清晰度：自动' : `清晰度：${lv.label}`);
            }
          }));
        }
      } else if (tag === 'speed') {
        rows = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map(r => ({
          label: `${r}x`,
          selected: playbackRate === r,
          onPick: () => {
            playbackRate = r;
            setRate(playbackRate, true);
            trigger.textContent = `${playbackRate}x`;
            showOsd(`倍速 ${playbackRate}x`);
          }
        }));
      } else if (tag === 'aspect') {
        rows = [
          ['fit', '适应'],
          ['crop', '裁切（铺满去黑边）'],
          ['stretch', '拉伸'],
          ['pan', '全景']
        ].map(([id, label]) => ({
          label,
          selected: aspectMode === id,
          onPick: () => applyAspectChoice(id)
        }));
      } else if (tag === 'engine') {
        const mpvOk = Boolean(state.hostPaths?.mpvAvailable);
        const list = mpvOk ? [['web', 'WebView2'], ['mpv', 'MPV 软解'], ['mpv_hw', 'MPV 硬解']] : [['web', 'WebView2']];
        rows = list.map(([id, label]) => ({
          label,
          selected: engine === id,
          onPick: () => applyEngineChoice(id)
        }));
      }

      if (rows.length === 0) return;
      menu.innerHTML = rows.map((r, i) => `
        <button class="pl-popover-item ${r.selected ? 'is-selected' : ''}" data-pop-idx="${i}">
          <span>${escapeHtml(r.label)}</span>
          ${r.selected ? '<span>✓</span>' : ''}
        </button>
      `).join('');
      menu.querySelectorAll('[data-pop-idx]').forEach(btn => btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const picked = rows[Number(btn.dataset.popIdx)];
        closeAllPopovers();
        picked?.onPick();
      }));

      openPopoverTag = tag;
      menu.classList.add('is-open');
      trigger.classList.add('is-active');
      clearTimeout(hudTimer);
      syncWinControlsHide(false);
    }

    function closeMoreDropdown() {
      moreDropdownOpen = false;
      root.querySelector('#pl-more-dropdown')?.classList.remove('is-open');
      root.querySelector('#pl-more-opts')?.classList.remove('is-active');
    }

    function closeSwitchDropdown() {
      switchDropdownOpen = false;
      root.querySelector('#pl-switch-dropdown')?.classList.remove('is-open');
      root.querySelector('#pl-switch-src')?.classList.remove('is-active');
    }

    root.querySelector('#pl-stream')?.addEventListener('click', (e) => { e.stopPropagation(); openBottomListMenu('stream'); });
    root.querySelector('#pl-speed')?.addEventListener('click', (e) => { e.stopPropagation(); openBottomListMenu('speed'); });
    root.querySelector('#pl-aspect')?.addEventListener('click', (e) => { e.stopPropagation(); openBottomListMenu('aspect'); });
    root.querySelector('#pl-engine')?.addEventListener('click', (e) => { e.stopPropagation(); openBottomListMenu('engine'); });

    root.querySelector('#pl-drawer-toggle')?.addEventListener('click', () => {
      closeAllPopovers();
      closeMoreDropdown();
      closeSwitchDropdown();
      if (drawerOpen && drawerTab === 'sources') {
        drawerTab = item.isLive ? 'epg' : 'episodes';
        updateDrawer(false);
        return;
      }
      if (!drawerOpen) drawerTab = item.isLive ? 'epg' : 'episodes';
      drawerOpen = !drawerOpen;
      updateDrawer(true);
    });
    root.querySelector('#pl-edge-handle')?.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAllPopovers();
      closeMoreDropdown();
      closeSwitchDropdown();
      drawerOpen = !drawerOpen;
      updateDrawer(true);
      bumpHud();
    });
    root.querySelector('#pl-fullscreen')?.addEventListener('click', () => toggleFullscreenPlayer());
    root.querySelector('#pl-danmaku')?.addEventListener('click', () => {
      danmakuOn = !danmakuOn;
      saveSettings({ danmakuEnabled: danmakuOn }, true);
      showToast(danmakuOn ? '弹幕已开启' : '弹幕已关闭');
      root.querySelector('#pl-danmaku')?.classList.toggle('is-active', danmakuOn);
      if (!danmakuOn) {
        const layer = root.querySelector('#danmaku-layer');
        if (layer) layer.innerHTML = '';
        if (engine === 'mpv') callHost('mpv.danmakuClear', {}).catch(() => {});
      } else if (danmakuList.length === 0) {
        loadDanmaku(item.title, episodes[epIndex]?.title || '');
      } else {
        lastDanmakuEmitSec = -1;
      }
      syncMpvOverlay();
    });
    root.querySelector('#pl-switch-src')?.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAllPopovers();
      closeMoreDropdown();
      openSwitchDrawer();
    });
    root.querySelector('#pl-more-opts')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (drawerOpen) {
        drawerOpen = false;
        updateDrawer(false);
      }
      closeAllPopovers();
      closeSwitchDropdown();
      if (moreDropdownOpen) { closeMoreDropdown(); bumpHud(); }
      else openMoreDropdown();
    });

    toggleBtn?.addEventListener('click', () => {
      if (engine !== 'web') {
        const nextPaused = !mpvState.paused;
        callHost('mpv.pause', { paused: nextPaused });
        toggleBtn.innerHTML = nextPaused ? SVG_PLAY : SVG_PAUSE;
        setTimeout(() => saveProgress(false), 300);
        return;
      }
      if (!video) return;
      if (video.paused) { video.play(); toggleBtn.innerHTML = SVG_PAUSE; }
      else { video.pause(); toggleBtn.innerHTML = SVG_PLAY; }
      setTimeout(() => saveProgress(false), 300);
    });

    root.querySelector('#pl-prev')?.addEventListener('click', () => {
      switchToEpisode(epIndex - 1);
    });
    root.querySelector('#pl-next')?.addEventListener('click', () => {
      switchToEpisode(epIndex + 1);
    });
    root.querySelector('#pl-vol')?.addEventListener('input', (e) => {
      setVolume(Number(e.target.value));
    });

    video?.addEventListener('waiting', () => setStatusOverlay('loading', '正在缓冲媒体流...'));
    video?.addEventListener('playing', () => {
      setStatusOverlay('hidden');
      if (toggleBtn) toggleBtn.innerHTML = SVG_PAUSE;
    });
    const tryResumeSeek = () => {
      if (pendingSeekSec > 0 && video && isFinite(video.duration) && video.duration > pendingSeekSec + 3) {
        video.currentTime = pendingSeekSec;
        showToast(`已从 ${fmtTime(pendingSeekSec)} 续播`);
        pendingSeekSec = 0;
      }
    };
    video?.addEventListener('canplay', () => { setStatusOverlay('hidden'); tryResumeSeek(); });
    video?.addEventListener('error', () => {
      if (engine !== 'web') return;
      const errCode = video.error?.code;
      logDiag('error', 'video', `HTMLMediaError code=${errCode}`);
      if (streamIndex + 1 < resolvedStreams.length) {
        streamIndex++;
        showToast('当前地址播放异常，自动切换备用线路...');
        loadCurrentStream();
      } else {
        setStatusOverlay('error', `媒体加载失败 (错误码 ${errCode || '未知'})，可尝试切换线路或跨源换源`);
      }
    });

    video?.addEventListener('loadedmetadata', () => {
      tryResumeSeek();
      if (video) video.volume = currentVolume;
      const gkRes = root.querySelector('#gk-res');
      if (gkRes && video.videoWidth) gkRes.textContent = `${video.videoWidth}×${video.videoHeight}`;
    });

    video?.addEventListener('timeupdate', () => {
      if (engine !== 'web') return;
      if (video.currentTime > 1.5 && video.videoWidth === 0 && !autoSwitchedToMpv) {
        autoSwitchedToMpv = true;
        if (state.hostPaths?.mpvAvailable) {
          pendingSeekSec = video.currentTime;
          engine = 'mpv_hw';
          showToast('检测到 WebView2 不支持该视频编码，已自动切换 MPV 硬解');
          draw();
          return;
        }
        setStatusOverlay('error', '当前视频编码（如 HEVC）在 WebView2 下无画面，可切换线路或用外部播放器打开');
        return;
      }
      if (danmakuOn) emitDanmakuAt(video.currentTime, root.querySelector('#danmaku-layer'));
      const d = video.duration;
      if (!d || !isFinite(d)) return;
      if (rollbackWatchdogTimer) {
        clearTimeout(rollbackWatchdogTimer);
        rollbackWatchdogTimer = null;
        lastGoodSnapshot = null;
        if (!lineStatusMap.has(lineIndex)) {
          lineStatusMap.set(lineIndex, { status: 'ok' });
          if (drawerOpen && drawerTab === 'episodes') updateDrawer(true);
        }
      }
      if (!item.isLive && video.currentTime > 3) {
        lastValidPlaySec = Math.floor(video.currentTime);
      }
      const pct = Math.min(100, (video.currentTime / d) * 100);
      if (seek) seek.value = String(pct);
      if (seekFill) seekFill.style.width = `${pct}%`;
      const miniFill = root.querySelector('#pl-mini-fill');
      const miniBuf = root.querySelector('#pl-mini-buf');
      if (miniFill) miniFill.style.width = `${pct}%`;
      if (video.buffered.length > 0) {
        const bufEnd = video.buffered.end(video.buffered.length - 1);
        const bufPct = Math.min(100, (bufEnd / d) * 100);
        if (seekBuf) seekBuf.style.width = `${bufPct}%`;
        if (miniBuf) miniBuf.style.width = `${bufPct}%`;
      }
      if (cur) cur.textContent = fmtTime(video.currentTime);
      if (dur) dur.textContent = fmtTime(d);
      checkAutoNextCountdown(video.currentTime, d);
    });
    const seekTrack = root.querySelector('#pl-seek-track');
    const seekTip = root.querySelector('#pl-seek-tip');
    seekTrack?.addEventListener('mousemove', (e) => {
      const d = getDurTime();
      if (!seekTip || d <= 0) return;
      const r = seekTrack.getBoundingClientRect();
      const x = Math.max(0, Math.min(r.width, e.clientX - r.left));
      seekTip.textContent = fmtTime((x / r.width) * d);
      seekTip.style.left = `${x}px`;
      seekTip.classList.add('is-visible');
    });
    seekTrack?.addEventListener('mouseleave', () => seekTip?.classList.remove('is-visible'));
    video?.addEventListener('ended', () => {
      if (isMovieContent(video.duration || 0)) {
        checkAutoNextCountdown(video.duration || 0, video.duration || 0, true);
        return;
      }
      if (epIndex < episodes.length - 1 && state.settings.autoNext) {
        confirmAutoNext({ seamless: true });
      }
    });
    seek?.addEventListener('input', () => {
      const d = getDurTime();
      const pct = Number(seek.value);
      if (seekFill) seekFill.style.width = `${pct}%`;
      if (d > 0) seekTo((pct / 100) * d);
    });

    clearInterval(saveTimer);
    saveTimer = setInterval(() => saveProgress(false), 5000);

    const initDrawer = root.querySelector('.player-drawer');
    if (initDrawer) {
      const sc = initDrawer.querySelector('.pl-drawer-scroll') || initDrawer;
      sc.scrollTop = lastDrawerScrollTop;
      bindDrawerEvents(initDrawer);
    }
  }

  function bindDrawerEvents(drawerEl) {
    if (!drawerEl) return;
    drawerEl.querySelector('#pl-live-speedtest')?.addEventListener('click', async () => {
      if (lines.length <= 1) return;
      showToast(`正在测速 ${lines.length} 条线路...`);
      lines.forEach((_, idx) => lineStatusMap.set(idx, { status: 'testing' }));
      updateDrawer(true);
      const srcObj = getActiveSource();
      const results = await Promise.all(lines.map(async (l, idx) => {
        const ep = l.episodes?.[Math.min(epIndex, Math.max(0, (l.episodes?.length || 1) - 1))] || l.episodes?.[0];
        if (!ep) {
          lineStatusMap.set(idx, { status: 'bad' });
          return { idx, ms: 99999 };
        }
        try {
          if (ep.url) {
            const p = await probeUrlReachable(ep.url, ep.headers || {});
            lineStatusMap.set(idx, p.ok ? { status: 'ok', ms: p.ms } : { status: 'bad' });
            return { idx, ms: p.ok ? p.ms : 99999 };
          }
          if (ep.link && srcObj) {
            const streams = await Promise.race([
              resolveJsSourcePlay(srcObj, ep, {}),
              new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))
            ]);
            const best = streams?.[pickHighestQualityIndex(streams)] || streams?.[0];
            if (!best) {
              lineStatusMap.set(idx, { status: 'bad' });
              return { idx, ms: 99999 };
            }
            if (best.manifest || best.processor?.playlist) {
              lineStatusMap.set(idx, { status: 'ok', ms: 1 });
              return { idx, ms: 1 };
            }
            if (best.url) {
              const p = await probeUrlReachable(best.url, best.headers || {});
              lineStatusMap.set(idx, p.ok ? { status: 'ok', ms: p.ms } : { status: 'bad' });
              return { idx, ms: p.ok ? p.ms : 99999 };
            }
          }
        } catch { }
        lineStatusMap.set(idx, { status: 'bad' });
        return { idx, ms: 99999 };
      }));
      updateDrawer(true);
      results.sort((a, b) => a.ms - b.ms);
      if (results[0] && results[0].ms < 99999) {
        const bestIdx = results[0].idx;
        if (bestIdx !== lineIndex) {
          await switchLineWithRollback(bestIdx);
        } else {
          showToast(`当前线路「${lines[bestIdx].name}」已是最快 (${results[0].ms}ms)`);
        }
      } else {
        showToast('测速均超时，请检查网络或尝试跨源换源');
      }
    });
    drawerEl.querySelectorAll('[data-pl-line]').forEach(btn => btn.addEventListener('click', () => {
      switchLineWithRollback(Number(btn.dataset.plLine));
    }));
    drawerEl.querySelectorAll('[data-pl-ep]').forEach(btn => btn.addEventListener('click', () => {
      const nextEp = Number(btn.dataset.plEp);
      if (nextEp === epIndex) return;
      lastDrawerScrollTop = (drawerEl.querySelector('.pl-drawer-scroll') || drawerEl).scrollTop;
      if (!item.isLive) saveProgress(true);
      epIndex = nextEp;
      lastValidPlaySec = 0;
      resolvedStreams = [];
      streamIndex = 0;
      catchupRange = null;
      pendingSeekSec = 0;
      if (!item.isLive) saveProgress(true, true);
      if (!item.isLive && state.settings.rememberProgress) {
        const epTitle = episodes[epIndex]?.title || '';
        const histMatch = state.history.find(h =>
          h.sourceId === item.sourceId &&
          ((item.id && h.id === item.id) || normalizeMediaTitle(h.title) === normalizeMediaTitle(item.title)) &&
          (h.episodeIndex === epIndex || (epTitle && h.episodeTitle === epTitle))
        );
        if (histMatch && histMatch.positionSec > 3 && !(histMatch.durationSec > 0 && histMatch.positionSec / histMatch.durationSec >= 0.96)) {
          pendingSeekSec = histMatch.positionSec;
        }
      }
      if (item.isLive) { epgGroups = []; epgExpanded.clear(); }
      const titleEl = root.querySelector('#pl-title-text');
      if (titleEl) titleEl.textContent = `${item.title} · ${episodes[epIndex]?.title || '正片'}`;
      updateDrawer(true);
      loadCurrentStream();
      syncMpvOverlay();
    }));
    drawerEl.querySelectorAll('[data-pl-ep-range]').forEach(btn => btn.addEventListener('click', () => {
      drawerEpRangeIdx = Number(btn.dataset.plEpRange);
      updateDrawer(false);
    }));
    const plEpInp = drawerEl.querySelector('#pl-ep-search');
    if (plEpInp) {
      plEpInp.addEventListener('input', (e) => {
        drawerEpQuery = e.target.value;
        const pos = plEpInp.selectionStart || drawerEpQuery.length;
        updateDrawer(false);
        const next = root.querySelector('#pl-ep-search');
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
      });
      plEpInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const num = parseInt(drawerEpQuery.trim(), 10);
          if (num > 0 && num <= episodes.length) {
            const chunk = episodes.length > 300 ? 100 : 50;
            drawerEpQuery = '';
            drawerEpRangeIdx = Math.max(0, Math.floor((num - 1) / chunk));
            updateDrawer(false);
          }
        }
      });
    }
    drawerEl.querySelector('#pl-ep-search-clear')?.addEventListener('click', () => {
      drawerEpQuery = '';
      updateDrawer(false);
    });
    drawerEl.querySelector('#pl-drawer-close')?.addEventListener('click', () => {
      drawerOpen = false;
      updateDrawer(true);
    });
    drawerEl.querySelectorAll('[data-drawer-tab]').forEach(btn => btn.addEventListener('click', () => {
      drawerTab = btn.dataset.drawerTab;
      if (drawerTab === 'sources') ensureSwitchSourcesLoaded(false);
      updateDrawer(false);
    }));
    drawerEl.querySelector('#pl-drawer-refresh-src')?.addEventListener('click', () => {
      ensureSwitchSourcesLoaded(true);
    });
    drawerEl.querySelectorAll('[data-drawer-switch-idx]').forEach(btn => btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.drawerSwitchIdx);
      const picked = crossSourceMatches[idx];
      if (picked) mountCrossSourceMatch(picked, idx);
    }));
    drawerEl.querySelectorAll('[data-epg-date]').forEach(el => el.addEventListener('click', () => {
      const dk = el.dataset.epgDate;
      if (epgExpanded.has(dk)) epgExpanded.delete(dk); else epgExpanded.add(dk);
      updateDrawer(true);
    }));
    drawerEl.querySelectorAll('[data-catchup-idx]').forEach(btn => btn.addEventListener('click', () => {
      const [dk, idx] = btn.dataset.catchupIdx.split('|');
      const prog = epgGroups.find(x => x.dateKey === dk)?.items[Number(idx)];
      if (!prog) return;
      catchupRange = { startTime: prog.startTime, endTime: prog.endTime };
      const ep = episodes[epIndex] || {};
      const titleEl = root.querySelector('#pl-title-text');
      if (titleEl) titleEl.textContent = `${item.title} · ${ep.title || '正片'} (回看)`;
      const durEl = root.querySelector('#pl-dur');
      if (durEl) durEl.textContent = '00:00';
      resolvedStreams = [];
      streamIndex = 0;
      loadCurrentStream();
    }));
    drawerEl.querySelectorAll('[data-remind-idx]').forEach(btn => btn.addEventListener('click', () => {
      const [dk, idx] = btn.dataset.remindIdx.split('|');
      const prog = epgGroups.find(x => x.dateKey === dk)?.items[Number(idx)];
      if (prog) { toggleReminder(item.title, prog); updateDrawer(true); }
    }));
  }

  function updateDrawer(preserveScroll = true) {
    const shell = root.querySelector('#player-shell');
    if (!shell) return;
    const oldDrawer = shell.querySelector('.player-drawer');
    if (oldDrawer) {
      lastDrawerScrollTop = (oldDrawer.querySelector('.pl-drawer-scroll') || oldDrawer).scrollTop;
      oldDrawer.remove();
    }
    if (drawerOpen && engine === 'web') {
      shell.insertAdjacentHTML('beforeend', renderDrawer(lines, lineIndex, episodes, epIndex, item, drawerTab, epgGroups, epgExpanded, crossSourceMatches, crossSourceStatus, crossSourceSearching, switchingSourceIdx, lineStatusMap, switchingLineIdx, canonicalTitle, true));
      const newDrawer = shell.querySelector('.player-drawer');
      if (newDrawer) {
        const sc = newDrawer.querySelector('.pl-drawer-scroll') || newDrawer;
        if (preserveScroll) sc.scrollTop = lastDrawerScrollTop;
        bindDrawerEvents(newDrawer);
      }
    }
    root.querySelector('#pl-drawer-toggle')?.classList.toggle('is-active', drawerOpen && drawerTab !== 'sources');
    root.querySelector('#pl-switch-src')?.classList.toggle('is-active', drawerOpen && drawerTab === 'sources');
    const edge = root.querySelector('#pl-edge-handle');
    if (edge) {
      edge.textContent = drawerOpen ? '收起 ›' : '‹ 选集';
      edge.title = drawerOpen ? '收起侧栏' : '展开选集 / 换源';
    }
    const appEl = document.getElementById('app');
    if (appEl) {
      appEl.classList.remove('has-player-drawer');
      if (drawerOpen) appEl.classList.remove('player-hud-hidden');
    }
    if (engine !== 'web') {
      syncMpvDrawer();
    } else {
      syncMpvBoundsFn?.();
      requestAnimationFrame(() => syncMpvBoundsFn?.());
    }
    syncMpvOverlay();
  }

  function syncMpvDrawer() {
    if (engine === 'web') return;
    const crossSourcesPayload = (crossSourceMatches || []).map((m, idx) => {
      const mSrcId = m.item?.sourceId || m.sourceId || '';
      const mItemId = m.item?.id ?? m.raw?.vod_id ?? m.id ?? '';
      const isCur = mSrcId === item.sourceId && String(mItemId) === String(item.id);
      const srcName = m.sourceName || String(m.sub || '').split(' · ')[0] || m.title || '未知源';
      const fallbackRemark = String(m.sub || '').includes(' · ') ? String(m.sub).split(' · ').slice(1).join(' · ') : '';
      const remarkPart = m.remark || fallbackRemark || (m.title && m.title !== canonicalTitle ? m.title : '');
      const subParts = [remarkPart, ...(m.tags || []).filter(Boolean).slice(0, 2)].filter(Boolean);
      return {
        index: idx,
        sourceName: srcName,
        sub: subParts.join(' · '),
        latencyMs: Number(m.latencyMs || 0),
        isCurrent: isCur
      };
    });
    const linesPayload = (lines || []).map((l, idx) => {
      const st = lineStatusMap.get(idx);
      const statusText = st
        ? (st.ok && Number.isFinite(st.ms) ? `${st.ms}ms` : (st.ok || st.status === 'ok' ? '可用' : '异常'))
        : '';
      return { name: l.name || `线路 ${idx + 1}`, statusText };
    });
    const epsPayload = (episodes || []).map((ep, idx) => ({
      title: ep.title || `第${idx + 1}集`
    }));
    const nowSec = Math.floor(Date.now() / 1000);
    const sortedEpgGroups = [...(epgGroups || [])].sort((a, b) => {
      if (Boolean(a.isToday) !== Boolean(b.isToday)) return a.isToday ? -1 : 1;
      return String(b.dateKey || '').localeCompare(String(a.dateKey || ''));
    });
    const epgPayload = sortedEpgGroups.slice(0, 7).map((g) => ({
      dateKey: g.dateKey || '',
      isToday: Boolean(g.isToday),
      date: g.label || g.dateKey || '',
      items: (g.items || []).slice(0, 80).map((p, idx) => {
        const isNow = p.startTime <= nowSec && p.endTime >= nowSec;
        const isPast = p.endTime < nowSec;
        const t = new Date(p.startTime * 1000);
        const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
        return {
          time: hm,
          title: p.title || '',
          state: isNow ? '直播中' : (isPast && p.catchup ? '回看' : ''),
          catchupKey: (isPast && p.catchup) ? `${g.dateKey}|${idx}` : ''
        };
      })
    }));
    const liveChannels = item.isLive
      ? (episodes.length > 1
          ? episodes.map((ep, idx) => ({ index: idx, title: ep.title || `频道 ${idx + 1}`, isCurrent: idx === epIndex }))
          : (state.liveChannelCache?.[item.sourceId] || []).map((ch, idx) => ({
              index: idx,
              title: ch.title || `频道 ${idx + 1}`,
              isCurrent: ch.id === item.id || ch.link === item.link || ch.title === item.title
            })))
      : [];
    callHost('mpv.updateDrawer', {
      open: Boolean(drawerOpen),
      tab: drawerTab || (item.isLive ? 'epg' : 'episodes'),
      isLive: Boolean(item.isLive),
      inCatchup: Boolean(catchupRange),
      canonicalTitle: canonicalTitle || item.title || '',
      lines: linesPayload,
      lineIndex,
      switchingLineIdx,
      episodes: epsPayload,
      epIndex,
      epgGroups: epgPayload,
      liveChannels,
      crossSources: crossSourcesPayload,
      crossStatus: crossSourceStatus || '',
      crossSearching: Boolean(crossSourceSearching),
      switchingSourceIdx
    }).catch(() => {});
  }

  function applyMpvEnhanceFromSettings() {
    if (engine === 'web') return;
    callHost('mpv.setEnhance', {
      preset: state.settings.enhancePreset || 'raw',
      deband: Boolean(state.settings.enhanceDeband),
      rtxHdr: Boolean(state.settings.enhanceRtxHdr),
      interpolation: Boolean(state.settings.enhanceInterpolation)
    }).catch(() => {});
  }

  function applyMpvAudioEnhanceFromSettings() {
    if (engine === 'web') return;
    const mode = state.settings.audioEnhanceMode || 'off';
    const boost = Number(state.settings.audioBoost || 100);
    callHost('mpv.setAudioEnhance', { mode, boost, volume: currentVolume }).catch(() => {});
  }

  async function ensureHardwareStatus() {
    if (!state.gpuInfo) {
      try { state.gpuInfo = await callHost('mpv.getGpuInfo'); } catch { }
    }
    try {
      const ls = await callHost('ls.detect', { path: state.settings.lsPath || '' });
      if (ls) state.lsStatus = ls;
    } catch { }
  }

  async function toggleLosslessScaling(enable) {
    if (lsToggleBusy) return;
    lsToggleBusy = true;
    try {
      if (enable) {
        if (drawerOpen) {
          drawerOpen = false;
          updateDrawer(false);
        }
        if (state.settings.enhanceInterpolation) {
          lsPrevInterp = true;
          await saveSettings({ enhanceInterpolation: false }, true);
          applyMpvEnhanceFromSettings();
        }
        const res = await callHost('ls.toggle', {
          path: state.settings.lsPath || state.lsStatus?.path || '',
          hotkey: state.settings.lsHotkey || 'Ctrl+Alt+S',
          enable: true
        });
        if (res?.ok) {
          state.lsStatus = { ...(state.lsStatus || {}), found: true, path: res.path || state.lsStatus?.path || '', active: true };
          showOsd('小黄鸭补帧已接管 (LSFG)');
        } else {
          showOsd(res?.message || '小黄鸭启动失败');
        }
      } else {
        await callHost('ls.toggle', {
          path: state.settings.lsPath || state.lsStatus?.path || '',
          hotkey: state.settings.lsHotkey || 'Ctrl+Alt+S',
          enable: false
        });
        state.lsStatus = { ...(state.lsStatus || {}), active: false };
        if (lsPrevInterp) {
          lsPrevInterp = null;
          await saveSettings({ enhanceInterpolation: true }, true);
          applyMpvEnhanceFromSettings();
        }
        showOsd('已关闭小黄鸭补帧');
      }
      syncMpvOverlay();
    } finally {
      lsToggleBusy = false;
    }
  }

  function ensureSwitchSourcesLoaded(forceRefresh = false) {
    const kw = (canonicalTitle || item.title || '').trim();
    const titleKey = normalizeMediaTitle(kw) || kw;
    const apiKey = `cross_src:${titleKey}`;
    if (!forceRefresh) {
      if (crossSourceLoadedKey === titleKey && (crossSourceMatches.length > 0 || crossSourceSearching || crossSourceStatus)) {
        return;
      }
      const cached = state.apiCache.get(apiKey);
      if (cached && cached.expiresAt > Date.now()) {
        crossSourceMatches = cached.matches || [];
        crossSourceStatus = cached.status || `跨源换源 · 共 ${crossSourceMatches.length} 条结果`;
        crossSourceLoadedKey = titleKey;
        return;
      }
    }
    if (crossSourceSearching) return;
    crossSourceLoadedKey = titleKey;
    crossSourceSearching = true;
    crossSourceStatus = `正在搜索「${kw}」可用片源...`;
    if (drawerOpen && drawerTab === 'sources') updateDrawer(true);
    startCrossSourceSearch((status) => {
      crossSourceStatus = status;
      if (drawerOpen && drawerTab === 'sources') updateDrawer(true);
    }, kw).finally(() => {
      crossSourceSearching = false;
      const finalStatus = `跨源换源 · 共 ${crossSourceMatches.length} 条结果`;
      crossSourceStatus = finalStatus;
      state.apiCache.set(apiKey, {
        matches: [...crossSourceMatches],
        status: finalStatus,
        expiresAt: Date.now() + 15 * 60_000
      });
      if (drawerOpen && drawerTab === 'sources') updateDrawer(true);
    });
  }

  function openSwitchDrawer() {
    if (drawerOpen && drawerTab === 'sources') {
      drawerOpen = false;
      if (errorOverlayActive) draw();
      else updateDrawer(false);
      return;
    }
    drawerOpen = true;
    drawerTab = 'sources';
    ensureSwitchSourcesLoaded(false);
    if (errorOverlayActive) draw();
    else updateDrawer(false);
  }

  function updateGeekOverlay() {
    const stage = root.querySelector('#player-stage');
    if (!stage) return;
    stage.querySelector('#pl-geek')?.remove();
    if (!geekOn) return;
    const engineLabel = { web: 'WebView2', mpv: 'MPV', mpv_hw: 'MPV 硬解' }[engine] || 'WebView2';
    stage.insertAdjacentHTML('beforeend', `
      <div id="pl-geek" style="position:absolute;top:64px;left:22px;padding:10px 14px;border-radius:10px;background:rgba(10,12,16,0.78);font-size:12px;color:#d6deeb;pointer-events:none;z-index:20;">
        <div>引擎: ${engineLabel} · 速度: ${playbackRate}x</div>
        <div>分辨率: <span id="gk-res">${mpvState.width || '-'}×${mpvState.height || '-'}</span> · 丢帧: <span id="gk-drop">${mpvState.dropped || 0}</span></div>
      </div>
    `);
  }

  function updateLiveShiftOnSeek(targetSec) {
    if (!item.isLive || catchupRange) return;
    if (mpvState.duration > 5 && targetSec < mpvState.duration - 5) {
      userLiveShifted = true;
    } else if (mpvState.duration <= 5 || targetSec >= mpvState.duration - 3) {
      userLiveShifted = false;
    }
  }

  function seekTo(sec, exact = false) {
    updateLiveShiftOnSeek(sec);
    if (engine !== 'web') {
      mpvState.timePos = sec;
      seekLockUntil = Date.now() + 2200;
      callHost('mpv.seek', { seconds: sec, exact: Boolean(exact) });
      syncMpvOverlay();
    } else {
      const v = root.querySelector('#video-el');
      if (v) v.currentTime = sec;
    }
    clearTimeout(seekSaveTimer);
    seekSaveTimer = setTimeout(() => saveProgress(false), 1500);
  }

  function queueSeekDelta(deltaSec) {
    if (item.isLive && !catchupRange) return;
    const d = getDurTime();
    pendingSeekDelta += deltaSec;
    const base = seekDeltaTarget !== null ? seekDeltaTarget : getCurTime();
    const rawNext = base + deltaSec;
    const nextT = Math.max(0, d > 0 ? Math.min(d, rawNext) : rawNext);
    if (engine !== 'web') {
      seekDeltaTarget = nextT;
      mpvState.timePos = nextT;
      seekLockUntil = Date.now() + 2200;
      const sign = pendingSeekDelta >= 0 ? `+${pendingSeekDelta}s` : `${pendingSeekDelta}s`;
      showOsd(`${pendingSeekDelta >= 0 ? '快进' : '快退'} ${sign} · ${fmtTime(nextT)}`);
      clearTimeout(seekDeltaTimer);
      seekDeltaTimer = setTimeout(() => {
        const target = seekDeltaTarget;
        seekDeltaTarget = null;
        pendingSeekDelta = 0;
        if (target !== null) seekTo(target, true);
      }, 120);
    } else {
      seekTo(nextT);
      pendingSeekDelta = 0;
      showOsd(`${deltaSec >= 0 ? '快进 +5s' : '快退 -5s'} · ${fmtTime(nextT)}`);
    }
  }

  function setRate(r, persist = false) {
    if (engine !== 'web') callHost('mpv.setProp', { name: 'speed', value: String(r) });
    else {
      const v = root.querySelector('#video-el');
      if (v) v.playbackRate = r;
    }
    if (persist) saveSettings({ defaultSpeed: r }, true);
  }

  async function refreshCurrentSourceDetailAndMatchEp() {
    if (item.isLive) return false;
    const src = getActiveSource();
    if (!src) return false;
    try {
      const oldLine = lines[lineIndex];
      const oldEpTitle = String(episodes[epIndex]?.title || '').trim();
      const d = await Promise.race([
        loadJsSourceDetail(src, item),
        new Promise((_, rej) => setTimeout(() => rej(new Error('刷新详情超时')), 10000))
      ]);
      if (isStale() || !d?.lines?.length) return false;

      let nextLines = d.lines;
      let nextLineIdx = nextLines.findIndex(l =>
        (oldLine?.id && l.id === oldLine.id) || (oldLine?.name && l.name === oldLine.name)
      );
      if (nextLineIdx < 0) nextLineIdx = Math.max(0, Math.min(lineIndex, nextLines.length - 1));

      if ((!nextLines[nextLineIdx]?.episodes || nextLines[nextLineIdx].episodes.length === 0) && nextLines[nextLineIdx]?.id) {
        try {
          const ld = await Promise.race([
            loadJsSourceDetail(src, { ...item, lineId: nextLines[nextLineIdx].id }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('刷新线路超时')), 8000))
          ]);
          const loadedLine = ld?.lines?.find(l => l.id === nextLines[nextLineIdx].id) || ld?.lines?.[0];
          if (loadedLine?.episodes?.length) {
            nextLines[nextLineIdx] = { ...nextLines[nextLineIdx], episodes: loadedLine.episodes };
          }
        } catch { }
      }

      const nextEps = nextLines[nextLineIdx]?.episodes || [];
      if (nextEps.length === 0) return false;

      let nextEpIdx = oldEpTitle ? nextEps.findIndex(e => String(e.title || '').trim() === oldEpTitle) : -1;
      if (nextEpIdx < 0) nextEpIdx = Math.max(0, Math.min(epIndex, nextEps.length - 1));

      lines = nextLines;
      lineIndex = nextLineIdx;
      episodes = nextEps;
      epIndex = nextEpIdx;
      item.lines = nextLines;
      return true;
    } catch {
      return false;
    }
  }

  async function loadCurrentStream(autoRetry = true, opts = {}) {
    const mySeq = ++playSeq;
    const isStale = () => disposed || mySeq !== playSeq || state.route?.name !== 'player';
    noVideoTicks = 0;
    userLiveShifted = false;
    livePausedAt = 0;
    nextPromptDismissed = false;
    movieEndedPromptActive = false;
    movieEndedDismissed = false;
    currentNativeDanmaku = null;
    cleanup(true);
    callHost('webView.hide', { stopMedia: true }).catch(() => {});
    window.__mhtPauseBgAudio?.();
    const video = root.querySelector('#video-el');
    if (!video || isStale()) return;
    if (engine !== 'web') {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch { }
    }

    if (episodes.length === 0 && params.lazyLiveDetail && params.sourceData) {
      setStatusOverlay('loading', '正在连接频道...');
      try {
        const cacheKey = `live_detail:${item.sourceId || ''}:${item.link || item.id || ''}`;
        const cached = state.apiCache.get(cacheKey);
        let d = (cached && cached.expiresAt > Date.now()) ? cached.data : null;
        if (!d) {
          d = await loadJsSourceDetail(params.sourceData, item);
          if (isStale()) return;
          if (d?.lines?.length > 0) {
            state.apiCache.set(cacheKey, { data: d, expiresAt: Date.now() + 5 * 60_000 });
          }
        }
        if (d?.lines?.length > 0 && d.lines[0].episodes?.length > 0) {
          lines = d.lines;
          lineIndex = 0;
          episodes = d.lines[0].episodes;
          epIndex = 0;
          Object.assign(item, d, { isLive: true });
          const titleEl = root.querySelector('#pl-title-text');
          if (titleEl) titleEl.textContent = `${item.title} · ${episodes[0]?.title || '直播'}`;
          if (drawerOpen) updateDrawer(true);
        } else {
          setStatusOverlay('error', '未获取到频道播放线路');
          return;
        }
      } catch (e) {
        const msg = formatSourceError(e);
        logDiag('error', 'liveDetail', msg);
        setStatusOverlay('error', msg);
        return;
      }
    }

    const ep = episodes[epIndex];
    if (!ep) return;

    let rawUrl = ep.url || '';
    let headers = ep.headers || {};
    const srcForPrefetch = (!rawUrl && ep.link) ? getActiveSource() : null;
    const pfEntry = (srcForPrefetch && !catchupRange) ? prefetchedPlayMap.get(`${srcForPrefetch.id}:${ep.link}`) : null;
    const hasWarmStream = Boolean(rawUrl || (pfEntry && pfEntry.expiresAt > Date.now() && pfEntry.streams?.length > 0));
    const seamlessCut = Boolean(opts.seamless && hasWarmStream && engine !== 'web');
    if (!seamlessCut) {
      setStatusOverlay('loading', '正在解析播放地址...');
    }
    let manifest = '';
    let baseUrl = '';
    let mimeType = '';
    let activeProcessor = null;
    let cencDashMeta = null;
    let cencMp4Meta = null;
    hlsLevels = [];
    activeHlsLevel = -1;

    if ((!rawUrl || catchupRange) && ep.link) {
      let slowHintTimer = null;
      try {
        const src = getActiveSource();
        if (src) {
          const prevEmpty = resolvedStreams.length === 0;
          const pfKey = `${src.id}:${ep.link}`;
          const pf = !catchupRange ? prefetchedPlayMap.get(pfKey) : null;
          if (pf && pf.expiresAt > Date.now() && pf.streams?.length > 0) {
            resolvedStreams = pf.streams;
          } else {
            slowHintTimer = setTimeout(() => {
              if (!isStale()) {
                const lt = root.querySelector('#pl-loading-text');
                if (lt) lt.textContent = '正在冷启动 / 过盾解析，请稍候...';
              }
            }, 6000);
            resolvedStreams = await Promise.race([
              resolveJsSourcePlay(src, ep, catchupRange || {}),
              new Promise((_, rej) => setTimeout(() => rej(new Error('解析播放地址超时')), 18000))
            ]);
          }
          clearTimeout(slowHintTimer);
          if (isStale()) return;
          if (prevEmpty && streamIndex === 0 && resolvedStreams.length > 1) {
            streamIndex = pickHighestQualityIndex(resolvedStreams);
          }
          syncStreamButton();
        }
      } catch (e) {
        clearTimeout(slowHintTimer);
        if (isStale()) return;
        const msg = formatSourceError(e);
        const retryCount = Number(opts.retryCount || 0);
        if (retryCount < 2 && /超时|timeout|sending the request|network|connection|reset|socket|EOF|TLS|SSL|ECONN|502|503|504/i.test(msg)) {
          resolvedStreams = [];
          setStatusOverlay('loading', retryCount === 0 ? '网络波动，正在自动重试...' : '正在再次重试连接...');
          await new Promise(r => setTimeout(r, 450));
          if (!isStale()) return loadCurrentStream(false, { ...opts, retryCount: retryCount + 1 });
          return;
        }
        if (!opts.detailRefreshed && !item.isLive && /媒体地址|超时|timeout|sending the request|403|404|502|503|失效|过期|未获取到|空/i.test(msg)) {
          setStatusOverlay('loading', '播放地址已过期，正在刷新剧集信息...');
          const refreshed = await refreshCurrentSourceDetailAndMatchEp();
          if (isStale()) return;
          if (refreshed) {
            resolvedStreams = [];
            streamIndex = 0;
            prefetchedPlayMap.clear();
            return loadCurrentStream(false, { ...opts, detailRefreshed: true });
          }
        }
        logDiag('error', 'play', msg);
        setStatusOverlay('error', msg);
        return;
      }
    }

    if (resolvedStreams.length > 0) {
      const pick = resolvedStreams[streamIndex] || resolvedStreams[0];
      currentNativeDanmaku = pick?.danmaku || resolvedStreams.find(s => s?.danmaku)?.danmaku || null;
      rawUrl = pick.url || '';
      headers = pick.headers || {};
      manifest = pick.manifest || '';
      baseUrl = pick.baseUrl || '';
      mimeType = pick.mimeType || pick.mime || '';
      activeProcessor = pick.processor || null;
      cencDashMeta = pick.cencDash || null;
      cencMp4Meta = pick.cenc || null;
      if (pick.processor?.playlist) {
        try {
          const src = getActiveSource();
          if (src) {
            const plRes = await invokeMediaPlaylist(src, { context: pick.processor.context || {} });
            if (plRes?.manifest) {
              manifest = plRes.manifest;
              baseUrl = plRes.baseUrl || rawUrl;
            }
          }
        } catch (e) {
          logDiag('warn', 'mediaPlaylist', e.message);
        }
      }
    }

    const adFilter = state.settings.adFilterScope === 'all' || (state.settings.adFilterScope === 'vod' && String(item.sourceId).startsWith('vod_'));
    let playUrl = '';
    let isHls = false;
    if (manifest) {
      playUrl = await registerMemoryHls(manifest, baseUrl, headers);
      isHls = true;
      if (item.isLive && !catchupRange && activeProcessor?.playlist) {
        try {
          const memId = new URL(playUrl).searchParams.get('id');
          const src = getActiveSource();
          if (memId && src) {
            let refreshing = false;
            let manifestFailCount = 0;
            let sameManifestCount = 0;
            let lastManifestSig = '';
            let currentCtx = activeProcessor.context || {};
            let healing = false;
            liveManifestTimer = setInterval(async () => {
              if (refreshing || isStale()) return;
              refreshing = true;
              try {
                const plRes = await invokeMediaPlaylist(src, { context: currentCtx });
                if (plRes?.manifest) {
                  const sig = `${plRes.manifest.length}:${plRes.manifest.slice(-160)}`;
                  if (sig === lastManifestSig) sameManifestCount++;
                  else { lastManifestSig = sig; sameManifestCount = 0; }
                  manifestFailCount = 0;
                  await updateMemoryHls(memId, plRes.manifest, plRes.baseUrl || rawUrl, headers);
                } else {
                  manifestFailCount++;
                }
              } catch {
                manifestFailCount++;
              } finally {
                refreshing = false;
              }

              if ((manifestFailCount >= 2 || sameManifestCount >= 4) && !healing && !isStale() && ep?.link) {
                healing = true;
                try {
                  const freshStreams = await Promise.race([
                    resolveJsSourcePlay(src, ep, {}),
                    new Promise((_, rej) => setTimeout(() => rej(new Error('heal timeout')), 12000))
                  ]);
                  if (!isStale() && Array.isArray(freshStreams) && freshStreams.length > 0) {
                    const pickIdx = Math.min(streamIndex, freshStreams.length - 1);
                    const nextPick = freshStreams[pickIdx] || freshStreams[0];
                    if (nextPick?.processor?.context) {
                      currentCtx = nextPick.processor.context;
                      const plRes2 = await invokeMediaPlaylist(src, { context: currentCtx });
                      if (plRes2?.manifest) {
                        lastManifestSig = `${plRes2.manifest.length}:${plRes2.manifest.slice(-160)}`;
                        manifestFailCount = 0;
                        sameManifestCount = 0;
                        await updateMemoryHls(memId, plRes2.manifest, plRes2.baseUrl || nextPick.url || rawUrl, nextPick.headers || headers);
                      }
                    }
                  }
                } catch { }
                finally { healing = false; }
              }
            }, 3500);
          }
        } catch { }
      }
    } else if (rawUrl) {
      const baseProxy = buildMediaProxyUrl(rawUrl, headers);
      const forceDirect = state.settings.sidecarProxy?.sourceRules?.[item.sourceId]?.mode === 'direct';
      playUrl = `${baseProxy}${adFilter ? '&adFilter=1' : ''}${forceDirect ? '&direct=1' : ''}`;
      isHls = /\.m3u8(\?|$|#)/i.test(rawUrl) || /mpegurl|hls/i.test(mimeType);
    }

    if (!playUrl) {
      if (!opts.detailRefreshed && !item.isLive) {
        setStatusOverlay('loading', '播放地址已过期，正在刷新剧集信息...');
        const refreshed = await refreshCurrentSourceDetailAndMatchEp();
        if (isStale()) return;
        if (refreshed) {
          resolvedStreams = [];
          streamIndex = 0;
          prefetchedPlayMap.clear();
          return loadCurrentStream(false, { ...opts, detailRefreshed: true });
        }
      }
      if (autoRetry) {
        resolvedStreams = [];
        streamIndex = 0;
        prefetchedPlayMap.clear();
        setStatusOverlay('loading', '首次解析未就绪，正在自动重试...');
        await new Promise(r => setTimeout(r, 400));
        if (!isStale()) return loadCurrentStream(false, { ...opts, detailRefreshed: true });
        return;
      }
      setStatusOverlay('error', '未获取到可播放地址，请尝试切换线路或跨源换源');
      return;
    }

    if (!seamlessCut) {
      setStatusOverlay('loading', '正在连接媒体流...');
    }

    if (engine !== 'web') {
      const normalizeCencKeyToHex = (rawKey) => {
        const s = String(rawKey || '').trim();
        if (!s) return '';
        if (/^[0-9a-fA-F]{32}$/.test(s)) return s.toLowerCase();
        try {
          const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
          const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
          if (bin.length === 16) {
            return Array.from(bin, ch => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('');
          }
        } catch { }
        return '';
      };

      let decryptionKey = '';
      let audioUrl = '';
      let mpvTargetUrl = rawUrl || playUrl;
      let mpvHeaders = headers;

      if (cencDashMeta) {
        decryptionKey = normalizeCencKeyToHex(cencDashMeta.keys?.[0]?.key || cencDashMeta.key);
        mpvTargetUrl = cencDashMeta.video?.url || rawUrl || playUrl;
        audioUrl = cencDashMeta.audio?.url || '';
      } else if (cencMp4Meta) {
        decryptionKey = normalizeCencKeyToHex(cencMp4Meta.key || cencMp4Meta.keys?.[0]?.key);
      }

      mpvState = { paused: false, timePos: pendingSeekSec || 0, duration: 0, bufferedEnd: 0, width: 0, height: 0, dropped: 0 };
      const isWebCinema = Boolean(params.fromWebCinema || item.sourceId === 'web_cinema' || String(item.sourceId || '').startsWith('web_'));
      const useProxyUrl = !decryptionKey && Boolean(isWebCinema || manifest || (adFilter && isHls) || (item.isLive && headers && Object.keys(headers).length > 0));
      const ok = await callHost('mpv.play', {
        url: useProxyUrl ? playUrl : mpvTargetUrl,
        headers: useProxyUrl ? {} : mpvHeaders,
        hwdec: engine === 'mpv_hw' || engine === 'auto',
        startSec: pendingSeekSec,
        isLive: Boolean(item.isLive && !catchupRange),
        voMode: state.settings.mpvVoMode || 'auto',
        preferDedicatedGpu: state.settings.preferDedicatedGpu !== false,
        decryptionKey: decryptionKey || undefined,
        audioUrl: audioUrl || undefined
      });
      if (isStale()) {
        if (ok) callHost('mpv.stop').catch(() => {});
        return;
      }
      if (ok) {
        if (pendingSeekSec > 0) {
          showToast(`已从 ${fmtTime(pendingSeekSec)} 续播`);
          pendingSeekSec = 0;
        }
        setStatusOverlay('hidden');
        if (seamlessCut) {
          showOsd(`已切换至 ${ep.title}`);
        }
        syncMpvBoundsFn?.();
        callHost('mpv.setProp', { name: 'speed', value: String(playbackRate) });
        applyMpvAspect(aspectMode);
        await ensureHardwareStatus();
        if (state.settings.autoEnhanceByCategory) {
          const srcObj = getActiveSource();
          const hint = `${srcObj?.category || ''} ${srcObj?.name || ''} ${item.type || ''}`.toLowerCase();
          if (item.isLive) {
            await saveSettings({ enhancePreset: 'raw', enhanceDeband: true }, true);
          } else if (/anime|动漫|番剧|国漫|日漫/.test(hint)) {
            await saveSettings({ enhancePreset: 'anime_balanced', enhanceDeband: false }, true);
          } else {
            const p = state.gpuInfo?.hasNvidiaRtx ? 'rtx_vsr' : 'cinema_clear';
            await saveSettings({ enhancePreset: p }, true);
          }
        }
        applyMpvEnhanceFromSettings();
        applyMpvAudioEnhanceFromSettings();
        syncMpvOverlay();
        let trackPollTicks = 0;
        let mpvPolling = false;
        let liveHealthyTicks = 0;
        let liveHardDeadTicks = 0;
        mpvPollTimer = setInterval(async () => {
          if (disposed || mySeq !== playSeq || state.route?.name !== 'player') {
            clearInterval(mpvPollTimer);
            return;
          }
          if (mpvPolling) return;
          mpvPolling = true;
          try {
            const fresh = await callHost('mpv.getState');
            if (disposed || mySeq !== playSeq || state.route?.name !== 'player') return;
            if (fresh.duration <= 0 && mpvState.duration > 0) fresh.duration = mpvState.duration;
            if (Date.now() < seekLockUntil) {
              if (fresh.timePos > 0 && Math.abs(fresh.timePos - mpvState.timePos) < 2.5) {
                seekLockUntil = 0;
              } else {
                fresh.timePos = mpvState.timePos;
              }
            } else if (fresh.timePos <= 0 && mpvState.timePos > 0 && fresh.duration > 0) {
              fresh.timePos = mpvState.timePos;
            }
            mpvState = fresh;
            if (!mpvState.paused && mpvState.timePos > 1.5 && mpvState.width === 0 && mpvState.height === 0) {
              noVideoTicks++;
              if (noVideoTicks >= 5 && engine === 'mpv_hw' && !autoSwitchedSoftDecode) {
                autoSwitchedSoftDecode = true;
                noVideoTicks = 0;
                const keep = mpvState.timePos > 3 ? Math.floor(mpvState.timePos) : 0;
                engine = 'mpv';
                if (!item.isLive && keep > 0) pendingSeekSec = keep;
                saveSettings({ playerEngine: 'mpv' }, true);
                showToast('检测到硬解无画面，已自动切换 MPV 软解');
                draw();
                return;
              }
            } else if (mpvState.width > 0) {
              noVideoTicks = 0;
            }
            if (item.isLive && !catchupRange) {
              if (mpvState.paused) {
                if (livePausedAt === 0) livePausedAt = Date.now();
              } else if (livePausedAt > 0) {
                if (Date.now() - livePausedAt >= 5000) userLiveShifted = true;
                livePausedAt = 0;
              }
            }
            if (item.isLive && !catchupRange && !mpvState.paused) {
              const hardDead = Boolean(fresh.eofReached || fresh.idleActive);
              if (hardDead) liveHardDeadTicks++;
              else liveHardDeadTicks = 0;
              const atTail = fresh.duration > 0 && fresh.timePos >= fresh.duration - 0.6;
              const stagnant = lastLiveTimePos >= 0 && Math.abs(fresh.timePos - lastLiveTimePos) < 0.04;
              if (atTail || stagnant || hardDead) {
                liveStallTicks++;
                liveHealthyTicks = 0;
                if ((liveHardDeadTicks >= 2 || liveStallTicks >= 8) && liveReconnectCount < 8) {
                  liveStallTicks = 0;
                  liveHardDeadTicks = 0;
                  liveReconnectCount++;
                  lastLiveTimePos = -1;
                  resolvedStreams = [];
                  prefetchedPlayMap.clear();
                  showOsd('直播信号波动，正在刷新源地址重连...');
                  loadCurrentStream(false);
                  return;
                }
              } else {
                liveStallTicks = 0;
                liveHealthyTicks++;
                if (liveHealthyTicks >= 45) {
                  liveReconnectCount = 0;
                }
              }
              lastLiveTimePos = fresh.timePos;
            }
            trackPollTicks++;
            if (trackPollTicks === 1 || trackPollTicks === 3 || trackPollTicks % 20 === 0) {
              try { mpvTracksCache = (await callHost('mpv.getTracks')) || { audio: [], sub: [] }; } catch { }
            }
            if (danmakuOn && !mpvState.paused) emitDanmakuAt(mpvState.timePos, root.querySelector('#danmaku-layer'));
            if (mpvState.duration > 0 || mpvState.timePos > 1) {
              if (rollbackWatchdogTimer) {
                clearTimeout(rollbackWatchdogTimer);
                rollbackWatchdogTimer = null;
                lastGoodSnapshot = null;
                if (!lineStatusMap.has(lineIndex)) {
                  lineStatusMap.set(lineIndex, { status: 'ok' });
                  if (drawerOpen && drawerTab === 'episodes') updateDrawer(true);
                }
              }
              if (!item.isLive && mpvState.duration > 0 && mpvState.timePos > 3) {
                lastValidPlaySec = Math.floor(mpvState.timePos);
              }
            }
            if (mpvState.duration > 0 || mpvState.eofReached) {
              checkAutoNextCountdown(mpvState.timePos, mpvState.duration, Boolean(mpvState.eofReached));
            }
            if (!item.isLive && !catchupRange && mpvState.duration > 60) {
              const introSec = Number(getShowSkip().intro || 0);
              const skipKey = `${epIndex}:${introSec}`;
              if (introSec >= 5 && mpvState.timePos >= 1 && mpvState.timePos < introSec - 2 && skipIntroShownForKey !== skipKey) {
                skipIntroShownForKey = skipKey;
                skipIntroPromptText = `跳过片头 (${fmtTime(introSec)})`;
                clearTimeout(skipIntroPromptTimer);
                skipIntroPromptTimer = setTimeout(() => {
                  skipIntroPromptText = '';
                  syncMpvOverlay();
                }, 8000);
              } else if (skipIntroPromptText && (mpvState.timePos >= introSec || introSec <= 0)) {
                skipIntroPromptText = '';
                clearTimeout(skipIntroPromptTimer);
              }
            } else if (skipIntroPromptText) {
              skipIntroPromptText = '';
              clearTimeout(skipIntroPromptTimer);
            }
            const prefetchDelay = (mpvState.duration > 0 && mpvState.duration <= 600) ? 3 : 15;
            if (!item.isLive && !isMovieContent(mpvState.duration) && mpvState.timePos > prefetchDelay && epIndex + 1 < episodes.length) {
              const nextEp = episodes[epIndex + 1];
              const srcObj = getActiveSource();
              if (srcObj && nextEp?.link && !nextEp.url) {
                const pfKey = `${srcObj.id}:${nextEp.link}`;
                const existingPf = prefetchedPlayMap.get(pfKey);
                if ((!existingPf || existingPf.expiresAt <= Date.now()) && prefetchingEpKey !== pfKey) {
                  prefetchingEpKey = pfKey;
                  resolveJsSourcePlay(srcObj, nextEp, {}).then(streams => {
                    if (streams?.length > 0) {
                      prefetchedPlayMap.set(pfKey, { streams, expiresAt: Date.now() + 120_000 });
                    }
                  }).catch(() => {}).finally(() => {
                    if (prefetchingEpKey === pfKey) prefetchingEpKey = '';
                  });
                }
              }
            }
            syncMpvOverlay();
          } finally {
            mpvPolling = false;
          }
        }, 450);
        if (danmakuOn) loadDanmaku(item.title, ep.title);
        if (item.isLive && epgGroups.length === 0) loadLiveEpg(ep);
        return;
      }
      engine = 'web';
    }

    if (isHls && window.Hls && window.Hls.isSupported()) {
      const hlsCfg = {};
      if (activeProcessor && (activeProcessor.request || activeProcessor.response)) {
        const srcObj = getActiveSource();
        if (srcObj) {
          hlsCfg.loader = createSourceHlsLoader(srcObj, activeProcessor, headers);
        }
      }
      hls = new window.Hls(hlsCfg);
      hls.loadSource(playUrl);
      hls.attachMedia(video);
      hls.on(window.Hls.Events.MANIFEST_PARSED, (_, data) => {
        hlsLevels = (data?.levels || hls.levels || []).map((lv, idx) => ({
          index: idx,
          label: lv.height ? `${lv.height}P` : `${Math.round((lv.bitrate || 0) / 1000)}kbps`
        }));
        syncStreamButton();
        setStatusOverlay('hidden');
        video.play().catch(() => {});
      });
      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (data.fatal) {
          logDiag('error', 'hls', data.details || 'fatal');
          if (streamIndex + 1 < resolvedStreams.length) {
            streamIndex++;
            showToast('线路异常，自动切换备用线路...');
            loadCurrentStream();
          } else {
            setStatusOverlay('error', `HLS 播放失败 (${data.details || '网络或格式不支持'})`);
          }
        }
      });
    } else {
      video.src = playUrl;
      video.play().catch(() => {});
    }
    video.playbackRate = playbackRate;

    if (danmakuOn) loadDanmaku(item.title, ep.title);
    if (item.isLive && epgGroups.length === 0) loadLiveEpg(ep);
  }

  async function loadLiveEpg(ep) {
    try {
      const src = getActiveSource();
      const epPrefix = ep?.link && ep.link.startsWith('mht:episode:') ? 'mht:episode:' : '';
      let cacheKey = `epg:${item.sourceId || ''}:${item.epgId || item.title || ''}`;
      let identity = null;
      if (src && epPrefix) {
        identity = JSON.parse(decodeURIComponent(ep.link.slice(epPrefix.length)));
        cacheKey = `epg:${item.sourceId || ''}:${identity.contentId || ''}`;
      }

      const cached = state.apiCache.get(cacheKey);
      let list = (cached && cached.expiresAt > Date.now()) ? cached.data : null;
      if (!list) {
        if (src && identity) {
          list = await loadJsSourceProgrammes(src, identity.contentId, false);
        } else {
          list = await loadXmltvProgrammes(item.epgUrl, item.title, item.epgId);
        }
        if (Array.isArray(list) && list.length > 0) {
          state.apiCache.set(cacheKey, { data: list, expiresAt: Date.now() + 10 * 60_000 });
        }
      }
      epgGroups = groupProgrammesByDate(list || []);
      for (const g of epgGroups) if (g.isToday) epgExpanded.add(g.dateKey);
      if (epgGroups.length > 0 && drawerOpen && drawerTab === 'epg') updateDrawer(true);
    } catch { }
  }

  async function loadDanmaku(title, epTitle) {
    const seq = ++danmakuLoadSeq;
    danmakuList = [];
    danmakuCursor = 0;
    lastDanmakuEmitSec = -1;
    if (engine === 'mpv') callHost('mpv.danmakuClear', {}).catch(() => {});
    const workKey = `${showKey}:${epIndex}`;
    try {
      const src = getActiveSource();
      if (src?.code && /__wbHongguoDanmakuPage/.test(src.code)) {
        try {
          const ep = episodes[epIndex] || {};
          const res = await invokeJsSource(src, '__wbHongguoDanmakuPage', [{ id: ep.id || item.id, page: 1 }]);
          if (seq !== danmakuLoadSeq) return;
          const comments = res?.comments || res?.items || [];
          if (Array.isArray(comments) && comments.length > 0) {
            danmakuList = comments.map(c => ({
              time: Number(c.timeMs || c.time || 0) / (c.timeMs ? 1000 : 1),
              color: c.color || '#ffffff',
              text: String(c.text || c.content || '')
            })).filter(x => x.text).sort((a, b) => a.time - b.time);
            if (engine === 'mpv') callHost('mpv.osd', { text: `已加载 ${danmakuList.length} 条弹幕` }).catch(() => {});
            return;
          }
        } catch { }
      }
      if (currentNativeDanmaku) {
        try {
          const nativeList = await fetchNativeDanmaku(currentNativeDanmaku);
          if (seq !== danmakuLoadSeq) return;
          if (nativeList.length > 0) {
            danmakuList = nativeList;
            if (engine === 'mpv') callHost('mpv.osd', { text: `已加载 ${danmakuList.length} 条原站弹幕` }).catch(() => {});
            return;
          }
        } catch { }
      }
      let match = getSavedDanmakuMatch(workKey);
      if (!match) {
        const candidates = await searchDandanEpisodes(title, epTitle);
        if (seq !== danmakuLoadSeq) return;
        if (candidates.length > 0) {
          match = candidates[0];
          saveDanmakuMatch(workKey, match);
        }
      }
      if (match?.episodeId) {
        const loaded = await fetchDandanComments(match.episodeId);
        if (seq !== danmakuLoadSeq) return;
        danmakuList = loaded;
        if (danmakuList.length > 0 && engine === 'mpv') {
          callHost('mpv.osd', { text: `已加载 ${danmakuList.length} 条弹幕` }).catch(() => {});
        }
      }
    } catch (e) {
      logDiag('warn', 'danmaku', e.message);
    }
  }

  function emitDanmakuAt(sec, layer) {
    if ((engine !== 'mpv' && !layer) || danmakuList.length === 0) return;
    const adjSec = sec + Number(state.settings.danmakuOffsetSec || 0);

    // 拖动进度条或大幅跳转时，重定位弹幕游标
    if (lastDanmakuEmitSec < 0 || adjSec < lastDanmakuEmitSec - 1.5 || adjSec > lastDanmakuEmitSec + 5) {
      if (engine === 'mpv' && lastDanmakuEmitSec >= 0) {
        callHost('mpv.danmakuClear', {}).catch(() => {});
      }
      let lo = 0, hi = danmakuList.length;
      const targetTime = adjSec - 0.5;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (danmakuList[mid].time < targetTime) lo = mid + 1;
        else hi = mid;
      }
      danmakuCursor = lo;
    }
    lastDanmakuEmitSec = adjSec;

    const batch = [];
    while (danmakuCursor < danmakuList.length && danmakuList[danmakuCursor].time <= adjSec) {
      const dm = danmakuList[danmakuCursor++];
      if (adjSec - dm.time > 2.2) continue;
      batch.push(dm);
      if (batch.length >= 20) break;
    }
    if (batch.length === 0) return;

    const maxLanes = Number(state.settings.danmakuDensity || 8);
    if (engine === 'mpv') {
      callHost('mpv.danmakuEmit', {
        items: batch.map(d => ({ text: d.text, color: d.color })),
        fontSize: Number(state.settings.danmakuFontSize || 22),
        opacity: Number(state.settings.danmakuOpacity || 85) / 100,
        areaPct: Number(state.settings.danmakuArea || 50),
        speed: Number(state.settings.danmakuSpeed || 1.0),
        maxLanes
      }).catch(() => {});
      return;
    }

    const durSec = 7.5 / Number(state.settings.danmakuSpeed || 1.0);
    for (const dm of batch) {
      const span = document.createElement('span');
      span.textContent = dm.text;
      const lane = Math.floor(Math.random() * maxLanes);
      span.style.cssText = `position:absolute;left:100%;top:${8 + lane * 28}px;white-space:nowrap;font-size:${state.settings.danmakuFontSize || 20}px;font-weight:700;color:${dm.color};text-shadow:0 1px 4px rgba(0,0,0,0.85);transition:transform ${durSec}s linear;will-change:transform;`;
      layer.appendChild(span);
      requestAnimationFrame(() => { span.style.transform = `translateX(-${layer.clientWidth + span.offsetWidth + 80}px)`; });
      setTimeout(() => span.remove(), durSec * 1000 + 200);
    }
  }

  function openDanmakuPickerModal() {
    const modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    // 轻量右侧悬浮面板，不隐藏底下的视频画面，也不铺全屏黑遮罩
    const ep = episodes[epIndex] || {};
    let q = item.title || '';

    const runSearch = async (kw) => {
      const listEl = modalRoot.querySelector('#dm-pick-list');
      if (!listEl) return;
      listEl.innerHTML = `<div style="padding:18px 0;text-align:center;color:var(--text-secondary);font-size:12.5px;">正在搜索弹幕作品...</div>`;
      try {
        const hits = await searchDandanEpisodes(kw, ep.title || '');
        if (!hits || hits.length === 0) {
          listEl.innerHTML = `<div style="padding:18px 0;text-align:center;color:var(--text-secondary);font-size:12.5px;">未搜到相关弹幕，可尝试精简关键词或在设置中配置自定义弹幕库</div>`;
          return;
        }
        listEl.innerHTML = `<div class="grouped-card">${hits.slice(0, 20).map((h, i) => `
          <div class="grouped-row" data-dm-hit="${i}" style="padding:9px 12px;">
            <div class="row-main">
              <div class="row-title" style="font-size:13px;">${escapeHtml(h.animeTitle || kw)}</div>
              <div class="row-sub" style="font-size:11.5px;">${escapeHtml(h.episodeTitle || `Episode ${h.episodeId}`)}</div>
            </div>
          </div>
        `).join('')}</div>`;
        listEl.querySelectorAll('[data-dm-hit]').forEach(row => row.addEventListener('click', async () => {
          const picked = hits[Number(row.dataset.dmHit)];
          if (!picked) return;
          saveDanmakuMatch(`${showKey}:${epIndex}`, picked);
          modalRoot.innerHTML = '';
          danmakuList = await fetchDandanComments(picked.episodeId).catch(() => []);
          danmakuCursor = 0;
          lastDanmakuEmitSec = -1;
          if (engine === 'mpv') callHost('mpv.danmakuClear', {}).catch(() => {});
          danmakuOn = true;
          showToast(`已匹配弹幕（${danmakuList.length} 条）`);
        }));
      } catch (e) {
        listEl.innerHTML = `<div style="padding:18px 0;text-align:center;color:var(--accent-danger);font-size:12.5px;">搜索失败：${escapeHtml(e.message)}</div>`;
      }
    };

    modalRoot.innerHTML = `
      <div id="dm-pick-panel" style="position:fixed;top:64px;right:18px;bottom:84px;width:340px;max-width:calc(100vw - 36px);z-index:1500;display:flex;flex-direction:column;border-radius:16px;background:rgba(18,21,30,0.92);border:1px solid rgba(255,255,255,0.14);box-shadow:0 16px 48px rgba(0,0,0,0.55);backdrop-filter:blur(18px);overflow:hidden;">
        <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(255,255,255,0.08);">
          <div style="font-size:14px;font-weight:700;color:#fff;">搜索弹幕分集</div>
          <button type="button" id="dm-pick-cls" style="background:rgba(255,255,255,0.1);border:none;color:#e2e8f0;border-radius:8px;padding:4px 10px;font-size:12px;cursor:pointer;">关闭</button>
        </div>
        <div style="padding:12px;display:flex;flex-direction:column;gap:10px;flex:1;min-height:0;overflow:hidden;">
          <form id="dm-pick-form" style="display:flex;gap:8px;flex:0 0 auto;">
            <input id="dm-pick-inp" class="search-pill-box" style="flex:1;height:36px;color:var(--text-primary);font-size:12.5px;" value="${escapeHtml(q)}" placeholder="输入作品名" />
            <button type="submit" class="btn-primary-pill" style="flex:0 0 auto;height:36px;padding:0 14px;font-size:12.5px;">搜索</button>
          </form>
          <div id="dm-pick-list" style="flex:1;overflow-y:auto;padding-right:2px;"></div>
        </div>
      </div>
    `;
    const closeDm = () => { modalRoot.innerHTML = ''; };
    modalRoot.querySelector('#dm-pick-cls')?.addEventListener('click', closeDm);
    modalRoot.querySelector('#dm-pick-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = modalRoot.querySelector('#dm-pick-inp')?.value.trim();
      if (v) runSearch(v);
    });
    if (q) runSearch(q);
  }

  function openMoreDropdown() {
    const dd = root.querySelector('#pl-more-dropdown');
    if (!dd) return;
    const ep = episodes[epIndex] || {};
    const curSkip = getShowSkip();
    const hlsAudio = (hls?.audioTracks || []).map((t, i) => ({ id: String(i), label: t.name || t.lang || `音轨 ${i + 1}`, selected: i === hls.audioTrack }));
    const hlsSub = (hls?.subtitleTracks || []).map((t, i) => ({ id: String(i), label: t.name || t.lang || `字幕 ${i + 1}`, selected: i === hls.subtitleTrack }));

    dd.innerHTML = `
      <div class="pl-more-sec">
        <div class="pl-more-sec-title">片头片尾跳过（输入秒数或 分:秒）</div>
        <div class="pl-more-row">
          <span>片头：</span>
          <div style="display:flex;gap:4px;align-items:center;">
            <input id="dd-intro-inp" type="text" value="${curSkip.intro}" style="width:52px;height:24px;border-radius:8px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.07);color:#fff;font-size:11.5px;text-align:center;" />
            <button class="chip-btn is-active" id="dd-intro-ok" style="height:24px;padding:0 8px;font-size:11px;">确定</button>
            <button class="chip-btn" id="dd-intro-now" style="height:24px;padding:0 8px;font-size:11px;">设为当前</button>
          </div>
        </div>
        <div class="pl-more-row">
          <span>片尾：</span>
          <div style="display:flex;gap:4px;align-items:center;">
            <input id="dd-outro-inp" type="text" value="${curSkip.outro}" style="width:52px;height:24px;border-radius:8px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.07);color:#fff;font-size:11.5px;text-align:center;" />
            <button class="chip-btn is-active" id="dd-outro-ok" style="height:24px;padding:0 8px;font-size:11px;">确定</button>
            <button class="chip-btn" id="dd-outro-now" style="height:24px;padding:0 8px;font-size:11px;">设为剩余</button>
          </div>
        </div>
        <button class="chip-btn" id="dd-reset-skip" style="height:24px;padding:0 10px;font-size:11px;align-self:flex-start;">重置本剧为全局默认</button>
      </div>
      <div class="pl-more-sec">
        <div class="pl-more-sec-title">显示与交互</div>
        <div class="pl-more-row">
          <span>隐藏时底部迷你进度条</span>
          <button class="chip-btn ${miniBarEnabled ? 'is-active' : ''}" id="dd-minibar" style="height:24px;padding:0 9px;font-size:11px;">${miniBarEnabled ? '已开启' : '已关闭'}</button>
        </div>
        <div class="pl-more-row">
          <span>极客参数浮层</span>
          <button class="chip-btn ${geekOn ? 'is-active' : ''}" id="dd-geek" style="height:24px;padding:0 9px;font-size:11px;">${geekOn ? '已开启' : '已关闭'}</button>
        </div>
      </div>
      <div class="pl-more-sec">
        <div class="pl-more-sec-title">弹幕（${danmakuList.length} 条 · 偏移 ${Number(state.settings.danmakuOffsetSec || 0)}s）</div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          ${[-5, -1, 1, 5].map(v => `<button class="chip-btn" data-dd-dmoff="${v}" style="height:24px;padding:0 8px;font-size:11px;">${v > 0 ? '+' + v : v}s</button>`).join('')}
          <button class="chip-btn is-active" id="dd-dm-pick" style="height:24px;padding:0 10px;font-size:11px;">搜索匹配</button>
        </div>
      </div>
      ${hlsAudio.length > 1 ? `
        <div class="pl-more-sec">
          <div class="pl-more-sec-title">音轨选择</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${hlsAudio.map(a => `<button class="chip-btn ${a.selected ? 'is-active' : ''}" data-dd-audio="${escapeHtml(a.id)}" style="height:25px;font-size:11.5px;">${escapeHtml(a.label)}</button>`).join('')}
          </div>
        </div>
      ` : ''}
      ${hlsSub.length > 0 ? `
        <div class="pl-more-sec">
          <div class="pl-more-sec-title">字幕轨道</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="chip-btn ${hlsSub.every(s => !s.selected) ? 'is-active' : ''}" data-dd-sub="-1" style="height:25px;font-size:11.5px;">关闭</button>
            ${hlsSub.map(s => `<button class="chip-btn ${s.selected ? 'is-active' : ''}" data-dd-sub="${escapeHtml(s.id)}" style="height:25px;font-size:11.5px;">${escapeHtml(s.label)}</button>`).join('')}
          </div>
        </div>
      ` : ''}
      <div class="pl-more-sec">
        <div class="pl-more-sec-title">工具</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="chip-btn" id="dd-shot" style="height:26px;font-size:11.5px;">截图保存</button>
          <button class="chip-btn" id="dd-ext" style="height:26px;font-size:11.5px;">外部播放器打开</button>
        </div>
      </div>
    `;

    const setSkipAndRefresh = async (patch, msg) => {
      const map = { ...(state.settings.perShowSkip || {}), [showKey]: { ...getShowSkip(), ...patch } };
      await saveSettings({ perShowSkip: map }, true);
      showToast(msg);
      openMoreDropdown();
    };
    const parseTimeStr = (raw) => {
      const s = String(raw || '').trim();
      if (!s) return -1;
      if (s.includes(':')) {
        const [m, sec] = s.split(':').map(Number);
        if (Number.isFinite(m) && Number.isFinite(sec)) return Math.max(0, Math.floor(m * 60 + sec));
      }
      const n = Number(s.replace(/s$/i, ''));
      return Number.isFinite(n) && n >= 0 ? Math.floor(n) : -1;
    };
    dd.querySelector('#dd-intro-ok')?.addEventListener('click', () => {
      const v = parseTimeStr(dd.querySelector('#dd-intro-inp')?.value);
      if (v >= 0) setSkipAndRefresh({ intro: v }, `跳过片头：${v}s`);
    });
    dd.querySelector('#dd-outro-ok')?.addEventListener('click', () => {
      const v = parseTimeStr(dd.querySelector('#dd-outro-inp')?.value);
      if (v >= 0) setSkipAndRefresh({ outro: v }, `跳过片尾：${v}s`);
    });
    dd.querySelector('#dd-intro-now')?.addEventListener('click', () => { const v = Math.floor(getCurTime()); setSkipAndRefresh({ intro: v }, `已设片头 ${v}s`); });
    dd.querySelector('#dd-outro-now')?.addEventListener('click', () => { const v = Math.max(0, Math.floor(getDurTime() - getCurTime())); setSkipAndRefresh({ outro: v }, `已设片尾 ${v}s`); });
    dd.querySelector('#dd-reset-skip')?.addEventListener('click', async () => {
      const map = { ...(state.settings.perShowSkip || {}) };
      delete map[showKey];
      await saveSettings({ perShowSkip: map }, true);
      showToast('已重置本剧为全局默认');
      openMoreDropdown();
    });
    dd.querySelector('#dd-minibar')?.addEventListener('click', async () => {
      miniBarEnabled = !miniBarEnabled;
      await saveSettings({ miniProgressBar: miniBarEnabled }, true);
      root.querySelector('#pl-mini-bar')?.classList.toggle('is-enabled', miniBarEnabled && !item.isLive && engine === 'web');
      openMoreDropdown();
    });
    dd.querySelector('#dd-geek')?.addEventListener('click', () => { geekOn = !geekOn; updateGeekOverlay(); openMoreDropdown(); });
    dd.querySelectorAll('[data-dd-dmoff]').forEach(b => b.addEventListener('click', async () => {
      const nextOff = Number(state.settings.danmakuOffsetSec || 0) + Number(b.dataset.ddDmoff);
      await saveSettings({ danmakuOffsetSec: nextOff }, true);
      showToast(`弹幕偏移：${nextOff}s`);
      openMoreDropdown();
    }));
    dd.querySelector('#dd-dm-pick')?.addEventListener('click', () => { moreDropdownOpen = false; dd.classList.remove('is-open'); openDanmakuPickerModal(); });
    dd.querySelectorAll('[data-dd-audio]').forEach(b => b.addEventListener('click', () => {
      if (hls) hls.audioTrack = Number(b.dataset.ddAudio);
      openMoreDropdown();
    }));
    dd.querySelectorAll('[data-dd-sub]').forEach(b => b.addEventListener('click', () => {
      if (hls) hls.subtitleTrack = Number(b.dataset.ddSub);
      openMoreDropdown();
    }));
    dd.querySelector('#dd-ext')?.addEventListener('click', () => {
      const u = resolvedStreams[streamIndex]?.url || ep.url;
      if (u) callHost('system.openExternalPlayer', { url: u });
      moreDropdownOpen = false; dd.classList.remove('is-open');
    });
    dd.querySelector('#dd-shot')?.addEventListener('click', () => {
      const video = root.querySelector('#video-el');
      if (!video || !video.videoWidth) return showToast('画面暂不可截图');
      try {
        const c = document.createElement('canvas');
        c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext('2d').drawImage(video, 0, 0);
        const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = `${item.title}.png`; a.click();
        showToast('已保存截图');
      } catch { showToast('当前画面无法截取'); }
      moreDropdownOpen = false; dd.classList.remove('is-open');
    });

    moreDropdownOpen = true;
    dd.classList.add('is-open');
    root.querySelector('#pl-more-opts')?.classList.add('is-active');
    clearTimeout(hudTimer);
  }

  async function openMorePlayerOptions() {
    const modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    setMpvModalGuard(true);
    const ep = episodes[epIndex] || {};
    const curSkip = getShowSkip();
    let mpvTracks = { audio: [], sub: [] };
    if (engine !== 'web') {
      try { mpvTracks = (await callHost('mpv.getTracks')) || { audio: [], sub: [] }; } catch { }
    }
    const hlsAudio = (hls?.audioTracks || []).map((t, i) => ({ id: String(i), label: t.name || t.lang || `音轨 ${i + 1}`, selected: i === hls.audioTrack }));
    const hlsSub = (hls?.subtitleTracks || []).map((t, i) => ({ id: String(i), label: t.name || t.lang || `字幕 ${i + 1}`, selected: i === hls.subtitleTrack }));
    const audioList = engine !== 'web' ? mpvTracks.audio : hlsAudio;
    const subList = engine !== 'web' ? mpvTracks.sub : hlsSub;

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="pm-bd">
        <div class="sheet-card">
          <div class="sheet-handle"></div>
          <div class="sheet-head">
            <div class="sheet-head-spacer"></div>
            <div class="sheet-title">更多播放选项</div>
            <button class="sheet-done-btn" id="pm-cls">完成</button>
          </div>
          <div class="sheet-body" style="display:flex;flex-direction:column;gap:12px;">
            ${hlsLevels.length > 1 ? `
              <div>
                <div class="group-label" style="margin-top:0;">流内清晰度 (ABR)</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button class="chip-btn ${activeHlsLevel === -1 ? 'is-active' : ''}" data-abr-lv="-1" style="height:30px;font-size:12px;">自动</button>
                  ${hlsLevels.map(lv => `<button class="chip-btn ${activeHlsLevel === lv.index ? 'is-active' : ''}" data-abr-lv="${lv.index}" style="height:30px;font-size:12px;">${escapeHtml(lv.label)}</button>`).join('')}
                </div>
              </div>
            ` : ''}
            ${audioList.length > 1 ? `
              <div>
                <div class="group-label" style="margin-top:0;">音轨选择</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  ${audioList.map(a => `<button class="chip-btn ${a.selected ? 'is-active' : ''}" data-trk-audio="${escapeHtml(a.id)}" style="height:30px;font-size:12px;">${escapeHtml(a.label)}</button>`).join('')}
                </div>
              </div>
            ` : ''}
            ${subList.length > 0 ? `
              <div>
                <div class="group-label" style="margin-top:0;">字幕轨道</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button class="chip-btn ${subList.every(s => !s.selected) ? 'is-active' : ''}" data-trk-sub="${engine !== 'web' ? 'no' : '-1'}" style="height:30px;font-size:12px;">关闭字幕</button>
                  ${subList.map(s => `<button class="chip-btn ${s.selected ? 'is-active' : ''}" data-trk-sub="${escapeHtml(s.id)}" style="height:30px;font-size:12px;">${escapeHtml(s.label)}</button>`).join('')}
                </div>
              </div>
            ` : ''}
            <div class="grouped-card">
              <div class="grouped-row" id="pm-dm-pick"><div class="row-main"><div class="row-title">搜索 / 更换弹幕分集</div><div class="row-sub">当前已加载 ${danmakuList.length} 条弹幕</div></div><div class="row-trail">选择 ›</div></div>
              <div class="grouped-row" id="pm-dm-offset"><div class="row-main"><div class="row-title">弹幕时间偏移（${Number(state.settings.danmakuOffsetSec || 0)}s）</div></div><div style="display:flex;gap:4px;"><button class="chip-btn" data-dm-off="-5" style="height:26px;padding:0 8px;font-size:11px;">-5s</button><button class="chip-btn" data-dm-off="-1" style="height:26px;padding:0 8px;font-size:11px;">-1s</button><button class="chip-btn" data-dm-off="1" style="height:26px;padding:0 8px;font-size:11px;">+1s</button><button class="chip-btn" data-dm-off="5" style="height:26px;padding:0 8px;font-size:11px;">+5s</button></div></div>
              <div class="grouped-row" id="pm-geek"><div class="row-main"><div class="row-title">播放参数浮层（极客信息）</div></div><div class="row-trail">${geekOn ? '已开启' : '未开启'}</div></div>
              <div class="grouped-row" id="pm-minibar"><div class="row-main"><div class="row-title">隐藏控制栏时显示底部迷你进度条</div></div><div class="row-trail">${miniBarEnabled ? '已开启' : '已关闭'}</div></div>
              <div class="grouped-row" id="pm-shot"><div class="row-main"><div class="row-title">截图保存当前画面</div></div></div>
              <div class="grouped-row" id="pm-ext"><div class="row-main"><div class="row-title">用外部播放器打开</div></div></div>
              <div class="grouped-row" id="pm-intro"><div class="row-main"><div class="row-title">以当前进度为片头（${curSkip.intro}s）</div></div></div>
              <div class="grouped-row" id="pm-outro"><div class="row-main"><div class="row-title">以剩余时长为片尾（${curSkip.outro}s）</div></div></div>
              <div class="grouped-row" id="pm-reset-skip"><div class="row-main"><div class="row-title">重置本剧为全局默认</div></div></div>
            </div>
          </div>
        </div>
      </div>
    `;
    const close = () => { modalRoot.innerHTML = ''; setMpvModalGuard(false); };
    modalRoot.querySelector('#pm-cls')?.addEventListener('click', close);
    modalRoot.querySelector('#pm-bd')?.addEventListener('click', (e) => { if (e.target.id === 'pm-bd') close(); });
    modalRoot.querySelector('#pm-dm-pick')?.addEventListener('click', () => openDanmakuPickerModal());
    modalRoot.querySelectorAll('[data-dm-off]').forEach(btn => btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const nextOff = Number(state.settings.danmakuOffsetSec || 0) + Number(btn.dataset.dmOff);
      await saveSettings({ danmakuOffsetSec: nextOff });
      showToast(`弹幕偏移：${nextOff}s`);
      openMorePlayerOptions();
    }));
    modalRoot.querySelectorAll('[data-abr-lv]').forEach(b => b.addEventListener('click', () => {
      activeHlsLevel = Number(b.dataset.abrLv);
      if (hls) hls.currentLevel = activeHlsLevel;
      showToast(activeHlsLevel === -1 ? '已切回自动清晰度' : `已切换至 ${b.textContent}`);
      close();
    }));
    modalRoot.querySelectorAll('[data-trk-audio]').forEach(b => b.addEventListener('click', async () => {
      const id = b.dataset.trkAudio;
      if (engine !== 'web') await callHost('mpv.setTrack', { type: 'audio', id });
      else if (hls) hls.audioTrack = Number(id);
      showToast(`已切换音轨：${b.textContent}`);
      close();
    }));
    modalRoot.querySelectorAll('[data-trk-sub]').forEach(b => b.addEventListener('click', async () => {
      const id = b.dataset.trkSub;
      if (engine !== 'web') await callHost('mpv.setTrack', { type: 'sub', id });
      else if (hls) hls.subtitleTrack = Number(id);
      showToast(`字幕：${b.textContent}`);
      close();
    }));
    modalRoot.querySelector('#pm-geek')?.addEventListener('click', () => { geekOn = !geekOn; close(); updateGeekOverlay(); syncMpvOverlay(); });
    modalRoot.querySelector('#pm-minibar')?.addEventListener('click', async () => {
      miniBarEnabled = !miniBarEnabled;
      await saveSettings({ miniProgressBar: miniBarEnabled });
      root.querySelector('#pl-mini-bar')?.classList.toggle('is-enabled', miniBarEnabled && !item.isLive && engine === 'web');
      syncMpvOverlay();
      showToast(miniBarEnabled ? '已开启底部迷你进度条' : '已关闭底部迷你进度条');
      openMorePlayerOptions();
    });
    modalRoot.querySelector('#pm-ext')?.addEventListener('click', () => {
      const u = resolvedStreams[streamIndex]?.url || ep.url;
      if (u) callHost('system.openExternalPlayer', { url: u });
      close();
    });
    modalRoot.querySelector('#pm-shot')?.addEventListener('click', () => {
      const video = root.querySelector('#video-el');
      if (!video || !video.videoWidth) return showToast('画面暂不可截图');
      try {
        const c = document.createElement('canvas');
        c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext('2d').drawImage(video, 0, 0);
        const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = `${item.title}.png`; a.click();
        showToast('已保存截图');
      } catch { showToast('当前画面无法截取'); }
      close();
    });
    modalRoot.querySelector('#pm-intro')?.addEventListener('click', async () => {
      const sec = Math.floor(getCurTime());
      const map = { ...(state.settings.perShowSkip || {}), [showKey]: { ...curSkip, intro: sec } };
      await saveSettings({ perShowSkip: map });
      showToast(`已设片头时长为 ${sec} 秒（本剧）`);
      close();
    });
    modalRoot.querySelector('#pm-outro')?.addEventListener('click', async () => {
      const rem = Math.max(0, Math.floor(getDurTime() - getCurTime()));
      const map = { ...(state.settings.perShowSkip || {}), [showKey]: { ...curSkip, outro: rem } };
      await saveSettings({ perShowSkip: map });
      showToast(`已设片尾时长为 ${rem} 秒（本剧）`);
      close();
    });
    modalRoot.querySelector('#pm-reset-skip')?.addEventListener('click', async () => {
      const map = { ...(state.settings.perShowSkip || {}) };
      delete map[showKey];
      await saveSettings({ perShowSkip: map });
      showToast('已重置本剧为全局默认');
      close();
    });
  }

  function openSwitchDropdown() {
    const dd = root.querySelector('#pl-switch-dropdown');
    if (!dd) return;
    switchDropdownOpen = true;
    dd.classList.add('is-open');
    root.querySelector('#pl-switch-src')?.classList.add('is-active');
    clearTimeout(hudTimer);

    const renderList = (status, list) => {
      if (!switchDropdownOpen) return;
      dd.innerHTML = `
        <div class="pl-more-sec-title" style="padding:2px 4px 4px;">${escapeHtml(status)}</div>
        ${list.length === 0 ? `<div style="padding:18px 0;text-align:center;color:var(--text-secondary);font-size:12.5px;">暂无其他可用源</div>` : `
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${list.map((m, i) => {
              const msColor = m.latencyMs < 600 ? '#67cf90' : (m.latencyMs < 1500 ? '#e5b15d' : 'var(--text-muted)');
              const tagsHtml = (m.tags || []).map(t => `<span class="pill-tag" style="padding:1px 5px;font-size:10px;">${escapeHtml(t)}</span>`).join('');
              return `
                <button class="pl-popover-item" data-sw-idx="${i}" style="background:rgba(255,255,255,0.04);padding:8px 10px;border-radius:10px;justify-content:space-between;align-items:center;">
                  <div style="min-width:0;text-align:left;">
                    <div style="font-weight:600;display:flex;align-items:center;gap:5px;flex-wrap:wrap;"><span>${escapeHtml(m.title)}</span>${tagsHtml}</div>
                    <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">${escapeHtml(m.sub)}</div>
                  </div>
                  ${m.latencyMs ? `<span style="font-size:11px;color:${msColor};font-weight:600;font-variant-numeric:tabular-nums;flex:0 0 auto;">${m.latencyMs}ms</span>` : ''}
                </button>
              `;
            }).join('')}
          </div>
        `}
      `;
      dd.querySelectorAll('[data-sw-idx]').forEach(btn => btn.addEventListener('click', () => {
        const picked = list[Number(btn.dataset.swIdx)];
        switchDropdownOpen = false;
        dd.classList.remove('is-open');
        root.querySelector('#pl-switch-src')?.classList.remove('is-active');
        if (picked) mountCrossSourceMatch(picked);
      }));
    };

    renderList('正在搜索其他启用内容源...', []);
    startCrossSourceSearch(renderList);
  }

  async function mountCrossSourceMatch(m, idx = -1) {
    if (switchingSourceIdx >= 0 || disposed) return;
    const targetSrcId = m.item?.sourceId || m.sourceId || '';
    if (targetSrcId && targetSrcId === item.sourceId && (!m.item?.id || m.item.id === item.id)) {
      showToast('当前正在播放该源');
      return;
    }

    const mySwSeq = ++switchSeq;
    const isSwitchStale = () => disposed || mySwSeq !== switchSeq || state.route?.name !== 'player';
    switchingSourceIdx = idx;
    if (drawerOpen && drawerTab === 'sources') updateDrawer(true);

    try {
      let newLines = [];
      let nextItemPatch = {};
      let jsSrc = null;

      if (m.kind === 'js') {
        jsSrc = findSourceById(m.item?.sourceId);
        if (!jsSrc) throw new Error('内容源不存在');
        const detail = await Promise.race([
          loadJsSourceDetail(jsSrc, m.item),
          new Promise((_, rej) => setTimeout(() => rej(new Error('加载片源详情超时')), 10000))
        ]);
        if (isSwitchStale()) return;
        newLines = detail?.lines || [];
        nextItemPatch = { ...m.item, ...detail, sourceId: jsSrc.id, title: canonicalTitle || m.item?.title || item.title };
      } else {
        const froms = String(m.raw.vod_play_from || '').split('$$$');
        const groups = String(m.raw.vod_play_url || '').split('$$$');
        newLines = groups.map((g, i) => ({
          name: froms[i] || `线路 ${i + 1}`,
          episodes: g.split('#').filter(Boolean).map(seg => { const [t, u] = seg.split('$'); return { title: u ? t : '正片', url: u || t }; })
        })).filter(l => l.episodes.length > 0);
        nextItemPatch = { sourceId: m.sourceId, title: canonicalTitle || item.title };
      }

      if (!newLines.length || !newLines[0]?.episodes?.length) {
        throw new Error('暂无可用线路');
      }

      let targetLineIdx = pickBestLineIndex(newLines, true);
      if (newLines[targetLineIdx] && (!newLines[targetLineIdx].episodes || newLines[targetLineIdx].episodes.length === 0) && newLines[targetLineIdx].id && jsSrc) {
        try {
          const lineDetail = await Promise.race([
            loadJsSourceDetail(jsSrc, { ...nextItemPatch, lineId: newLines[targetLineIdx].id }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('加载线路剧集超时')), 8000))
          ]);
          if (isSwitchStale()) return;
          const loadedLine = lineDetail?.lines?.find(l => l.id === newLines[targetLineIdx].id) || lineDetail?.lines?.[0];
          if (loadedLine?.episodes?.length > 0) {
            newLines[targetLineIdx] = { ...newLines[targetLineIdx], episodes: loadedLine.episodes };
          }
        } catch { }
      }
      if (!newLines[targetLineIdx]?.episodes?.length) {
        targetLineIdx = pickBestLineIndex(newLines, false);
      }
      const targetEpIdx = Math.min(epIndex, Math.max(0, (newLines[targetLineIdx]?.episodes?.length || 1) - 1));
      const targetEp = newLines[targetLineIdx]?.episodes?.[targetEpIdx];
      if (!targetEp) throw new Error('暂无可用剧集');

      let nextResolved = [];
      let nextStreamIdx = 0;
      let nextRawUrl = targetEp.url || '';
      let nextHeaders = targetEp.headers || {};
      let nextManifest = '';
      let nextBaseUrl = '';
      let nextMime = '';
      let nextProcessor = null;

      if (!nextRawUrl && targetEp.link && jsSrc) {
        nextResolved = await Promise.race([
          resolveJsSourcePlay(jsSrc, targetEp, {}),
          new Promise((_, rej) => setTimeout(() => rej(new Error('解析播放地址超时')), 10000))
        ]);
        if (isSwitchStale()) return;
        if (nextResolved.length > 1) nextStreamIdx = pickHighestQualityIndex(nextResolved);
      }

      if (nextResolved.length > 0) {
        const pick = nextResolved[nextStreamIdx] || nextResolved[0];
        nextRawUrl = pick.url || '';
        nextHeaders = pick.headers || {};
        nextManifest = pick.manifest || '';
        nextBaseUrl = pick.baseUrl || '';
        nextMime = pick.mimeType || pick.mime || '';
        nextProcessor = pick.processor || null;
        if (pick.processor?.playlist && jsSrc) {
          const plRes = await invokeMediaPlaylist(jsSrc, { context: pick.processor.context || {} });
          if (isSwitchStale()) return;
          if (plRes?.manifest) {
            nextManifest = plRes.manifest;
            nextBaseUrl = plRes.baseUrl || nextRawUrl;
          }
        }
      }

      const adFilter = state.settings.adFilterScope === 'all' || (state.settings.adFilterScope === 'vod' && String(nextItemPatch.sourceId || '').startsWith('vod_'));
      let nextPlayUrl = '';
      let nextIsHls = false;
      if (nextManifest) {
        nextPlayUrl = await registerMemoryHls(nextManifest, nextBaseUrl, nextHeaders);
        if (isSwitchStale()) return;
        nextIsHls = true;
      } else if (nextRawUrl) {
        const baseProxy = buildMediaProxyUrl(nextRawUrl, nextHeaders);
        nextPlayUrl = adFilter ? `${baseProxy}&adFilter=1` : baseProxy;
        nextIsHls = /\.m3u8(\?|$|#)/i.test(nextRawUrl) || /mpegurl|hls/i.test(nextMime);
      }

      if (!nextPlayUrl) throw new Error('未获取到有效播放地址');

      const exactSec = getEffectivePlaySec();
      if (isSwitchStale()) return;

      Object.assign(item, nextItemPatch, {
        playSourceId: nextItemPatch.sourceId || item.sourceId,
        playSourceName: m.sub || '',
        preferredPlaySourceId: nextItemPatch.sourceId || item.sourceId,
        preferredPlaySourceName: m.sub || '',
        lines: newLines
      });
      lines = newLines;
      lineIndex = targetLineIdx;
      episodes = lines[lineIndex].episodes;
      epIndex = targetEpIdx;

      const nextSrcId = nextItemPatch.sourceId || item.sourceId;
      const syncPatch = {
        sourceId: nextSrcId,
        sourceName: m.sub || '',
        lines: newLines,
        activeLine: targetLineIdx
      };
      syncDetailMountedSource(origDetailKey, syncPatch);
      if (curItemKey !== origDetailKey) syncDetailMountedSource(curItemKey, syncPatch);
      for (const r of state.routeStack || []) {
        if (r?.name === 'detail' && r.params?.item) {
          r.params.item.preferredPlaySourceId = nextSrcId;
          r.params.item.preferredPlaySourceName = m.sub || '';
          r.params.item.lines = newLines;
        }
      }
      updateFavoritePreferredSource({ sourceId: origSourceId, id: origId }, {
        preferredPlaySourceId: nextSrcId,
        preferredPlaySourceName: m.sub || '',
        lines: newLines
      }).catch(() => {});
      if (curItemKey !== origDetailKey) {
        updateFavoritePreferredSource({ sourceId: item.sourceId, id: item.id }, {
          preferredPlaySourceId: nextSrcId,
          preferredPlaySourceName: m.sub || '',
          lines: newLines
        }).catch(() => {});
      }
      saveProgress(true, true);
      resolvedStreams = nextResolved;
      streamIndex = nextStreamIdx;
      catchupRange = null;
      switchingSourceIdx = -1;
      noVideoTicks = 0;
      mpvState.width = 0;
      mpvState.height = 0;
      mpvTracksCache = { audio: [], sub: [] };
      prefetchedPlayMap.clear();
      lineStatusMap = new Map();
      lastGoodSnapshot = null;
      clearTimeout(rollbackWatchdogTimer);
      rollbackWatchdogTimer = null;

      const titleEl = root.querySelector('#pl-title-text');
      if (titleEl) titleEl.textContent = `${item.title} · ${episodes[epIndex]?.title || '正片'}`;
      const lineTag = root.querySelector('.player-hud-top .pill-tag');
      if (lineTag) lineTag.textContent = lines[lineIndex]?.name || '';
      syncStreamButton();
      if (drawerOpen) updateDrawer(true);

      if (engine !== 'web') {
        const useProxyUrl = Boolean(nextManifest);
        const ok = await callHost('mpv.play', {
          url: useProxyUrl ? nextPlayUrl : (nextRawUrl || nextPlayUrl),
          headers: useProxyUrl ? {} : nextHeaders,
          hwdec: engine === 'mpv_hw' || engine === 'auto',
          startSec: exactSec > 3 ? exactSec : 0,
          isLive: false,
          voMode: state.settings.mpvVoMode || 'auto',
          preferDedicatedGpu: state.settings.preferDedicatedGpu !== false
        });
        if (isSwitchStale()) {
          if (ok) callHost('mpv.stop').catch(() => {});
          return;
        }
        if (!ok) throw new Error('播放器内核切流失败');
        setStatusOverlay('hidden');
        applyMpvAspect(aspectMode);
        applyMpvEnhanceFromSettings();
        syncMpvOverlay();
        setTimeout(() => {
          if (!isSwitchStale()) {
            callHost('mpv.getTracks').then(tr => { if (tr) { mpvTracksCache = tr; syncMpvOverlay(); } }).catch(() => {});
          }
        }, 1500);
      } else {
        pendingSeekSec = exactSec > 3 ? exactSec : 0;
        const video = root.querySelector('#video-el');
        if (video) {
          if (hls) { hls.destroy(); hls = null; }
          if (nextIsHls && window.Hls && window.Hls.isSupported()) {
            const hlsCfg = {};
            if (nextProcessor && (nextProcessor.request || nextProcessor.response) && jsSrc) {
              hlsCfg.loader = createSourceHlsLoader(jsSrc, nextProcessor, nextHeaders);
            }
            hls = new window.Hls(hlsCfg);
            hls.loadSource(nextPlayUrl);
            hls.attachMedia(video);
            hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
              if (pendingSeekSec > 0) {
                try { video.currentTime = pendingSeekSec; } catch { }
                pendingSeekSec = 0;
              }
              setStatusOverlay('hidden');
              video.play().catch(() => {});
            });
          } else {
            video.src = nextPlayUrl;
            video.play().catch(() => {});
          }
        }
      }

      const tip = `已无感切换至「${m.sub}」${exactSec > 3 ? ` · 续播 ${fmtTime(exactSec)}` : ''}`;
      showOsd(tip);
      showToast(tip);
    } catch (e) {
      switchingSourceIdx = -1;
      if (drawerOpen && drawerTab === 'sources') updateDrawer(true);
      showToast(`「${m.sub}」暂不可用（${e.message || '网络异常'}），已保持当前播放`);
    }
  }

  async function startCrossSourceSearch(onUpdate, keywordOverride = '') {
    const queryTitle = (keywordOverride || canonicalTitle || item.title || '').trim();
    crossSourceMatches = [];
    const jsList = state.sources.js
      .filter(s => s.enabled !== false && s.category !== 'live')
      .sort((a, b) => (a.lastCheck?.ms ?? 99999) - (b.lastCheck?.ms ?? 99999));
    const vodList = state.sources.vod.filter(s => s.enabled !== false);
    const total = jsList.length + vodList.length;
    let done = 0;

    const extractTags = (txt) => {
      const m = String(txt || '').match(/(4K|2160P|1080P|720P|蓝光|藍光|超清|高清|HD|HDR|杜比|国语版?|粤语|中字|双语)/gi) || [];
      return [...new Set(m.map(x => x.toUpperCase()))].slice(0, 2);
    };

    const emit = () => {
      const isMatchCurrent = (m) => {
        const mSrcId = m.item?.sourceId || m.sourceId || '';
        const mItemId = m.item?.id ?? m.raw?.vod_id ?? m.id ?? '';
        return mSrcId === item.sourceId && String(mItemId) === String(item.id);
      };
      crossSourceMatches.sort((a, b) => {
        const ac = isMatchCurrent(a) ? 1 : 0;
        const bc = isMatchCurrent(b) ? 1 : 0;
        if (ac !== bc) return bc - ac;
        const al = a.latencyMs || 99999;
        const bl = b.latencyMs || 99999;
        if (al !== bl) return al - bl;
        return (b.score || 0) - (a.score || 0);
      });
      const status = done < total
        ? `正在并行搜索 ${done}/${total} 个源 · 已找到 ${crossSourceMatches.length} 条`
        : `跨源换源 · 共 ${crossSourceMatches.length} 条结果`;
      onUpdate(status, crossSourceMatches);
    };

    const tasks = [
      ...jsList.map(jsSrc => async () => {
        const t0 = performance.now();
        try {
          const list = await Promise.race([
            searchJsSource(jsSrc, queryTitle, 1),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))
          ]);
          const latencyMs = Math.round(performance.now() - t0);
          for (const it of (list || []).slice(0, 3)) {
            const s = scoreMatchCandidate(queryTitle, item.year, it.title);
            if (s > 0 || it.title.toLowerCase().includes(queryTitle.toLowerCase())) {
              const sName = jsSrc.customName || jsSrc.name;
              crossSourceMatches.push({
                kind: 'js',
                score: s,
                latencyMs,
                tags: extractTags(`${it.title} ${it.subtitle || ''}`),
                title: it.title,
                sourceName: sName,
                remark: it.subtitle || '',
                sub: `${sName}${it.subtitle ? ' · ' + it.subtitle : ''}`,
                item: it
              });
            }
          }
        } catch { } finally { done++; emit(); }
      }),
      ...vodList.map(vod => async () => {
        const t0 = performance.now();
        try {
          const url = `${vod.url}${vod.url.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(queryTitle)}`;
          const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 5, proxyUrl: state.settings.httpProxy || undefined });
          const latencyMs = Math.round(performance.now() - t0);
          const data = parseVodResponse(res.body);
          for (const v of (data.list || []).slice(0, 3)) {
            const s = scoreMatchCandidate(queryTitle, item.year, v.vod_name);
            if (s > 0 || (v.vod_name || '').toLowerCase().includes(queryTitle.toLowerCase())) {
              const sName = vod.customName || vod.name;
              crossSourceMatches.push({
                kind: 'vod',
                score: s,
                latencyMs,
                tags: extractTags(`${v.vod_name} ${v.vod_remarks || ''}`),
                title: v.vod_name,
                sourceName: sName,
                remark: v.vod_remarks || '',
                sub: `${sName}${v.vod_remarks ? ' · ' + v.vod_remarks : ''}`,
                raw: v,
                sourceId: vod.id
              });
            }
          }
        } catch { } finally { done++; emit(); }
      })
    ];

    let idx = 0;
    await Promise.all(Array.from({ length: Math.min(10, Math.max(1, tasks.length)) }, async () => {
      while (idx < tasks.length) await tasks[idx++]();
    }));
    emit();
  }

  function openCrossSourceModal() {
    const keepSec = Math.floor(getCurTime());
    const modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    setMpvModalGuard(true);
    modalRoot.innerHTML = `<div class="modal-backdrop" id="cs-bd"><div class="sheet-card"><div class="sheet-handle"></div><div class="sheet-head"><div class="sheet-head-spacer"></div><div class="sheet-title">跨源换源（保留 ${fmtTime(keepSec)}）</div><button class="sheet-done-btn" id="cs-cls">完成</button></div><div class="sheet-body" id="cs-body"><div style="padding:24px 0;text-align:center;color:var(--text-secondary);">正在搜索其他启用内容源...</div></div></div></div>`;
    const closeCs = () => { modalRoot.innerHTML = ''; setMpvModalGuard(false); };
    modalRoot.querySelector('#cs-cls')?.addEventListener('click', closeCs);
    modalRoot.querySelector('#cs-bd')?.addEventListener('click', (e) => { if (e.target.id === 'cs-bd') closeCs(); });

    (async () => {
      const matches = [];
      for (const jsSrc of state.sources.js.filter(s => s.enabled !== false && s.category !== 'live' && s.id !== item.sourceId)) {
        try {
          const list = await searchJsSource(jsSrc, item.title, 1);
          for (const it of list.slice(0, 3)) {
            const s = scoreMatchCandidate(item.title, item.year, it.title);
            if (s > 0 || it.title.toLowerCase().includes(item.title.toLowerCase())) {
              matches.push({ kind: 'js', score: s, title: it.title, sub: jsSrc.customName || jsSrc.name, item: it });
            }
          }
        } catch { }
      }
      for (const vod of state.sources.vod.filter(s => s.enabled !== false && s.id !== item.sourceId)) {
        try {
          const url = `${vod.url}${vod.url.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(item.title)}`;
          const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 8, proxyUrl: state.settings.httpProxy || undefined });
          const data = parseVodResponse(res.body);
          for (const v of (data.list || []).slice(0, 3)) {
            const s = scoreMatchCandidate(item.title, item.year, v.vod_name);
            if (s > 0 || (v.vod_name || '').toLowerCase().includes(item.title.toLowerCase())) {
              matches.push({ kind: 'vod', score: s, title: v.vod_name, sub: vod.customName || vod.name, raw: v, sourceId: vod.id });
            }
          }
        } catch { }
      }
      matches.sort((a, b) => b.score - a.score);
      const body = modalRoot.querySelector('#cs-body');
      if (!body) return;
      if (matches.length === 0) {
        body.innerHTML = `<div style="padding:24px 0;text-align:center;color:var(--text-secondary);">暂未在其他启用源中搜到「${escapeHtml(item.title)}」</div>`;
        return;
      }
      body.innerHTML = `<div class="grouped-card">${matches.map((m, i) => `<div class="grouped-row" data-cs-idx="${i}"><div class="row-icon-box">⇄</div><div class="row-main"><div class="row-title">${escapeHtml(m.title)}</div><div class="row-sub">${escapeHtml(m.sub)}</div></div></div>`).join('')}</div>`;
      body.querySelectorAll('[data-cs-idx]').forEach(row => row.addEventListener('click', () => {
        const m = matches[Number(row.dataset.csIdx)];
        modalRoot.innerHTML = '';
        cleanup();
        if (m.kind === 'js') {
          state.route = { name: 'detail', params: { item: m.item } };
        } else {
          const froms = String(m.raw.vod_play_from || '').split('$$$');
          const groups = String(m.raw.vod_play_url || '').split('$$$');
          const newLines = groups.map((g, i) => ({
            name: froms[i] || `线路 ${i + 1}`,
            episodes: g.split('#').filter(Boolean).map(seg => { const [t, u] = seg.split('$'); return { title: u ? t : '正片', url: u || t }; })
          }));
          const targetEpIdx = Math.min(epIndex, (newLines[0]?.episodes?.length || 1) - 1);
          state.route = { name: 'player', params: { item: { ...item, sourceId: m.sourceId }, lines: newLines, lineIndex: 0, episodes: newLines[0]?.episodes || [], episodeIndex: targetEpIdx, resumePositionSec: keepSec } };
        }
        notify();
      }));
    })();
  }

  function getActiveStreamLabel() {
    if (resolvedStreams.length > 1) return resolvedStreams[streamIndex]?.name || '清晰度';
    if (hlsLevels.length > 1) {
      if (activeHlsLevel === -1) return '清晰度 · 自动';
      return hlsLevels.find(lv => lv.index === activeHlsLevel)?.label || '清晰度';
    }
    return '清晰度';
  }

  function syncStreamButton() {
    const wrap = root.querySelector('#pl-stream-wrap');
    const btn = root.querySelector('#pl-stream');
    if (!wrap || !btn) return;
    if (resolvedStreams.length > 1 || hlsLevels.length > 1) {
      btn.textContent = getActiveStreamLabel();
      wrap.style.display = 'inline-flex';
    } else {
      wrap.style.display = 'none';
    }
  }

  function applyMpvAspect(mode) {
    if (engine === 'web') {
      const v = root.querySelector('#video-el');
      if (v) {
        v.style.objectFit = (mode === 'crop' || mode === 'pan') ? 'cover' : (mode === 'stretch' ? 'fill' : 'contain');
        const scale = Math.pow(2, Number(videoZoom || 0));
        v.style.transform = Math.abs(scale - 1) > 0.02 ? `scale(${scale.toFixed(2)})` : '';
      }
      return;
    }
    callHost('mpv.setVideoLayout', {
      fillMode: mode || 'fit',
      aspectOverride: aspectOverride || 'auto',
      zoom: Number(videoZoom || 0)
    }).catch(() => {});
  }

  function checkAutoNextCountdown(curSec, durSec, eofReached = false) {
    if (item.isLive) return;

    if (isMovieContent(durSec)) {
      if (movieEndedDismissed || movieEndedPromptActive) return;
      if (eofReached || (durSec > 30 && durSec - curSec <= 0.45)) {
        movieEndedPromptActive = true;
        const card = root.querySelector('#pl-next-card');
        const txt = root.querySelector('#pl-next-text');
        const btnOk = root.querySelector('#pl-next-confirm');
        const btnNo = root.querySelector('#pl-next-cancel');
        if (txt) txt.textContent = '播放已结束';
        if (btnOk) btnOk.textContent = '重新播放';
        if (btnNo) btnNo.textContent = '返回详情';
        if (card) card.classList.add('is-visible');
        syncMpvOverlay();
      }
      return;
    }

    if (epIndex >= episodes.length - 1 || !state.settings.autoNext || nextPromptDismissed) return;

    const outro = Number(getShowSkip().outro || 0);
    const mode = state.settings.autoNextMode || 'smart';
    const useSeamless = (mode === 'seamless') || (mode === 'smart' && durSec > 0 && durSec <= 600 && outro <= 0);

    if (useSeamless) {
      if (eofReached || (durSec > 10 && durSec - curSec <= 0.35)) {
        confirmAutoNext({ seamless: true });
      }
      return;
    }

    const triggerRemain = outro > 0 ? outro : 6;
    const minDur = outro > 0 ? outro + 10 : 20;
    if (durSec > minDur && (eofReached || durSec - curSec <= triggerRemain)) {
      if (!nextPromptTimer) {
        nextPromptCountdown = 5;
        nextPromptPrefix = outro > 0 ? '跳过片尾 · ' : '';
        const card = root.querySelector('#pl-next-card');
        const txt = root.querySelector('#pl-next-text');
        const btnOk = root.querySelector('#pl-next-confirm');
        const btnNo = root.querySelector('#pl-next-cancel');
        if (btnOk) btnOk.textContent = outro > 0 ? '立即下一集' : '立即播放';
        if (btnNo) btnNo.textContent = '取消';
        if (card) card.classList.add('is-visible');
        if (txt) txt.textContent = `${nextPromptPrefix}${nextPromptCountdown} 秒后播放下一集`;
        nextPromptTimer = setInterval(() => {
          nextPromptCountdown--;
          if (nextPromptCountdown <= 0) {
            confirmAutoNext({ seamless: true });
          } else {
            if (txt) txt.textContent = `${nextPromptPrefix}${nextPromptCountdown} 秒后播放下一集`;
            syncMpvOverlay();
          }
        }, 1000);
        syncMpvOverlay();
      }
    }
  }

  function confirmAutoNext({ seamless = false } = {}) {
    if (movieEndedPromptActive) {
      movieEndedPromptActive = false;
      movieEndedDismissed = false;
      root.querySelector('#pl-next-card')?.classList.remove('is-visible');
      seekTo(0, true);
      if (engine !== 'web') callHost('mpv.pause', { paused: false }).catch(() => {});
      else root.querySelector('#video-el')?.play().catch(() => {});
      syncMpvOverlay();
      return;
    }
    clearInterval(nextPromptTimer);
    nextPromptTimer = null;
    nextPromptCountdown = 0;
    nextPromptPrefix = '';
    nextPromptDismissed = false;
    root.querySelector('#pl-next-card')?.classList.remove('is-visible');
    if (epIndex < episodes.length - 1) {
      saveProgress(true);
      catchupRange = null;
      resolvedStreams = [];
      streamIndex = 0;
      pendingSeekSec = 0;
      epIndex++;
      if (seamless && engine !== 'web') {
        const ep = episodes[epIndex];
        const titleEl = root.querySelector('#pl-title-text');
        if (titleEl) titleEl.textContent = `${item.title} · ${ep?.title || '正片'}`;
        if (drawerOpen) updateDrawer(true);
        loadCurrentStream(true, { seamless: true });
      } else {
        draw();
      }
    }
  }

  function cancelAutoNext() {
    if (movieEndedPromptActive) {
      movieEndedPromptActive = false;
      movieEndedDismissed = true;
      root.querySelector('#pl-next-card')?.classList.remove('is-visible');
      disposeActivePlayer();
      popRoute();
      return;
    }
    clearInterval(nextPromptTimer);
    nextPromptTimer = null;
    nextPromptCountdown = 0;
    nextPromptPrefix = '';
    nextPromptDismissed = true;
    root.querySelector('#pl-next-card')?.classList.remove('is-visible');
    syncMpvOverlay();
  }

  function syncMpvOverlay() {
    if (engine === 'web') return;
    const ep = episodes[epIndex] || {};
    const curSkip = getShowSkip();
    const aspectLabel = { fit: '适应', crop: '裁切', stretch: '拉伸', pan: '全景' }[aspectMode] || '适应';
    const engineLabel = { web: 'WebView2', mpv: 'MPV 软解', mpv_hw: 'MPV 硬解' }[engine] || 'MPV 硬解';
    const presetNameMap = {
      raw: '原画直出',
      anime_balanced: '动漫均衡',
      anime_ultra: '动漫极致',
      cinema_clear: '影视清晰',
      rtx_vsr: 'RTX 超分'
    };
    const enhanceFlags = [
      presetNameMap[state.settings.enhancePreset || 'raw'] || '原画直出',
      (!item.isLive && state.settings.enhanceInterpolation) ? 'MPV补帧' : '',
      state.settings.enhanceDeband ? '去色带' : '',
      state.settings.enhanceRtxHdr ? 'RTX HDR' : '',
      state.lsStatus?.active ? 'LSFG接管中' : ''
    ].filter(Boolean).join(' · ');
    const geekText = geekOn
      ? `引擎: ${engineLabel} (${mpvState.voCurrent || 'gpu'}) · 硬解: ${mpvState.hwdecCurrent || (engine === 'mpv_hw' ? 'd3d11' : 'no')} · 速度: ${playbackRate}x\n分辨率: ${mpvState.width || '-'}×${mpvState.height || '-'} · FPS: ${mpvState.fps || '-'} · 缓存: ${Math.floor(mpvState.bufferedEnd || 0)}s · 丢帧: ${mpvState.dropped || 0}\n画质: ${enhanceFlags}`
      : '';
    const extremeLag = Boolean(item.isLive && !catchupRange && mpvState.duration > 60 && (mpvState.duration - mpvState.timePos) > 45);
    const liveBehind = Boolean(item.isLive && (catchupRange || userLiveShifted || extremeLag));
    const ct = state.settings.cinemaTheme || 'appletv';
    const effColor = resolveEffectiveThemeColor(state.settings.themeColor, ct);
    const colorEntry = THEME_COLORS[effColor]?.dark || THEME_COLORS.cinema.dark;
    callHost('mpv.updateOverlay', {
      title: `${item.title} · ${ep.title || '正片'}${catchupRange ? ' (回看)' : ''}`,
      cinemaTheme: ct,
      isPure: (state.settings.uiStyle || 'glass') === 'pure',
      accentHex: colorEntry.accent,
      accentTextHex: colorEntry.text,
      lineName: lines[lineIndex]?.name || '',
      isLive: Boolean(item.isLive && !catchupRange),
      isLiveChannel: Boolean(item.isLive),
      liveBehind,
      showSwitchSource: !item.isLive,
      isFullscreen,
      drawerOpen,
      drawerTab,
      drawerLabel: item.isLive ? '节目单' : '选集 / 换源',
      enhancePreset: state.settings.enhancePreset || 'raw',
      enhanceDeband: Boolean(state.settings.enhanceDeband),
      enhanceRtxHdr: Boolean(state.settings.enhanceRtxHdr),
      enhanceInterpolation: Boolean(state.settings.enhanceInterpolation),
      hasNvidiaRtx: Boolean(state.gpuInfo?.hasNvidiaRtx),
      lsFound: Boolean(state.lsStatus?.found),
      lsActive: Boolean(state.lsStatus?.active),
      paused: Boolean(mpvState.paused),
      timePos: mpvState.timePos || 0,
      duration: mpvState.duration || 0,
      bufferedEnd: mpvState.bufferedEnd || 0,
      volume: currentVolume,
      audioEnhanceMode: state.settings.audioEnhanceMode || 'off',
      audioBoost: Number(state.settings.audioBoost || 100),
      audioDelaySec: Number(audioDelaySec || 0),
      speedLabel: `${playbackRate}x`,
      aspectMode,
      aspectOverride,
      videoZoom,
      aspectLabel: Math.abs(videoZoom) > 0.02
        ? `${Math.round(Math.pow(2, videoZoom) * 100)}%`
        : (aspectOverride !== 'auto' ? aspectOverride : (aspectMode === 'crop' || aspectMode === 'pan' ? '铺满' : (aspectMode === 'stretch' ? '拉伸' : '画面'))),
      danmakuOn,
      danmakuFontSize: Number(state.settings.danmakuFontSize || 20),
      danmakuOpacity: Number(state.settings.danmakuOpacity || 85),
      danmakuArea: Number(state.settings.danmakuArea || 50),
      danmakuSpeed: Number(state.settings.danmakuSpeed || 1.0),
      skipIntroPrompt: skipIntroPromptText,
      engineId: engine,
      engineLabel,
      topMost,
      miniBarEnabled,
      skipIntroSec: curSkip.intro || 0,
      skipOutroSec: curSkip.outro || 0,
      danmakuOffsetSec: Number(state.settings.danmakuOffsetSec || 0),
      danmakuCount: danmakuList.length,
      audioTracks: mpvTracksCache.audio || [],
      subTracks: mpvTracksCache.sub || [],
      geekText,
      nextPrompt: movieEndedPromptActive
        ? '播放已结束'
        : (nextPromptTimer ? `${nextPromptPrefix}${nextPromptCountdown} 秒后播放下一集` : ''),
      nextConfirmLabel: movieEndedPromptActive
        ? '重新播放'
        : (nextPromptPrefix ? '立即下一集' : '立即播放'),
      nextCancelLabel: movieEndedPromptActive ? '返回详情' : '取消',
      streams: resolvedStreams.map((s, idx) => ({ index: idx, name: s.name || `线路 ${idx + 1}`, selected: idx === streamIndex }))
    }).catch(() => {});
  }

  function cleanup(keepKeys = false) {
    clearTimeout(hudTimer);
    clearTimeout(osdTimer);
    clearTimeout(seekSaveTimer);
    clearTimeout(seekDeltaTimer);
    pendingSeekDelta = 0;
    seekDeltaTarget = null;
    seekLockUntil = 0;
    clearInterval(clockTimer);
    if (!keepKeys) { clearInterval(saveTimer); saveTimer = null; }
    clearInterval(mpvPollTimer);
    clearInterval(liveManifestTimer);
    liveManifestTimer = null;
    clearInterval(nextPromptTimer);
    nextPromptTimer = null;
    if (!keepKeys) {
      disposed = true;
      playSeq++;
      switchSeq++;
      clearTimeout(rollbackWatchdogTimer);
      rollbackWatchdogTimer = null;
      if (stageResizeObs) { stageResizeObs.disconnect(); stageResizeObs = null; }
      if (activePlayerParams === params) {
        activePlayerCleanup = null;
        activePlayerParams = null;
      }
      document.getElementById('app')?.classList.remove('player-hud-hidden');
      document.getElementById('app')?.classList.remove('has-player-drawer');
      document.getElementById('app')?.classList.remove('is-mpv-active');
      if (offWinStateChanged) offWinStateChanged();
      if (state.lsStatus?.active) {
        state.lsStatus.active = false;
        callHost('ls.stop').catch(() => {});
        if (lsPrevInterp) {
          lsPrevInterp = null;
          saveSettings({ enhanceInterpolation: true }, true);
        }
      }
      if (engine !== 'web') callHost('mpv.stop').catch(() => {});
      callHost('window.fullscreen', { enable: false }).catch(() => {});
      if (root._cleanupKeys) { root._cleanupKeys(); root._cleanupKeys = null; }
    }
    if (hls) { hls.destroy(); hls = null; }
  }

  async function probeUrlReachable(url, headers = {}) {
    if (!url) return { ok: false, ms: 99999 };
    if (url.includes('/memory-hls')) return { ok: true, ms: 1 };
    const t0 = performance.now();
    try {
      const res = await callHost('http.request', {
        url,
        method: 'GET',
        headers: { ...headers, Range: 'bytes=0-1' },
        timeoutSec: 5,
        proxyUrl: state.settings.httpProxy || undefined
      });
      const ok = Boolean(res?.ok || res?.status === 200 || res?.status === 206 || res?.status === 416);
      return { ok, ms: Math.round(performance.now() - t0) };
    } catch {
      return { ok: false, ms: 99999 };
    }
  }

  async function speedTestAllLines() {
    if (!lines || lines.length <= 1) return;
    showOsd('正在测速所有线路...');
    let bestIdx = -1;
    let bestMs = Infinity;
    await Promise.all(lines.map(async (l, idx) => {
      const ep = l?.episodes?.[epIndex] || l?.episodes?.[0];
      const testUrl = ep?.url || ep?.link || '';
      if (/^https?:\/\//i.test(testUrl)) {
        const ms = await testLineLatency(testUrl);
        if (ms >= 0) {
          lineStatusMap.set(idx, { ok: true, ms });
          if (ms < bestMs) { bestMs = ms; bestIdx = idx; }
        } else {
          lineStatusMap.set(idx, { ok: false });
        }
      } else {
        lineStatusMap.set(idx, { status: 'ok' });
      }
      if (drawerOpen && drawerTab === 'episodes') updateDrawer(true);
    }));
    if (bestIdx >= 0) {
      const bestName = lines[bestIdx]?.name || `线路 ${bestIdx + 1}`;
      if (bestIdx !== lineIndex) {
        await switchLineWithRollback(bestIdx);
        showOsd(`已切至最快线路：${bestName} (${bestMs}ms)`);
      } else {
        showOsd(`当前线路已是最快 (${bestMs}ms)`);
      }
    } else {
      showOsd('测速完成，未检测到可用直连线路');
    }
  }

  async function switchLineWithRollback(nextLine) {
    if (nextLine === lineIndex || switchingLineIdx >= 0 || nextLine < 0 || nextLine >= lines.length) return;

    const keepSec = getEffectivePlaySec();
    const prevSnapshot = {
      lineIndex,
      epIndex,
      episodes,
      resolvedStreams: [...resolvedStreams],
      streamIndex
    };

    switchingLineIdx = nextLine;
    lineStatusMap.set(nextLine, { status: 'testing' });
    updateDrawer(true);

    let targetEpisodes = lines[nextLine]?.episodes || [];
    if (targetEpisodes.length === 0 && lines[nextLine]?.id && item.sourceId) {
      try {
        const srcObj = getActiveSource();
        if (srcObj) {
          const d = await Promise.race([
            loadJsSourceDetail(srcObj, { ...item, lineId: lines[nextLine].id }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('加载线路超时')), 10000))
          ]);
          const loaded = d?.lines?.find(l => l.id === lines[nextLine].id) || d?.lines?.[0];
          if (loaded?.episodes?.length) {
            lines[nextLine] = { ...lines[nextLine], episodes: loaded.episodes };
            targetEpisodes = loaded.episodes;
          }
        }
      } catch { }
    }

    if (targetEpisodes.length === 0) {
      lineStatusMap.set(nextLine, { status: 'bad' });
      switchingLineIdx = -1;
      updateDrawer(true);
      showToast(`线路「${lines[nextLine]?.name || ''}」暂无可用剧集`);
      return;
    }

    const targetEpIdx = Math.min(epIndex, Math.max(0, targetEpisodes.length - 1));
    const targetEp = targetEpisodes[targetEpIdx];

    let preStreams = [];
    let preStreamIdx = 0;

    try {
      const srcObj = getActiveSource();
      if (!targetEp.url && targetEp.link && srcObj) {
        preStreams = await Promise.race([
          resolveJsSourcePlay(srcObj, targetEp, {}),
          new Promise((_, rej) => setTimeout(() => rej(new Error('解析超时')), 12000))
        ]);
        if (!preStreams || preStreams.length === 0) throw new Error('未获取到播放地址');
        preStreamIdx = pickHighestQualityIndex(preStreams);
      }
    } catch (e) {
      lineStatusMap.set(nextLine, { status: 'bad' });
      switchingLineIdx = -1;
      updateDrawer(true);
      showToast(`线路「${lines[nextLine]?.name || ''}」不可用（${e.message || '超时'}），已保持当前播放`);
      return;
    }

    lineStatusMap.set(nextLine, { status: 'ok' });
    switchingLineIdx = -1;
    lastGoodSnapshot = prevSnapshot;
    lineIndex = nextLine;
    episodes = targetEpisodes;
    epIndex = targetEpIdx;
    resolvedStreams = preStreams;
    streamIndex = preStreamIdx;
    mpvState.width = 0;
    mpvState.height = 0;
    mpvTracksCache = { audio: [], sub: [] };
    prefetchedPlayMap.clear();
    catchupRange = null;
    pendingSeekSec = !item.isLive && keepSec > 3 ? keepSec : 0;
    if (item.isLive) { epgGroups = []; epgExpanded.clear(); }

    const titleEl = root.querySelector('#pl-title-text');
    if (titleEl) titleEl.textContent = `${item.title} · ${episodes[epIndex]?.title || '正片'}`;
    const lineTag = root.querySelector('.player-hud-top .pill-tag');
    if (lineTag) lineTag.textContent = lines[lineIndex]?.name || '';
    syncDetailMountedSource(origDetailKey, { activeLine: lineIndex, lines });
    if (curItemKey !== origDetailKey) syncDetailMountedSource(curItemKey, { activeLine: lineIndex, lines });
    for (const r of state.routeStack || []) {
      if (r?.name === 'detail' && r.params?.item) r.params.item.lines = lines;
    }
    if (!item.isLive) saveProgress(true, true);
    updateDrawer(true);
    await loadCurrentStream(false);
    syncMpvOverlay();

    clearTimeout(rollbackWatchdogTimer);
    if (!item.isLive) {
      rollbackWatchdogTimer = setTimeout(async () => {
        rollbackWatchdogTimer = null;
        if (state.route?.name !== 'player') return;
        const dur = getDurTime();
        const cur = getCurTime();
        if (dur <= 0 && cur <= 0.5 && lastGoodSnapshot) {
          const snap = lastGoodSnapshot;
          lastGoodSnapshot = null;
          lineStatusMap.set(lineIndex, { status: 'bad' });
          lineIndex = snap.lineIndex;
          episodes = snap.episodes;
          epIndex = snap.epIndex;
          resolvedStreams = snap.resolvedStreams;
          streamIndex = snap.streamIndex;
          mpvState.width = 0;
          mpvState.height = 0;
          pendingSeekSec = lastValidPlaySec > 3 ? lastValidPlaySec : 0;
          const tEl = root.querySelector('#pl-title-text');
          if (tEl) tEl.textContent = `${item.title} · ${episodes[epIndex]?.title || '正片'}`;
          const lt = root.querySelector('.player-hud-top .pill-tag');
          if (lt) lt.textContent = lines[lineIndex]?.name || '';
          updateDrawer(true);
          await loadCurrentStream(false);
          syncMpvOverlay();
          showToast(`线路加载超时，已自动回滚至「${lines[lineIndex]?.name || '原线路'}」`);
        }
      }, 10000);
    }
  }

  activePlayerCleanup = () => cleanup(false);
  draw();
}

function pickBestLineIndex(lineList, allowEmpty = false) {
  if (!Array.isArray(lineList) || lineList.length <= 1) return 0;
  let bestIdx = 0;
  let bestScore = -9999;
  for (let i = 0; i < lineList.length; i++) {
    const l = lineList[i];
    if (!l || (!allowEmpty && !l.episodes?.length) || (allowEmpty && !l.episodes?.length && !l.id)) continue;
    const n = String(l.name || '').toUpperCase();
    let sc = 0;
    if (/花絮|预告|預告|抢先|搶先|片段|彩蛋|特辑|PV|MV/.test(n)) sc -= 200;
    if (/4K|2160|UHD|HDR|杜比|原盘|真4K/.test(n)) sc += 120;
    else if (/蓝光|藍光|原画|BD|高码/.test(n)) sc += 80;
    else if (/1080/.test(n)) sc += 60;
    else if (/超清|高清|HD/.test(n)) sc += 40;
    if (sc > bestScore) { bestScore = sc; bestIdx = i; }
  }
  return bestIdx;
}

function pickHighestQualityIndex(streams) {
  if (!Array.isArray(streams) || streams.length <= 1) return 0;
  const scoreStream = (s) => {
    const txt = `${s?.name || ''} ${s?.label || ''} ${s?.url || ''}`.toUpperCase();
    if (/4K|2160|UHD|HDR|杜比|原盘/.test(txt)) return 500;
    if (/原画|蓝光|藍光|BD|高码/.test(txt)) return 400;
    if (/1080/.test(txt)) return 300;
    if (/超清/.test(txt)) return 220;
    if (/720|高清|HD/.test(txt)) return 150;
    return 50;
  };
  let bestIdx = 0;
  let bestScore = scoreStream(streams[0]);
  for (let i = 1; i < streams.length; i++) {
    const sc = scoreStream(streams[i]);
    if (sc > bestScore) { bestScore = sc; bestIdx = i; }
  }
  return bestIdx;
}

function renderDrawer(lines, lineIndex, episodes, epIndex, item, drawerTab, epgGroups, epgExpanded, crossSourceMatches = [], crossSourceStatus = '', crossSourceSearching = false, switchingSourceIdx = -1, lineStatusMap = new Map(), switchingLineIdx = -1, readonlyTitle = '', isFloating = false) {
  const nowSec = Math.floor(Date.now() / 1000);
  const reminders = new Set(getReminders().map(r => r.id));
  const displayTitle = readonlyTitle || item.title || '';

  return `
    <aside class="player-drawer ${isFloating ? 'is-floating' : ''}">
      <div class="pl-drawer-head">
        <div class="pl-seg-tabs">
          <button class="pl-seg-tab ${drawerTab === 'episodes' ? 'is-active' : ''}" data-drawer-tab="episodes">${item.isLive ? '频道 / 线路' : '选集'}</button>
          ${item.isLive
            ? `<button class="pl-seg-tab ${drawerTab === 'epg' ? 'is-active' : ''}" data-drawer-tab="epg">节目单</button>`
            : `<button class="pl-seg-tab ${drawerTab === 'sources' ? 'is-active' : ''}" data-drawer-tab="sources">换源</button>`}
        </div>
        <button class="pl-drawer-close-btn" id="pl-drawer-close" title="收起侧栏" aria-label="收起侧栏">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>

      ${drawerTab === 'sources' && !item.isLive ? `
        <div class="pl-src-bar">
          <span class="pl-src-bar-title" title="${escapeHtml(displayTitle)}">匹配 <strong>${escapeHtml(displayTitle)}</strong> · ${crossSourceMatches.length} 条</span>
          <button class="chip-btn" id="pl-drawer-refresh-src" style="height:24px;padding:0 10px;font-size:11.5px;flex:0 0 auto;" ${crossSourceSearching ? 'disabled' : ''}>${crossSourceSearching ? '搜索中...' : '刷新'}</button>
        </div>
        <div class="pl-drawer-scroll">
        ${crossSourceMatches.length === 0 ? `<div style="color:var(--text-secondary);font-size:12.5px;padding:24px 0;text-align:center;">${crossSourceSearching ? '正在并行搜索其他内容源...' : '暂无可用换源结果'}</div>` : `
          <div class="pl-src-list">
            ${crossSourceMatches.map((m, idx) => {
              const srcId = m.item?.sourceId || m.sourceId || '';
              const isCurrent = Boolean(srcId && srcId === item.sourceId && (!m.item?.id || m.item.id === item.id));
              const isSwitching = switchingSourceIdx === idx;
              const rawSub = String(m.sub || m.title || '');
              const parts = rawSub.split(' · ');
              const srcName = parts[0] || rawSub;
              const subDetail = parts.slice(1).join(' · ') || (m.title && m.title !== displayTitle ? m.title : '匹配片源');
              const msCls = m.latencyMs > 0 ? (m.latencyMs < 600 ? 'is-fast' : (m.latencyMs < 1500 ? 'is-mid' : '')) : '';
              return `
                <button class="pl-src-card ${isCurrent ? 'is-current' : ''}" data-drawer-switch-idx="${idx}" ${isSwitching ? 'disabled' : ''} style="${isSwitching ? 'opacity:0.7;' : ''}">
                  <div class="pl-src-card-top">
                    <span class="pl-src-name">${escapeHtml(srcName)}</span>
                    <div class="pl-src-meta">
                      ${isSwitching ? `<span class="pl-src-badge">切换中...</span>` : (isCurrent ? `<span class="pl-src-badge">当前播放</span>` : '')}
                      ${m.latencyMs ? `<span class="pl-src-ms ${msCls}">${m.latencyMs}ms</span>` : ''}
                    </div>
                  </div>
                  <div class="pl-src-card-sub">
                    <span class="pl-src-sub-text">${escapeHtml(subDetail)}</span>
                    ${(m.tags && m.tags.length > 0) ? `<span class="pl-src-tag">${escapeHtml(m.tags[0])}</span>` : ''}
                  </div>
                </button>
              `;
            }).join('')}
          </div>
        `}
      ` : drawerTab === 'epg' ? `
        <div class="pl-drawer-scroll">
        ${epgGroups.length === 0 ? `<div style="color:var(--text-secondary);font-size:13px;padding:24px 0;text-align:center;">暂无节目单数据</div>` : epgGroups.map(g => `
          <div style="margin-bottom:8px;">
            <div data-epg-date="${g.dateKey}" style="padding:8px 10px;border-radius:8px;background:var(--bg-elevated);border:1px solid var(--border-subtle);color:var(--text-primary);font-size:13px;font-weight:600;cursor:pointer;display:flex;justify-content:space-between;">
              <span>${escapeHtml(g.label)}</span>
              <span>${epgExpanded.has(g.dateKey) ? '▾' : '▸'}</span>
            </div>
            ${epgExpanded.has(g.dateKey) ? `
              <div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;">
                ${g.items.map((p, idx) => {
                  const isNow = p.startTime <= nowSec && p.endTime >= nowSec;
                  const isPast = p.endTime < nowSec;
                  const isFuture = p.startTime > nowSec;
                  const t = new Date(p.startTime * 1000);
                  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
                  const remKey = `${item.title}_${p.id}`;
                  return `
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 8px;border-radius:8px;background:${isNow ? 'var(--accent-tint)' : 'transparent'};font-size:12.5px;">
                      <span style="color:var(--text-secondary);min-width:40px;">${hm}</span>
                      <span style="flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text-primary);">${escapeHtml(p.title)}</span>
                      ${isPast && p.catchup ? `<button class="chip-btn" data-catchup-idx="${g.dateKey}|${idx}" style="height:24px;padding:0 8px;font-size:11px;">回看</button>` : ''}
                      ${isFuture ? `<button class="chip-btn ${reminders.has(remKey) ? 'is-active' : ''}" data-remind-idx="${g.dateKey}|${idx}" style="height:24px;padding:0 8px;font-size:11px;">${reminders.has(remKey) ? '已预约' : '预约'}</button>` : ''}
                      ${isNow ? `<span style="color:var(--accent-primary);font-size:11px;font-weight:700;">直播中</span>` : ''}
                    </div>
                  `;
                }).join('')}
              </div>
            ` : ''}
          </div>
        `).join('')}
      ` : (() => {
        const epTotal = episodes.length;
        const isSuperLong = epTotal > 30;
        const chunk = epTotal > 300 ? 100 : 50;
        const rangeCount = isSuperLong ? Math.ceil(epTotal / chunk) : 1;
        const activeRange = (drawerEpRangeIdx >= 0 && drawerEpRangeIdx < rangeCount) ? drawerEpRangeIdx : Math.floor(Math.max(0, epIndex) / chunk);
        const dq = drawerEpQuery.trim().toLowerCase();
        let entries = episodes.map((e, idx) => ({ e, idx }));
        if (dq) {
          entries = entries.filter(x => String(x.e.title || '').toLowerCase().includes(dq) || String(x.idx + 1) === dq);
        } else if (isSuperLong) {
          entries = entries.slice(activeRange * chunk, (activeRange + 1) * chunk);
        }
        const isWide = entries.some(x => String(x.e.title || '').length > 10);
        return `
      <div class="pl-drawer-scroll">
      ${lines.length > 1 ? `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
          <span style="font-size:12px;color:var(--text-secondary);">线路 (${lines.length})</span>
          <button class="chip-btn" id="pl-live-speedtest" style="height:26px;padding:0 10px;font-size:11.5px;">测速选最快</button>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px;">
          ${lines.map((l, idx) => {
            const st = lineStatusMap.get(idx);
            const isTesting = switchingLineIdx === idx || st?.status === 'testing';
            const isBad = st?.status === 'bad';
            const suffix = isTesting
              ? ' · 检测中'
              : isBad
                ? ' · 异常'
                : (st?.status === 'ok' && st.ms > 1 ? ` · ${st.ms}ms` : '');
            return `<button class="chip-btn ${idx === lineIndex ? 'is-active' : ''}" data-pl-line="${idx}" style="height:30px;padding:0 10px;font-size:12px;${isBad && idx !== lineIndex ? 'opacity:0.55;' : ''}">${escapeHtml(l.name)}${suffix ? `<span style="font-size:10.5px;margin-left:3px;color:${isBad ? 'var(--accent-danger)' : (idx === lineIndex ? 'inherit' : 'var(--accent-primary)')};">${escapeHtml(suffix)}</span>` : ''}</button>`;
          }).join('')}
        </div>
      ` : ''}
        ${epTotal > 12 ? `
          <div class="ep-jump-box" style="width:100%;margin-bottom:10px;">
            ${svgIcon('search', 13)}
            <input id="pl-ep-search" type="text" value="${escapeHtml(drawerEpQuery)}" placeholder="跳集/搜集号..." aria-label="搜集号" />
            ${dq ? `<button type="button" id="pl-ep-search-clear" class="ep-jump-clear" aria-label="清空">${svgIcon('close', 12)}</button>` : ''}
          </div>
        ` : ''}
        ${(isSuperLong && !dq) ? (() => {
          const extractEpNum = (epObj) => {
            const m = String(epObj?.title || '').match(/(?:第\s*0*(\d+)|(?:EP?|E)\s*0*(\d+)|^0*(\d+)(?:\D|$))/i);
            return m ? Number(m[1] || m[2] || m[3] || 0) : 0;
          };
          return `
          <div class="ep-range-bar" style="margin-bottom:10px;">
            ${Array.from({ length: rangeCount }, (_, rIdx) => {
              const startIdx = rIdx * chunk;
              const endIdx = Math.min(epTotal, (rIdx + 1) * chunk) - 1;
              const s = startIdx + 1;
              const end = endIdx + 1;
              const firstN = extractEpNum(episodes[startIdx]);
              const lastN = extractEpNum(episodes[endIdx]);
              const lbl = (firstN > 0 && lastN > 0) ? `${firstN}-${lastN}` : `${s}-${end}`;
              return `<button type="button" class="ep-range-pill ${rIdx === activeRange ? 'is-active' : ''}" data-pl-ep-range="${rIdx}">${lbl}</button>`;
            }).join('')}
          </div>`;
        })() : ''}
        <div class="episode-grid ${isWide ? 'is-wide-ep-grid' : ''}">
          ${entries.length === 0
            ? `<div style="grid-column:1/-1;padding:18px 0;text-align:center;font-size:12px;color:var(--text-muted);">未找到匹配剧集</div>`
            : entries.map(({ e, idx }) => `<button class="episode-chip ${idx === epIndex ? 'is-active' : ''}" data-pl-ep="${idx}" title="${escapeHtml(e.title)}">${escapeHtml(e.title)}</button>`).join('')}
        </div>`;
      })()}
      </div>
    </aside>
  `;
}

function getAspectStyle(mode) {
  if (mode === 'crop' || mode === 'pan') return 'object-fit:cover;';
  if (mode === 'stretch') return 'object-fit:fill;';
  return 'object-fit:contain;';
}

function fmtTime(sec) {
  const s = Math.floor(sec || 0);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function fmtClock() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

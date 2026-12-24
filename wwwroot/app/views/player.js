import { state, notify, pushHistory, saveSettings, popRoute, normalizeMediaTitle } from '../core/state.js';
import { callHost, onHostEvent, showToast } from '../core/bridge.js';
import { findSourceById, resolveJsSourcePlay, loadJsSourceDetail, loadJsSourceProgrammes, buildMediaProxyUrl, registerMemoryHls, updateMemoryHls, invokeMediaPlaylist, invokeJsSource, createSourceHlsLoader, searchJsSource, parseVodResponse } from '../core/source-runtime.js';
import { groupProgrammesByDate, getReminders, toggleReminder, loadXmltvProgrammes, testLineLatency } from '../core/m3u.js';
import { searchDandanEpisodes, fetchDandanComments, getSavedDanmakuMatch, saveDanmakuMatch } from '../core/danmaku.js';
import { scoreMatchCandidate } from '../core/matcher.js';
import { logDiag, formatSourceError } from '../core/diagnostics.js';
import { escapeHtml } from '../components/poster-card.js';

const SVG_PREV = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="19 20 9 12 19 4 19 20"/><rect x="5" y="4" width="2.5" height="16" rx="1"/></svg>`;
const SVG_NEXT = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 4 15 12 5 20 5 4"/><rect x="16.5" y="4" width="2.5" height="16" rx="1"/></svg>`;
const SVG_PLAY = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
const SVG_PAUSE = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`;
const SVG_LOCK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
const SVG_UNLOCK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.6"/></svg>`;
const SVG_VOL = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>`;
const SVG_PIP = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="14" rx="2"/><rect x="12" y="10" width="7" height="5" rx="1" fill="currentColor" stroke="none"/></svg>`;
const SVG_FULL = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

let activePlayerCleanup = null;
let activePlayerParams = null;

export function disposeActivePlayer() {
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

  const item = params.item;
  let lines = params.lines || [{ name: '默认线路', episodes: params.episodes || [] }];
  let lineIndex = params.lineIndex || 0;
  let episodes = lines[lineIndex]?.episodes || params.episodes || [];
  let epIndex = params.episodeIndex || 0;
  let drawerOpen = episodes.length > 1 || !!item.isLive;
  let drawerTab = item.isLive ? 'epg' : 'episodes';
  let stageResizeObs = null;
  let playbackRate = Number(state.settings.defaultSpeed || 1.0);
  let aspectMode = state.settings.aspectMode || 'fit'; // fit | crop | stretch | pan
  let danmakuOn = !!state.settings.danmakuEnabled;
  let engine = state.settings.playerEngine || 'web'; // web | mpv | mpv_hw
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
  let syncMpvBoundsFn = null;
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
  let mpvTracksCache = { audio: [], sub: [] };
  let mpvState = { paused: false, timePos: 0, duration: 0, bufferedEnd: 0, width: 0, height: 0, dropped: 0 };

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

  const saveProgress = (force = false) => {
    const rawPos = item.isLive ? 0 : Math.floor(getCurTime());
    const rawDur = item.isLive ? 0 : Math.floor(getDurTime());
    if (!item.isLive && rawDur <= 0) {
      if (!force || lastValidPlaySec <= 3) return;
    }
    const curPos = item.isLive ? 0 : ((rawDur > 0 && rawPos > 2) ? rawPos : lastValidPlaySec);
    if (!item.isLive && !force && curPos <= 2) return;
    if (!item.isLive && curPos <= 0) return;
    pushHistory({
      ...item,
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
    if (mode === 'hidden') {
      ov.className = 'pl-status-overlay';
      ov.innerHTML = '';
      return;
    }
    if (mode === 'loading') {
      ov.className = 'pl-status-overlay is-visible';
      ov.innerHTML = `<div class="pl-spinner"></div><div style="font-size:13.5px;color:var(--text-primary);">${escapeHtml(text)}</div>`;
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
      ov.querySelector('#pl-err-retry')?.addEventListener('click', () => loadCurrentStream());
      ov.querySelector('#pl-err-next-stream')?.addEventListener('click', () => {
        streamIndex = (streamIndex + 1) % resolvedStreams.length;
        draw();
      });
      ov.querySelector('#pl-err-next-line')?.addEventListener('click', () => {
        lineIndex = (lineIndex + 1) % lines.length;
        episodes = lines[lineIndex]?.episodes || [];
        epIndex = Math.min(epIndex, Math.max(0, episodes.length - 1));
        draw();
      });
      ov.querySelector('#pl-err-switch-src')?.addEventListener('click', () => openSwitchDrawer());
      ov.querySelector('#pl-err-mpv')?.addEventListener('click', () => {
        engine = 'mpv_hw';
        saveSettings({ playerEngine: engine });
        draw();
      });
    }
  }

  const draw = () => {
    document.getElementById('app')?.classList.toggle('has-player-drawer', drawerOpen);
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
          <button class="pl-edge-handle" id="pl-edge-handle" style="${engine === 'web' ? '' : 'display:none;'}" title="${drawerOpen ? '收起侧栏' : '展开侧栏'}">${drawerOpen ? '›' : '‹'}</button>

          ${geekOn && engine === 'web' ? `
            <div id="pl-geek" style="position:absolute;top:64px;left:22px;padding:10px 14px;border-radius:10px;background:rgba(10,12,16,0.78);font-size:12px;color:#d6deeb;pointer-events:none;z-index:20;">
              <div>引擎: ${engineLabel} · 速度: ${playbackRate}x</div>
              <div>分辨率: <span id="gk-res">${mpvState.width || '-'}×${mpvState.height || '-'}</span> · 丢帧: <span id="gk-drop">${mpvState.dropped || 0}</span></div>
            </div>
          ` : ''}

          <div class="player-hud-top" style="${engine !== 'web' ? 'display:none;' : (locked ? 'opacity:0;pointer-events:none;' : '')}">
            <div style="display:flex;align-items:center;gap:12px;min-width:0;flex:1;">
              <button class="circle-icon-btn" id="pl-back" aria-label="返回" style="width:36px;height:36px;flex:0 0 auto;">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
              </button>
              <div style="min-width:0;display:flex;align-items:center;gap:8px;">
                <span id="pl-title-text" style="font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  ${escapeHtml(item.title)} · ${escapeHtml(ep.title || '正片')}${catchupRange ? ' (回看)' : ''}
                </span>
                ${lineName ? `<span class="pill-tag" style="flex:0 0 auto;">${escapeHtml(lineName)}</span>` : ''}
              </div>
            </div>
            <div class="player-ctrl-group" style="flex:0 0 auto;">
              <span class="pl-clock" id="pl-clock">${fmtClock()}</span>
              ${!item.isLive ? `<button class="pl-pill-btn" id="pl-switch-src">换源</button>` : ''}
              <button class="pl-pill-btn" id="pl-more-opts">更多</button>
            </div>
          </div>

          <button class="pl-lock-btn" id="pl-lock" style="${engine !== 'web' ? 'display:none;' : ''}" title="${locked ? '解锁播放器' : '锁定播放器'}">${locked ? SVG_LOCK : SVG_UNLOCK}</button>

          <div class="player-hud-bottom" style="${engine !== 'web' ? 'display:none;' : (locked ? 'opacity:0;pointer-events:none;' : '')}">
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
                <button class="pl-pill-btn ${drawerOpen ? 'is-active' : ''}" id="pl-drawer-toggle">${item.isLive ? '节目单' : '选集'}</button>
                <button class="circle-icon-btn" id="pl-topmost" style="width:32px;height:32px;${topMost ? 'background:var(--accent-primary);color:var(--accent-primary-text);' : ''}" title="置顶小窗">${SVG_PIP}</button>
                <button class="circle-icon-btn" id="pl-fullscreen" style="width:32px;height:32px;" title="全屏">${SVG_FULL}</button>
              </div>
            </div>
          </div>
          <div class="pl-mini-bar ${miniBarEnabled && !item.isLive && engine === 'web' ? 'is-enabled' : ''}" id="pl-mini-bar">
            <div class="pl-mini-buf" id="pl-mini-buf"></div>
            <div class="pl-mini-fill" id="pl-mini-fill"></div>
          </div>
        </div>

        ${drawerOpen ? renderDrawer(lines, lineIndex, episodes, epIndex, item, drawerTab, epgGroups, epgExpanded, crossSourceMatches, crossSourceStatus, crossSourceSearching, switchingSourceIdx, lineStatusMap, switchingLineIdx) : ''}
      </div>
    `;

    bindEvents();
    loadCurrentStream();
  };

  function bindEvents() {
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
      if (engine !== 'web') {
        callHost('mpv.setProp', { name: 'volume', value: String(Math.round(currentVolume * 100)) });
      } else if (video) {
        video.volume = currentVolume;
      }
      if (persist) saveSettings({ playerVolume: currentVolume }, true);
      showOsd(currentVolume <= 0.001 ? '已静音' : `音量 ${Math.round(currentVolume * 100)}%`);
      syncMpvOverlay();
    };

    const toggleMute = () => {
      if (currentVolume > 0.001) setVolume(0, false);
      else setVolume(preMuteVolume > 0.05 ? preMuteVolume : 0.8, false);
    };

    const stepSpeed = (dir) => {
      const rates = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0];
      let idx = rates.indexOf(playbackRate);
      if (idx < 0) idx = 2;
      idx = Math.max(0, Math.min(rates.length - 1, idx + dir));
      playbackRate = rates[idx];
      setRate(playbackRate);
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
      callHost('window.fullscreen');
    });
    stage?.addEventListener('wheel', (e) => {
      if (e.target.closest('.pl-popover-menu, #pl-more-dropdown, #pl-switch-dropdown, .pl-status-overlay.is-interactive')) return;
      if (Math.abs(e.deltaY) > 0) {
        e.preventDefault();
        setVolume(currentVolume + (e.deltaY < 0 ? 0.05 : -0.05));
      }
    }, { passive: false });

    const onResize = () => syncMpvBounds();
    window.addEventListener('resize', onResize);
    if (offMpvClick) offMpvClick();
    if (offMpvDblClick) offMpvDblClick();
    if (offMpvAction) offMpvAction();
    offMpvClick = onHostEvent('mpv.click', () => { toggleBtn?.click(); bumpHud(); });
    offMpvDblClick = onHostEvent('mpv.dblclick', () => { callHost('window.fullscreen'); });
    offMpvAction = onHostEvent('mpv.action', (act) => {
      if (!act?.action) return;
      switch (act.action) {
        case 'back': root.querySelector('#pl-back')?.click(); break;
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
        case 'prev': root.querySelector('#pl-prev')?.click(); break;
        case 'next': root.querySelector('#pl-next')?.click(); break;
        case 'nextConfirm': confirmAutoNext(); break;
        case 'nextCancel': cancelAutoNext(); break;
        case 'seek': seekTo(Number(act.value || 0)); break;
        case 'seekDelta': queueSeekDelta(Number(act.value || 0)); break;
        case 'setVolume': setVolume(Number(act.value ?? 1)); break;
        case 'volumeDelta': setVolume(currentVolume + Number(act.value || 0)); break;
        case 'mute': toggleMute(); break;
        case 'speed': root.querySelector('#pl-speed')?.click(); break;
        case 'speedStep': stepSpeed(Number(act.value || 1)); break;
        case 'selectSpeed': {
          const r = Number(act.value || 1);
          playbackRate = r;
          setRate(playbackRate);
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
        case 'topMost': root.querySelector('#pl-topmost')?.click(); break;
        case 'fullscreen': callHost('window.fullscreen'); break;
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
      else if (e.key === 'f' || e.key === 'F') { callHost('window.fullscreen'); }
      else if (e.code === 'Escape') {
        if (openPopoverTag) closeAllPopovers();
        else if (moreDropdownOpen) closeMoreDropdown();
        else if (switchDropdownOpen) closeSwitchDropdown();
        else root.querySelector('#pl-back')?.click();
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
            setRate(playbackRate);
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
      drawerOpen = !drawerOpen;
      updateDrawer(true);
    });
    root.querySelector('#pl-edge-handle')?.addEventListener('click', (e) => {
      e.stopPropagation();
      drawerOpen = !drawerOpen;
      updateDrawer(true);
      bumpHud();
    });
    root.querySelector('#pl-fullscreen')?.addEventListener('click', () => callHost('window.fullscreen'));
    root.querySelector('#pl-danmaku')?.addEventListener('click', () => {
      danmakuOn = !danmakuOn;
      showToast(danmakuOn ? '弹幕已开启' : '弹幕已关闭');
      root.querySelector('#pl-danmaku')?.classList.toggle('is-active', danmakuOn);
      if (!danmakuOn) {
        const layer = root.querySelector('#danmaku-layer');
        if (layer) layer.innerHTML = '';
      } else if (danmakuList.length === 0) {
        loadDanmaku(item.title, episodes[epIndex]?.title || '');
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

    root.querySelector('#pl-prev')?.addEventListener('click', () => { if (epIndex > 0) { saveProgress(true); cancelAutoNext(); catchupRange = null; epIndex--; draw(); } });
    root.querySelector('#pl-next')?.addEventListener('click', () => { if (epIndex < episodes.length - 1) { saveProgress(true); cancelAutoNext(); catchupRange = null; epIndex++; draw(); } });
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
      if (epIndex < episodes.length - 1 && state.settings.autoNext) {
        catchupRange = null;
        epIndex++;
        draw();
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
      initDrawer.scrollTop = lastDrawerScrollTop;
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
      const srcObj = findSourceById(item.sourceId);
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
      lastDrawerScrollTop = drawerEl.scrollTop;
      saveProgress(true);
      epIndex = nextEp;
      resolvedStreams = [];
      streamIndex = 0;
      catchupRange = null;
      pendingSeekSec = 0;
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
      lastDrawerScrollTop = oldDrawer.scrollTop;
      oldDrawer.remove();
    }
    if (drawerOpen) {
      shell.insertAdjacentHTML('beforeend', renderDrawer(lines, lineIndex, episodes, epIndex, item, drawerTab, epgGroups, epgExpanded, crossSourceMatches, crossSourceStatus, crossSourceSearching, switchingSourceIdx, lineStatusMap, switchingLineIdx));
      const newDrawer = shell.querySelector('.player-drawer');
      if (newDrawer) {
        if (preserveScroll) newDrawer.scrollTop = lastDrawerScrollTop;
        bindDrawerEvents(newDrawer);
      }
    }
    root.querySelector('#pl-drawer-toggle')?.classList.toggle('is-active', drawerOpen);
    const edge = root.querySelector('#pl-edge-handle');
    if (edge) {
      edge.textContent = drawerOpen ? '›' : '‹';
      edge.title = drawerOpen ? '收起侧栏' : '展开侧栏';
    }
    const appEl = document.getElementById('app');
    if (appEl) {
      appEl.classList.toggle('has-player-drawer', drawerOpen);
      if (drawerOpen) appEl.classList.remove('player-hud-hidden');
    }
    applyMpvAspect(aspectMode);
    requestAnimationFrame(() => syncMpvBoundsFn?.());
    syncMpvOverlay();
  }

  function ensureSwitchSourcesLoaded(forceRefresh = false) {
    const titleKey = normalizeMediaTitle(item.title) || item.title || '';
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
    crossSourceStatus = '正在并行搜索可用片源...';
    if (drawerOpen && drawerTab === 'sources') updateDrawer(true);
    startCrossSourceSearch((status) => {
      crossSourceStatus = status;
      if (drawerOpen && drawerTab === 'sources') updateDrawer(true);
    }).finally(() => {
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
      updateDrawer(false);
      return;
    }
    drawerOpen = true;
    drawerTab = 'sources';
    ensureSwitchSourcesLoaded(false);
    updateDrawer(false);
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

  function seekTo(sec) {
    if (engine !== 'web') {
      mpvState.timePos = sec;
      seekLockUntil = Date.now() + 1800;
      callHost('mpv.seek', { seconds: sec });
    } else {
      const v = root.querySelector('#video-el');
      if (v) v.currentTime = sec;
    }
    clearTimeout(seekSaveTimer);
    seekSaveTimer = setTimeout(() => saveProgress(false), 1500);
  }

  function queueSeekDelta(deltaSec) {
    const d = getDurTime();
    pendingSeekDelta += deltaSec;
    const base = seekDeltaTarget !== null ? seekDeltaTarget : getCurTime();
    const rawNext = base + deltaSec;
    const nextT = Math.max(0, d > 0 ? Math.min(d, rawNext) : rawNext);
    if (engine !== 'web') {
      seekDeltaTarget = nextT;
      mpvState.timePos = nextT;
      seekLockUntil = Date.now() + 700;
      const sign = pendingSeekDelta >= 0 ? `+${pendingSeekDelta}s` : `${pendingSeekDelta}s`;
      showOsd(`${pendingSeekDelta >= 0 ? '快进' : '快退'} ${sign} · ${fmtTime(nextT)}`);
      clearTimeout(seekDeltaTimer);
      seekDeltaTimer = setTimeout(() => {
        const target = seekDeltaTarget;
        seekDeltaTarget = null;
        pendingSeekDelta = 0;
        if (target !== null) seekTo(target);
      }, 90);
    } else {
      seekTo(nextT);
      pendingSeekDelta = 0;
      showOsd(`${deltaSec >= 0 ? '快进 +5s' : '快退 -5s'} · ${fmtTime(nextT)}`);
    }
  }

  function setRate(r) {
    if (engine !== 'web') callHost('mpv.setProp', { name: 'speed', value: String(r) });
    else {
      const v = root.querySelector('#video-el');
      if (v) v.playbackRate = r;
    }
  }

  async function loadCurrentStream() {
    cleanup(true);
    const video = root.querySelector('#video-el');
    if (!video) return;

    if (episodes.length === 0 && params.lazyLiveDetail && params.sourceData) {
      setStatusOverlay('loading', '正在连接频道...');
      try {
        const cacheKey = `live_detail:${item.sourceId || ''}:${item.link || item.id || ''}`;
        const cached = state.apiCache.get(cacheKey);
        let d = (cached && cached.expiresAt > Date.now()) ? cached.data : null;
        if (!d) {
          d = await loadJsSourceDetail(params.sourceData, item);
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

    setStatusOverlay('loading', '正在解析播放地址...');

    let rawUrl = ep.url || '';
    let headers = ep.headers || {};
    let manifest = '';
    let baseUrl = '';
    let mimeType = '';
    let activeProcessor = null;
    hlsLevels = [];
    activeHlsLevel = -1;

    if ((!rawUrl || catchupRange) && ep.link) {
      try {
        const src = findSourceById(item.sourceId);
        if (src) {
          const prevEmpty = resolvedStreams.length === 0;
          resolvedStreams = await resolveJsSourcePlay(src, ep, catchupRange || {});
          if (prevEmpty && streamIndex === 0 && resolvedStreams.length > 1) {
            streamIndex = pickHighestQualityIndex(resolvedStreams);
          }
          syncStreamButton();
        }
      } catch (e) {
        const msg = formatSourceError(e);
        logDiag('error', 'play', msg);
        setStatusOverlay('error', msg);
        return;
      }
    }

    if (resolvedStreams.length > 0) {
      const pick = resolvedStreams[streamIndex] || resolvedStreams[0];
      rawUrl = pick.url || '';
      headers = pick.headers || {};
      manifest = pick.manifest || '';
      baseUrl = pick.baseUrl || '';
      mimeType = pick.mimeType || pick.mime || '';
      activeProcessor = pick.processor || null;
      if (pick.processor?.playlist) {
        try {
          const src = findSourceById(item.sourceId);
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
          const src = findSourceById(item.sourceId);
          if (memId && src) {
            let refreshing = false;
            liveManifestTimer = setInterval(async () => {
              if (refreshing) return;
              refreshing = true;
              try {
                const plRes = await invokeMediaPlaylist(src, { context: activeProcessor.context || {} });
                if (plRes?.manifest) {
                  await updateMemoryHls(memId, plRes.manifest, plRes.baseUrl || rawUrl, headers);
                }
              } catch { }
              finally { refreshing = false; }
            }, 3500);
          }
        } catch { }
      }
    } else if (rawUrl) {
      const baseProxy = buildMediaProxyUrl(rawUrl, headers);
      playUrl = adFilter ? `${baseProxy}&adFilter=1` : baseProxy;
      isHls = /\.m3u8(\?|$|#)/i.test(rawUrl) || /mpegurl|hls/i.test(mimeType);
    }

    if (!playUrl) {
      setStatusOverlay('error', '未获取到可播放地址，请尝试切换线路或跨源换源');
      return;
    }

    setStatusOverlay('loading', '正在连接媒体流...');

    if (engine !== 'web') {
      mpvState = { paused: false, timePos: pendingSeekSec || 0, duration: 0, bufferedEnd: 0, width: 0, height: 0, dropped: 0 };
      const useProxyUrl = Boolean(manifest || (item.isLive && headers && Object.keys(headers).length > 0));
      const ok = await callHost('mpv.play', {
        url: useProxyUrl ? playUrl : (rawUrl || playUrl),
        headers: useProxyUrl ? {} : headers,
        hwdec: engine === 'mpv_hw' || engine === 'auto',
        startSec: pendingSeekSec,
        isLive: Boolean(item.isLive && !catchupRange)
      });
      if (ok) {
        if (pendingSeekSec > 0) {
          showToast(`已从 ${fmtTime(pendingSeekSec)} 续播`);
          pendingSeekSec = 0;
        }
        setStatusOverlay('hidden');
        syncMpvBoundsFn?.();
        callHost('mpv.setProp', { name: 'volume', value: String(Math.round(currentVolume * 100)) });
        callHost('mpv.setProp', { name: 'speed', value: String(playbackRate) });
        applyMpvAspect(aspectMode);
        syncMpvOverlay();
        let trackPollTicks = 0;
        let mpvPolling = false;
        mpvPollTimer = setInterval(async () => {
          if (mpvPolling) return;
          mpvPolling = true;
          try {
            const fresh = await callHost('mpv.getState');
            if (fresh.duration <= 0 && mpvState.duration > 0) fresh.duration = mpvState.duration;
            if (Date.now() < seekLockUntil || (fresh.timePos <= 0 && mpvState.timePos > 0 && fresh.duration > 0)) {
              fresh.timePos = mpvState.timePos;
            }
            mpvState = fresh;
            trackPollTicks++;
            if (trackPollTicks === 1 || trackPollTicks === 3 || trackPollTicks % 20 === 0) {
              try { mpvTracksCache = (await callHost('mpv.getTracks')) || { audio: [], sub: [] }; } catch { }
            }
            if (danmakuOn) emitDanmakuAt(mpvState.timePos, root.querySelector('#danmaku-layer'));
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
            if (mpvState.duration > 0) {
              checkAutoNextCountdown(mpvState.timePos, mpvState.duration);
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
        const srcObj = findSourceById(item.sourceId);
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
      const src = findSourceById(item.sourceId);
      const epPrefix = ep?.link ? ['mht:episode:', 'wbx:episode:', ['we', 'box'].join('') + ':episode:'].find(p => ep.link.startsWith(p)) : '';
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
    danmakuList = [];
    danmakuCursor = 0;
    const workKey = `${showKey}:${epIndex}`;
    try {
      const src = findSourceById(item.sourceId);
      if (src?.code && /__wbHongguoDanmakuPage/.test(src.code)) {
        try {
          const ep = episodes[epIndex] || {};
          const res = await invokeJsSource(src, '__wbHongguoDanmakuPage', [{ id: ep.id || item.id, page: 1 }]);
          const comments = res?.comments || res?.items || [];
          if (Array.isArray(comments) && comments.length > 0) {
            danmakuList = comments.map(c => ({
              time: Number(c.timeMs || c.time || 0) / (c.timeMs ? 1000 : 1),
              color: c.color || '#ffffff',
              text: String(c.text || c.content || '')
            })).filter(x => x.text).sort((a, b) => a.time - b.time);
            return;
          }
        } catch { }
      }
      let match = getSavedDanmakuMatch(workKey);
      if (!match && state.settings.danmakuApi) {
        const candidates = await searchDandanEpisodes(title, epTitle);
        if (candidates.length > 0) {
          match = candidates[0];
          saveDanmakuMatch(workKey, match);
        }
      }
      if (match?.episodeId) {
        danmakuList = await fetchDandanComments(match.episodeId);
      }
    } catch (e) {
      logDiag('warn', 'danmaku', e.message);
    }
  }

  function emitDanmakuAt(sec, layer) {
    if (!layer || danmakuList.length === 0) return;
    const adjSec = sec + Number(state.settings.danmakuOffsetSec || 0);
    const maxLanes = Number(state.settings.danmakuDensity || 6);
    const durSec = 7.5 / Number(state.settings.danmakuSpeed || 1.0);
    while (danmakuCursor < danmakuList.length && danmakuList[danmakuCursor].time <= adjSec) {
      const dm = danmakuList[danmakuCursor++];
      if (adjSec - dm.time > 2) continue;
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
    setMpvModalGuard(true);
    const ep = episodes[epIndex] || {};
    let q = item.title || '';

    const runSearch = async (kw) => {
      const listEl = modalRoot.querySelector('#dm-pick-list');
      if (!listEl) return;
      listEl.innerHTML = `<div style="padding:20px 0;text-align:center;color:var(--text-secondary);">正在搜索弹幕作品...</div>`;
      try {
        const hits = await searchDandanEpisodes(kw, ep.title || '');
        if (!hits || hits.length === 0) {
          listEl.innerHTML = `<div style="padding:20px 0;text-align:center;color:var(--text-secondary);">未搜到相关弹幕，可检查设置中的弹幕库地址</div>`;
          return;
        }
        listEl.innerHTML = `<div class="grouped-card">${hits.slice(0, 20).map((h, i) => `
          <div class="grouped-row" data-dm-hit="${i}">
            <div class="row-main">
              <div class="row-title">${escapeHtml(h.animeTitle || kw)}</div>
              <div class="row-sub">${escapeHtml(h.episodeTitle || `Episode ${h.episodeId}`)}</div>
            </div>
          </div>
        `).join('')}</div>`;
        listEl.querySelectorAll('[data-dm-hit]').forEach(row => row.addEventListener('click', async () => {
          const picked = hits[Number(row.dataset.dmHit)];
          if (!picked) return;
          saveDanmakuMatch(`${showKey}:${epIndex}`, picked);
          modalRoot.innerHTML = '';
          setMpvModalGuard(false);
          danmakuList = await fetchDandanComments(picked.episodeId).catch(() => []);
          danmakuCursor = 0;
          danmakuOn = true;
          showToast(`已匹配弹幕（${danmakuList.length} 条）`);
        }));
      } catch (e) {
        listEl.innerHTML = `<div style="padding:20px 0;text-align:center;color:var(--accent-danger);">搜索失败：${escapeHtml(e.message)}</div>`;
      }
    };

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="dm-pick-bd">
        <div class="sheet-card">
          <div class="sheet-handle"></div>
          <div class="sheet-head">
            <div class="sheet-head-spacer"></div>
            <div class="sheet-title">搜索弹幕分集</div>
            <button class="sheet-done-btn" id="dm-pick-cls">完成</button>
          </div>
          <div class="sheet-body">
            <form id="dm-pick-form" style="display:flex;gap:8px;margin-bottom:12px;">
              <input id="dm-pick-inp" class="search-pill-box" style="flex:1;color:var(--text-primary);" value="${escapeHtml(q)}" placeholder="输入作品名" />
              <button type="submit" class="btn-primary-pill" style="flex:0 0 auto;height:44px;padding:0 18px;">搜索</button>
            </form>
            <div id="dm-pick-list"></div>
          </div>
        </div>
      </div>
    `;
    const closeDm = () => { modalRoot.innerHTML = ''; setMpvModalGuard(false); };
    modalRoot.querySelector('#dm-pick-cls')?.addEventListener('click', closeDm);
    modalRoot.querySelector('#dm-pick-bd')?.addEventListener('click', (e) => { if (e.target.id === 'dm-pick-bd') closeDm(); });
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
    if (switchingSourceIdx >= 0) return;
    const targetSrcId = m.item?.sourceId || m.sourceId || '';
    if (targetSrcId && targetSrcId === item.sourceId && (!m.item?.id || m.item.id === item.id)) {
      showToast('当前正在播放该源');
      return;
    }

    switchingSourceIdx = idx;
    if (drawerOpen && drawerTab === 'sources') updateDrawer(true);

    try {
      let newLines = [];
      let nextItemPatch = {};
      let jsSrc = null;

      if (m.kind === 'js') {
        jsSrc = findSourceById(m.item?.sourceId);
        if (!jsSrc) throw new Error('内容源不存在');
        const detail = await loadJsSourceDetail(jsSrc, m.item);
        newLines = detail?.lines || [];
        nextItemPatch = { ...m.item, ...detail, sourceId: jsSrc.id };
      } else {
        const froms = String(m.raw.vod_play_from || '').split('$$$');
        const groups = String(m.raw.vod_play_url || '').split('$$$');
        newLines = groups.map((g, i) => ({
          name: froms[i] || `线路 ${i + 1}`,
          episodes: g.split('#').filter(Boolean).map(seg => { const [t, u] = seg.split('$'); return { title: u ? t : '正片', url: u || t }; })
        })).filter(l => l.episodes.length > 0);
        nextItemPatch = { sourceId: m.sourceId };
      }

      if (!newLines.length || !newLines[0]?.episodes?.length) {
        throw new Error('暂无可用线路');
      }

      const targetLineIdx = pickBestLineIndex(newLines);
      const targetEpIdx = Math.min(epIndex, Math.max(0, newLines[targetLineIdx].episodes.length - 1));
      const targetEp = newLines[targetLineIdx].episodes[targetEpIdx];

      let nextResolved = [];
      let nextStreamIdx = 0;
      let nextRawUrl = targetEp.url || '';
      let nextHeaders = targetEp.headers || {};
      let nextManifest = '';
      let nextBaseUrl = '';
      let nextMime = '';
      let nextProcessor = null;

      if (!nextRawUrl && targetEp.link && jsSrc) {
        nextResolved = await resolveJsSourcePlay(jsSrc, targetEp, {});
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
        nextIsHls = true;
      } else if (nextRawUrl) {
        const baseProxy = buildMediaProxyUrl(nextRawUrl, nextHeaders);
        nextPlayUrl = adFilter ? `${baseProxy}&adFilter=1` : baseProxy;
        nextIsHls = /\.m3u8(\?|$|#)/i.test(nextRawUrl) || /mpegurl|hls/i.test(nextMime);
      }

      if (!nextPlayUrl) throw new Error('未获取到有效播放地址');

      const exactSec = getEffectivePlaySec();

      Object.assign(item, nextItemPatch);
      lines = newLines;
      lineIndex = targetLineIdx;
      episodes = lines[lineIndex].episodes;
      epIndex = targetEpIdx;
      resolvedStreams = nextResolved;
      streamIndex = nextStreamIdx;
      catchupRange = null;
      switchingSourceIdx = -1;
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
          isLive: false
        });
        if (!ok) throw new Error('播放器内核切流失败');
        setStatusOverlay('hidden');
        applyMpvAspect(aspectMode);
        syncMpvOverlay();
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

  async function startCrossSourceSearch(onUpdate) {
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
      crossSourceMatches.sort((a, b) => b.score - a.score || (a.latencyMs || 99999) - (b.latencyMs || 99999));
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
            searchJsSource(jsSrc, item.title, 1),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))
          ]);
          const latencyMs = Math.round(performance.now() - t0);
          for (const it of (list || []).slice(0, 3)) {
            const s = scoreMatchCandidate(item.title, item.year, it.title);
            if (s > 0 || it.title.toLowerCase().includes(item.title.toLowerCase())) {
              crossSourceMatches.push({
                kind: 'js',
                score: s,
                latencyMs,
                tags: extractTags(`${it.title} ${it.subtitle || ''}`),
                title: it.title,
                sub: `${jsSrc.customName || jsSrc.name}${it.subtitle ? ' · ' + it.subtitle : ''}`,
                item: it
              });
            }
          }
        } catch { } finally { done++; emit(); }
      }),
      ...vodList.map(vod => async () => {
        const t0 = performance.now();
        try {
          const url = `${vod.url}${vod.url.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(item.title)}`;
          const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 5, proxyUrl: state.settings.httpProxy || undefined });
          const latencyMs = Math.round(performance.now() - t0);
          const data = parseVodResponse(res.body);
          for (const v of (data.list || []).slice(0, 3)) {
            const s = scoreMatchCandidate(item.title, item.year, v.vod_name);
            if (s > 0 || (v.vod_name || '').toLowerCase().includes(item.title.toLowerCase())) {
              crossSourceMatches.push({
                kind: 'vod',
                score: s,
                latencyMs,
                tags: extractTags(`${v.vod_name} ${v.vod_remarks || ''}`),
                title: v.vod_name,
                sub: `${vod.customName || vod.name}${v.vod_remarks ? ' · ' + v.vod_remarks : ''}`,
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
    if (engine === 'web') return;
    if (drawerOpen) {
      callHost('mpv.setProp', { name: 'keepaspect', value: 'yes' });
      callHost('mpv.setProp', { name: 'panscan', value: '0.0' });
      return;
    }
    if (mode === 'crop' || mode === 'pan') {
      callHost('mpv.setProp', { name: 'keepaspect', value: 'yes' });
      callHost('mpv.setProp', { name: 'panscan', value: '1.0' });
    } else if (mode === 'stretch') {
      callHost('mpv.setProp', { name: 'panscan', value: '0.0' });
      callHost('mpv.setProp', { name: 'keepaspect', value: 'no' });
    } else {
      callHost('mpv.setProp', { name: 'keepaspect', value: 'yes' });
      callHost('mpv.setProp', { name: 'panscan', value: '0.0' });
    }
  }

  function checkAutoNextCountdown(curSec, durSec) {
    if (item.isLive || epIndex >= episodes.length - 1 || !state.settings.autoNext || nextPromptDismissed) return;
    const outro = Math.max(Number(getShowSkip().outro || 0), 15);
    if (durSec > 30 && durSec - curSec <= outro) {
      if (!nextPromptTimer) {
        nextPromptCountdown = 5;
        const card = root.querySelector('#pl-next-card');
        const txt = root.querySelector('#pl-next-text');
        if (card) card.classList.add('is-visible');
        if (txt) txt.textContent = `${nextPromptCountdown} 秒后播放下一集`;
        nextPromptTimer = setInterval(() => {
          nextPromptCountdown--;
          if (nextPromptCountdown <= 0) {
            confirmAutoNext();
          } else {
            if (txt) txt.textContent = `${nextPromptCountdown} 秒后播放下一集`;
            syncMpvOverlay();
          }
        }, 1000);
        syncMpvOverlay();
      }
    }
  }

  function confirmAutoNext() {
    clearInterval(nextPromptTimer);
    nextPromptTimer = null;
    nextPromptCountdown = 0;
    nextPromptDismissed = false;
    root.querySelector('#pl-next-card')?.classList.remove('is-visible');
    if (epIndex < episodes.length - 1) {
      saveProgress(true);
      catchupRange = null;
      epIndex++;
      draw();
    }
  }

  function cancelAutoNext() {
    clearInterval(nextPromptTimer);
    nextPromptTimer = null;
    nextPromptCountdown = 0;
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
    const geekText = geekOn
      ? `引擎: ${engineLabel} · 速度: ${playbackRate}x\n分辨率: ${mpvState.width || '-'}×${mpvState.height || '-'} · 缓存: ${Math.floor(mpvState.bufferedEnd || 0)}s · 丢帧: ${mpvState.dropped || 0}`
      : '';
    callHost('mpv.updateOverlay', {
      title: `${item.title} · ${ep.title || '正片'}${catchupRange ? ' (回看)' : ''}`,
      lineName: lines[lineIndex]?.name || '',
      isLive: Boolean(item.isLive && !catchupRange),
      showSwitchSource: !item.isLive,
      drawerOpen,
      drawerLabel: item.isLive ? '节目单' : '选集',
      paused: Boolean(mpvState.paused),
      timePos: mpvState.timePos || 0,
      duration: mpvState.duration || 0,
      bufferedEnd: mpvState.bufferedEnd || 0,
      volume: currentVolume,
      speedLabel: `${playbackRate}x`,
      aspectMode,
      aspectLabel,
      danmakuOn,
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
      nextPrompt: nextPromptTimer ? `${nextPromptCountdown} 秒后播放下一集` : '',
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
      clearTimeout(rollbackWatchdogTimer);
      rollbackWatchdogTimer = null;
      if (stageResizeObs) { stageResizeObs.disconnect(); stageResizeObs = null; }
      if (activePlayerParams === params) {
        activePlayerCleanup = null;
        activePlayerParams = null;
      }
      document.getElementById('app')?.classList.remove('player-hud-hidden');
      document.getElementById('app')?.classList.remove('has-player-drawer');
      if (engine !== 'web') callHost('mpv.stop');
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

  async function switchLineWithRollback(nextLine) {
    if (nextLine === lineIndex || switchingLineIdx >= 0 || nextLine < 0 || nextLine >= lines.length) return;
    const targetEpisodes = lines[nextLine]?.episodes || [];
    if (targetEpisodes.length === 0) {
      lineStatusMap.set(nextLine, { status: 'bad' });
      updateDrawer(true);
      showToast(`线路「${lines[nextLine]?.name || ''}」暂无剧集`);
      return;
    }

    const keepSec = getEffectivePlaySec();
    const prevSnapshot = {
      lineIndex,
      epIndex,
      episodes,
      resolvedStreams: [...resolvedStreams],
      streamIndex
    };
    const targetEpIdx = Math.min(epIndex, Math.max(0, targetEpisodes.length - 1));
    const targetEp = targetEpisodes[targetEpIdx];

    switchingLineIdx = nextLine;
    lineStatusMap.set(nextLine, { status: 'testing' });
    updateDrawer(true);

    let preStreams = [];
    let preStreamIdx = 0;
    let probeMs = 0;

    try {
      const srcObj = findSourceById(item.sourceId);
      if (targetEp.url) {
        const p = await probeUrlReachable(targetEp.url, targetEp.headers || {});
        if (!p.ok) throw new Error('线路连接超时');
        probeMs = p.ms;
      } else if (targetEp.link && srcObj) {
        preStreams = await Promise.race([
          resolveJsSourcePlay(srcObj, targetEp, {}),
          new Promise((_, rej) => setTimeout(() => rej(new Error('解析超时')), 5500))
        ]);
        if (!preStreams || preStreams.length === 0) throw new Error('未获取到播放地址');
        preStreamIdx = pickHighestQualityIndex(preStreams);
        const pick = preStreams[preStreamIdx] || preStreams[0];
        if (pick?.url && !pick.manifest && !pick.processor?.playlist) {
          const p = await probeUrlReachable(pick.url, pick.headers || {});
          if (!p.ok) throw new Error('媒体流连接失败');
          probeMs = p.ms;
        } else {
          probeMs = 1;
        }
      }
    } catch (e) {
      lineStatusMap.set(nextLine, { status: 'bad' });
      switchingLineIdx = -1;
      updateDrawer(true);
      showToast(`线路「${lines[nextLine]?.name || ''}」不可用（${e.message || '超时'}），已保持当前播放`);
      return;
    }

    lineStatusMap.set(nextLine, { status: 'ok', ms: probeMs });
    switchingLineIdx = -1;
    lastGoodSnapshot = prevSnapshot;
    lineIndex = nextLine;
    episodes = targetEpisodes;
    epIndex = targetEpIdx;
    resolvedStreams = preStreams;
    streamIndex = preStreamIdx;
    catchupRange = null;
    pendingSeekSec = !item.isLive && keepSec > 3 ? keepSec : 0;
    if (item.isLive) { epgGroups = []; epgExpanded.clear(); }

    const titleEl = root.querySelector('#pl-title-text');
    if (titleEl) titleEl.textContent = `${item.title} · ${episodes[epIndex]?.title || '正片'}`;
    const lineTag = root.querySelector('.player-hud-top .pill-tag');
    if (lineTag) lineTag.textContent = lines[lineIndex]?.name || '';
    updateDrawer(true);
    await loadCurrentStream();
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
          pendingSeekSec = lastValidPlaySec > 3 ? lastValidPlaySec : 0;
          const tEl = root.querySelector('#pl-title-text');
          if (tEl) tEl.textContent = `${item.title} · ${episodes[epIndex]?.title || '正片'}`;
          const lt = root.querySelector('.player-hud-top .pill-tag');
          if (lt) lt.textContent = lines[lineIndex]?.name || '';
          updateDrawer(true);
          await loadCurrentStream();
          syncMpvOverlay();
          showToast(`线路加载超时，已自动回滚至「${lines[lineIndex]?.name || '原线路'}」`);
        }
      }, 8000);
    }
  }

  activePlayerCleanup = () => cleanup(false);
  draw();
}

function pickBestLineIndex(lineList) {
  if (!Array.isArray(lineList) || lineList.length <= 1) return 0;
  let bestIdx = 0;
  let bestScore = -9999;
  for (let i = 0; i < lineList.length; i++) {
    const l = lineList[i];
    if (!l?.episodes?.length) continue;
    const n = String(l.name || '').toUpperCase();
    let sc = 0;
    if (/花絮|预告|預告|抢先|搶先|片段|彩蛋|特辑|PV|MV/.test(n)) sc -= 200;
    if (/4K|2160/.test(n)) sc += 100;
    else if (/蓝光|藍光|原画|BD/.test(n)) sc += 80;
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
    if (/4K|2160/.test(txt)) return 500;
    if (/原画|蓝光|藍光|BD/.test(txt)) return 400;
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

function renderDrawer(lines, lineIndex, episodes, epIndex, item, drawerTab, epgGroups, epgExpanded, crossSourceMatches = [], crossSourceStatus = '', crossSourceSearching = false, switchingSourceIdx = -1, lineStatusMap = new Map(), switchingLineIdx = -1) {
  const nowSec = Math.floor(Date.now() / 1000);
  const reminders = new Set(getReminders().map(r => r.id));

  return `
    <aside class="player-drawer">
      <div style="display:flex;gap:8px;margin-bottom:14px;">
        <button class="chip-btn ${drawerTab === 'episodes' ? 'is-active' : ''}" data-drawer-tab="episodes" style="height:30px;flex:1;">${item.isLive ? '频道/线路' : '选集'}</button>
        ${item.isLive ? `<button class="chip-btn ${drawerTab === 'epg' ? 'is-active' : ''}" data-drawer-tab="epg" style="height:30px;flex:1;">节目单</button>` : `<button class="chip-btn ${drawerTab === 'sources' ? 'is-active' : ''}" data-drawer-tab="sources" style="height:30px;flex:1;">换源</button>`}
      </div>

      ${drawerTab === 'sources' && !item.isLive ? `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
          <span style="font-size:12px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(crossSourceStatus || '选择可用内容源原地无感切换')}</span>
          <button class="chip-btn" id="pl-drawer-refresh-src" style="height:26px;padding:0 10px;font-size:11.5px;flex:0 0 auto;" ${crossSourceSearching ? 'disabled' : ''}>${crossSourceSearching ? '搜索中' : '刷新'}</button>
        </div>
        ${crossSourceMatches.length === 0 ? `<div style="color:var(--text-secondary);font-size:12.5px;padding:20px 0;text-align:center;">${crossSourceSearching ? '正在并行搜索其他内容源...' : '暂无可用换源结果'}</div>` : `
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${crossSourceMatches.map((m, idx) => {
              const srcId = m.item?.sourceId || m.sourceId || '';
              const isCurrent = Boolean(srcId && srcId === item.sourceId && (!m.item?.id || m.item.id === item.id));
              const isSwitching = switchingSourceIdx === idx;
              return `
                <button class="chip-btn ${isCurrent ? 'is-active' : ''}" data-drawer-switch-idx="${idx}" ${isSwitching ? 'disabled' : ''} style="height:auto;padding:9px 11px;display:flex;flex-direction:column;align-items:flex-start;gap:4px;text-align:left;border-radius:10px;${isSwitching ? 'opacity:0.78;' : ''}">
                  <div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:6px;">
                    <span style="font-weight:600;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(m.sub || m.title)}</span>
                    <div style="display:flex;align-items:center;gap:6px;flex:0 0 auto;">
                      ${isSwitching ? `<span style="font-size:10.5px;font-weight:700;">切换中...</span>` : (isCurrent ? `<span style="font-size:10.5px;font-weight:700;">当前播放</span>` : '')}
                      ${m.latencyMs ? `<span style="font-size:11px;opacity:0.9;">${m.latencyMs}ms</span>` : ''}
                    </div>
                  </div>
                  ${(m.tags && m.tags.length > 0) ? `<div style="display:flex;gap:4px;flex-wrap:wrap;">${m.tags.map(t => `<span style="font-size:10px;padding:1px 6px;border-radius:999px;background:${isCurrent ? 'rgba(255,255,255,0.2)' : 'var(--accent-tint)'};color:${isCurrent ? 'inherit' : 'var(--accent-primary)'};">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
                </button>
              `;
            }).join('')}
          </div>
        `}
      ` : drawerTab === 'epg' ? `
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
      ` : `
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
        <div class="episode-grid">
          ${episodes.map((e, idx) => `<button class="episode-chip ${idx === epIndex ? 'is-active' : ''}" data-pl-ep="${idx}">${escapeHtml(e.title)}</button>`).join('')}
        </div>
      `}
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

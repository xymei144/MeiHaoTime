import { callHost } from './bridge.js';

export const BUILD_INFO = {
  version: '1.1.0',
  build: '1',
  timestamp: '2027-01-01',
  revision: 'cinema-dual-theme-proxy-web'
};

export const DEFAULT_SETTINGS = {
  themeMode: 'dark',        // dark | light | system
  themeColor: 'auto',       // auto | blue | green | purple | orange | rose
  cinemaTheme: 'appletv',   // appletv | netflix
  closeAction: 'ask',       // ask | tray | exit
  lastSeenVersion: '',
  webCinemaBookmarks: [],
  webCinemaAutoTakeover: false,
  posterDensity: 4,         // 3 | 4 | 5
  homeSourceId: 'tmdb',
  tmdbApiKey: '',
  tmdbProxy: '',
  tmdbPosterMirror: '',
  playerEngine: 'web',      // web | mpv | mpv_hw
  aspectMode: 'fit',        // fit | crop | stretch | pan
  playerVolume: 1.0,
  audioEnhanceMode: 'off',  // off | loud | voice | bass
  audioBoost: 100,          // 100 | 150 | 200
  miniProgressBar: true,
  defaultSpeed: 1.0,
  skipIntroSec: 0,
  skipOutroSec: 0,
  autoNext: true,
  autoNextMode: 'smart',  // smart | seamless | countdown
  rememberProgress: true,
  geekOverlay: false,
  adFilterScope: 'off',     // off | vod | all
  videoBufferMb: 256,
  autoEnhanceByCategory: false,
  aspectOverride: 'auto',   // auto | 16:9 | 4:3 | 21:9
  videoZoom: 0,
  subFontSize: 42,
  enhancePreset: 'raw',     // raw | anime_balanced | anime_ultra | cinema_clear | rtx_vsr
  enhanceDeband: false,
  enhanceRtxHdr: false,
  enhanceInterpolation: false,
  mpvVoMode: 'auto',        // auto | gpu
  preferDedicatedGpu: true,
  lsPath: '',
  lsHotkey: 'Ctrl+Alt+S',
  danmakuEnabled: false,
  danmakuApi: '',
  danmakuFontSize: 20,      // 16 | 20 | 24
  danmakuOpacity: 85,
  danmakuArea: 50,          // 25 | 50 | 75 | 100
  danmakuDensity: 6,        // 3 | 6 | 10
  danmakuSpeed: 1.0,
  danmakuBlockKeywords: '',
  danmakuOffsetSec: 0,
  globalEpgUrl: '',
  sidecarProxy: {
    enabled: false,
    mode: 'smart',      // smart | global
    selectPolicy: 'auto', // auto (urltest) | priority | manual
    port: 17890,
    autoStart: true,
    priorityNodeId: '',
    activeNodeId: '',
    groups: [],         // [{ id, name, type: 'subscription' | 'manual', url, updatedAt, info, collapsed, nodes }]
    sourceRules: {},    // { [sourceId]: { mode: 'inherit' | 'direct' | 'auto' | 'node', nodeId?: '' } }
    nodePortMap: {}     // { [nodeId]: port }
  },
  historyEnabled: true,
  apiCacheMinutes: 15,
  imageCacheMb: 100,
  downloadConcurrency: 4,   // 2 | 4 | 6
  httpProxy: '',
  navLayout: 'topbar',      // topbar | sidebar
  sourceSheetLayout: 'card', // card | list | compact
  uiStyle: 'glass',         // glass | pure
  viewTransitions: true,    // 原生 View Transitions API 一镜到底转场
  windowSizeMode: 'auto',   // auto | remember | maximized | custom
  windowCustomWidth: 1440,
  windowCustomHeight: 860,
  secondSpacePass: '',
  blurSourceIds: [],
  sourceFolders: [],        // [{ id, name, icon, collapsed, sourceIds }]
  sourceSortPrefs: {},      // { "all" | "fld:<id>": { mode: 'manual'|'latency'|'name'|'imported', abnormalBottom: false } }
  allSourceOrder: [],       // "全部源" 手动顺序 ID 列表
  pinnedSourceIds: [],      // 固定置顶源 ID 列表（全局有效，按此顺序置顶）
  perShowSkip: {}           // { "src:id": { intro: 0, outro: 0 } }
};

export const THEME_COLORS = {
  cinema: {
    label: 'Apple 蓝',
    dot: '#0a84ff',
    dark: { accent: '#0a84ff', text: '#ffffff', tint: 'rgba(10,132,255,0.18)', glow: 'rgba(10,132,255,0.12)', glow2: 'rgba(90,200,250,0.06)', border: 'rgba(10,132,255,0.45)', shadow: 'rgba(10,132,255,0.28)' },
    light: { accent: '#007aff', text: '#ffffff', tint: 'rgba(0,122,255,0.12)', glow: 'rgba(0,122,255,0.10)', glow2: 'rgba(90,200,250,0.06)', border: 'rgba(0,122,255,0.38)', shadow: 'rgba(0,122,255,0.20)' }
  },
  crimson: {
    label: '莓红影院',
    dot: '#e11d48',
    dark: { accent: '#f43f5e', text: '#ffffff', tint: 'rgba(225,29,72,0.18)', glow: 'rgba(225,29,72,0.14)', glow2: 'rgba(159,18,57,0.08)', border: 'rgba(244,63,94,0.42)', shadow: 'rgba(225,29,72,0.30)' },
    light: { accent: '#be123c', text: '#ffffff', tint: 'rgba(190,18,60,0.11)', glow: 'rgba(225,29,72,0.12)', glow2: 'rgba(244,63,94,0.08)', border: 'rgba(190,18,60,0.34)', shadow: 'rgba(190,18,60,0.22)' }
  },
  purple: {
    label: '莓果紫',
    dot: '#a78bfa',
    dark: { accent: '#c4b5fd', text: '#1a1033', tint: 'rgba(167,139,250,0.18)', glow: 'rgba(168,85,247,0.13)', glow2: 'rgba(59,130,246,0.08)', border: 'rgba(196,181,253,0.42)', shadow: 'rgba(168,85,247,0.30)' },
    light: { accent: '#6d28d9', text: '#ffffff', tint: 'rgba(109,40,217,0.12)', glow: 'rgba(139,92,246,0.14)', glow2: 'rgba(236,72,153,0.10)', border: 'rgba(109,40,217,0.34)', shadow: 'rgba(109,40,217,0.24)' }
  },
  blue: {
    label: '经典蓝',
    dot: '#3b82f6',
    dark: { accent: '#7ab8ff', text: '#061a33', tint: 'rgba(59,130,246,0.18)', glow: 'rgba(59,130,246,0.14)', glow2: 'rgba(14,165,233,0.08)', border: 'rgba(122,184,255,0.42)', shadow: 'rgba(59,130,246,0.30)' },
    light: { accent: '#1d4ed8', text: '#ffffff', tint: 'rgba(29,78,216,0.11)', glow: 'rgba(37,99,235,0.14)', glow2: 'rgba(6,182,212,0.10)', border: 'rgba(29,78,216,0.34)', shadow: 'rgba(29,78,216,0.24)' }
  },
  green: {
    label: '翡翠绿',
    dot: '#10b981',
    dark: { accent: '#5eead4', text: '#042f2e', tint: 'rgba(16,185,129,0.18)', glow: 'rgba(16,185,129,0.13)', glow2: 'rgba(6,182,212,0.08)', border: 'rgba(94,234,212,0.40)', shadow: 'rgba(16,185,129,0.28)' },
    light: { accent: '#047857', text: '#ffffff', tint: 'rgba(4,120,87,0.11)', glow: 'rgba(16,185,129,0.14)', glow2: 'rgba(20,184,166,0.10)', border: 'rgba(4,120,87,0.34)', shadow: 'rgba(4,120,87,0.22)' }
  },
  orange: {
    label: '琥珀橙',
    dot: '#f97316',
    dark: { accent: '#fdba74', text: '#2a1200', tint: 'rgba(249,115,22,0.18)', glow: 'rgba(249,115,22,0.13)', glow2: 'rgba(245,158,11,0.08)', border: 'rgba(253,186,116,0.40)', shadow: 'rgba(249,115,22,0.28)' },
    light: { accent: '#c2410c', text: '#ffffff', tint: 'rgba(194,65,12,0.11)', glow: 'rgba(249,115,22,0.14)', glow2: 'rgba(251,191,36,0.10)', border: 'rgba(194,65,12,0.34)', shadow: 'rgba(194,65,12,0.22)' }
  },
  rose: {
    label: '玫瑰粉',
    dot: '#f43f5e',
    dark: { accent: '#fda4af', text: '#2d0610', tint: 'rgba(244,63,94,0.18)', glow: 'rgba(244,63,94,0.13)', glow2: 'rgba(168,85,247,0.08)', border: 'rgba(253,164,175,0.40)', shadow: 'rgba(244,63,94,0.28)' },
    light: { accent: '#be123c', text: '#ffffff', tint: 'rgba(190,18,60,0.11)', glow: 'rgba(244,63,94,0.14)', glow2: 'rgba(251,113,133,0.10)', border: 'rgba(190,18,60,0.34)', shadow: 'rgba(190,18,60,0.22)' }
  },
  amber: {
    label: '琥珀金',
    dot: '#e5a00d',
    dark: { accent: '#e5a00d', text: '#111317', tint: 'rgba(229,160,13,0.16)', glow: 'rgba(229,160,13,0.14)', glow2: 'rgba(245,158,11,0.08)', border: 'rgba(229,160,13,0.42)', shadow: 'rgba(229,160,13,0.26)' },
    light: { accent: '#b45309', text: '#ffffff', tint: 'rgba(180,83,9,0.12)', glow: 'rgba(180,83,9,0.10)', glow2: 'rgba(217,119,6,0.06)', border: 'rgba(180,83,9,0.36)', shadow: 'rgba(180,83,9,0.20)' }
  },
  slate: {
    label: '石墨灰',
    dot: '#64748b',
    dark: { accent: '#e2e8f0', text: '#0f172a', tint: 'rgba(148,163,184,0.18)', glow: 'rgba(148,163,184,0.10)', glow2: 'rgba(100,116,139,0.06)', border: 'rgba(226,232,240,0.34)', shadow: 'rgba(148,163,184,0.22)' },
    light: { accent: '#334155', text: '#ffffff', tint: 'rgba(51,65,85,0.11)', glow: 'rgba(100,116,139,0.12)', glow2: 'rgba(148,163,184,0.08)', border: 'rgba(51,65,85,0.32)', shadow: 'rgba(51,65,85,0.20)' }
  }
};

const LEGACY_COLOR_ALIAS = { obsidian: 'auto', cinema: 'auto', crimson: 'auto', slate: 'auto', ocean: 'blue', aurora: 'green', rainbow: 'rose' };
const AUTO_ACCENT_BY_CINEMA = { appletv: 'cinema', netflix: 'crimson' };
export function getThemeNativeNavLayout() {
  return 'topbar';
}
export function normalizeThemeColor(key) {
  if (!key || key === 'auto') return 'auto';
  const mapped = LEGACY_COLOR_ALIAS[key] || key;
  if (mapped === 'auto') return 'auto';
  return THEME_COLORS[mapped] ? mapped : 'auto';
}
export function resolveEffectiveThemeColor(colorKey, cinemaTheme) {
  return AUTO_ACCENT_BY_CINEMA[cinemaTheme] || 'cinema';
}

function createDefaultSources() {
  return {
    js: [],
    vod: [],
    live: [],
    web: [],
    builtinEnabled: { tmdb: true, zhuixin: true, podcasts: true, radio: true }
  };
}

export const state = {
  tab: 'discover',
  favSegment: 'favorites',
  route: null,
  routeStack: [],
  forwardStack: [],
  navBackStack: [],
  navForwardStack: [],
  space: 'primary',
  hostPaths: { dataDir: '', downloadDir: '', proxyBaseUrl: '' },
  settings: { ...DEFAULT_SETTINGS },
  sources: createDefaultSources(),
  favorites: [],
  history: [],
  searchHistory: [],
  downloads: [],
  apiCache: new Map(),
  liveChannelCache: {},
  gpuInfo: null,
  lsStatus: { found: false, path: '', active: false },
  updateInfo: {
    checked: false,
    checking: false,
    hasUpdate: false,
    noRelease: false,
    currentVersion: BUILD_INFO.version,
    latestVersion: '',
    releaseName: '',
    notes: '',
    downloadUrl: '',
    assetName: '',
    assetSize: 0,
    htmlUrl: '',
    downloading: false,
    readyToInstall: false,
    stage: 'idle',
    progress: 0,
    received: 0,
    total: 0,
    error: ''
  }
};

const subscribers = new Set();
export function subscribe(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}
export function notify() {
  subscribers.forEach(fn => fn(state));
}

export function pushRoute(route) {
  if (state.route) state.routeStack.push(state.route);
  state.forwardStack = [];
  state.route = route;
  notify();
}

export function replaceRoute(route) {
  state.route = route;
  notify();
}

export function navigateTab(nextTab, nextFavSegment = null) {
  const curTab = state.tab;
  const curSeg = state.favSegment;
  if (!state.route && curTab === nextTab && (!nextFavSegment || curSeg === nextFavSegment)) return;
  state.navBackStack.push({
    tab: curTab,
    favSegment: curSeg,
    route: state.route,
    routeStack: [...state.routeStack]
  });
  if (state.navBackStack.length > 30) state.navBackStack.shift();
  state.navForwardStack = [];
  if (nextFavSegment) state.favSegment = nextFavSegment;
  state.tab = nextTab;
  state.routeStack = [];
  state.forwardStack = [];
  state.route = null;
  notify();
}

export function popRoute() {
  if (state.route) {
    state.forwardStack.push(state.route);
    state.route = state.routeStack.pop() || null;
    notify();
    return true;
  }
  if (state.navBackStack.length > 0) {
    state.navForwardStack.push({
      tab: state.tab,
      favSegment: state.favSegment,
      route: state.route,
      routeStack: [...state.routeStack]
    });
    const prev = state.navBackStack.pop();
    state.tab = prev.tab || 'discover';
    if (prev.favSegment) state.favSegment = prev.favSegment;
    state.routeStack = prev.routeStack || [];
    state.forwardStack = [];
    state.route = prev.route || null;
    notify();
    return true;
  }
  return false;
}

export function goForward() {
  if (state.forwardStack && state.forwardStack.length > 0) {
    if (state.route) state.routeStack.push(state.route);
    state.route = state.forwardStack.pop() || null;
    notify();
    return true;
  }
  if (state.navForwardStack.length > 0) {
    state.navBackStack.push({
      tab: state.tab,
      favSegment: state.favSegment,
      route: state.route,
      routeStack: [...state.routeStack]
    });
    const nxt = state.navForwardStack.pop();
    state.tab = nxt.tab || 'discover';
    if (nxt.favSegment) state.favSegment = nxt.favSegment;
    state.routeStack = nxt.routeStack || [];
    state.forwardStack = [];
    state.route = nxt.route || null;
    notify();
    return true;
  }
  return false;
}

export function clearRoutes() {
  state.routeStack = [];
  state.forwardStack = [];
  state.route = null;
  notify();
}

export function applyThemeSettings() {
  const mode = state.settings.themeMode || 'dark';
  const isLight = mode === 'light' || (mode === 'system' && window.matchMedia?.('(prefers-color-scheme: light)').matches);
  const root = document.documentElement;
  root.dataset.theme = isLight ? 'light' : 'dark';

  const rawCt = state.settings.cinemaTheme;
  const ct = ['appletv', 'netflix'].includes(rawCt) ? rawCt : 'appletv';
  if (state.settings.cinemaTheme !== ct) state.settings.cinemaTheme = ct;
  const effectiveColor = resolveEffectiveThemeColor(state.settings.themeColor, ct);
  const palette = THEME_COLORS[effectiveColor][isLight ? 'light' : 'dark'];
  root.style.setProperty('--accent-primary', palette.accent);
  root.style.setProperty('--accent-primary-text', palette.text);
  root.style.setProperty('--accent-tint', palette.tint);
  root.style.setProperty('--accent-glow', palette.glow);
  root.style.setProperty('--accent-glow-2', palette.glow2);
  root.style.setProperty('--accent-border', palette.border);
  root.style.setProperty('--accent-shadow', palette.shadow);

  const cols = Number(state.settings.posterDensity || 4);
  const densityVars = cols >= 5
    ? { grid: '122px', rail: '138px', wide: '242px' }
    : (cols === 3 ? { grid: '184px', rail: '184px', wide: '320px' } : { grid: '148px', rail: '162px', wide: '286px' });
  root.style.setProperty('--grid-min-card', densityVars.grid);
  root.style.setProperty('--poster-rail-w', densityVars.rail);
  root.style.setProperty('--wide-card-w', densityVars.wide);
  root.dataset.uiStyle = state.settings.uiStyle || 'glass';
  const navLayout = getThemeNativeNavLayout(ct);
  state.settings.navLayout = navLayout;
  root.dataset.navLayout = navLayout;
  root.dataset.viewTransitions = state.settings.viewTransitions !== false ? 'on' : 'off';
  root.dataset.cinemaTheme = ct;
}

export async function applyThemeWithTransition(mutateFn, evt = null) {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const root = document.documentElement;
  if (!reduce && typeof document.startViewTransition === 'function') {
    let x = window.innerWidth / 2;
    let y = window.innerHeight / 2;
    if (evt && typeof evt.clientX === 'number' && typeof evt.clientY === 'number' && (evt.clientX > 0 || evt.clientY > 0)) {
      x = evt.clientX;
      y = evt.clientY;
    } else if (evt?.currentTarget?.getBoundingClientRect) {
      const r = evt.currentTarget.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top + r.height / 2;
    }
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );
    root.classList.add('is-theme-switching');
    try {
      const vt = document.startViewTransition(() => {
        mutateFn();
      });
      await vt.ready;
      const anim = root.animate(
        {
          clipPath: [
            `circle(0px at ${Math.round(x)}px ${Math.round(y)}px)`,
            `circle(${Math.ceil(endRadius)}px at ${Math.round(x)}px ${Math.round(y)}px)`
          ]
        },
        {
          duration: 580,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          pseudoElement: '::view-transition-new(root)'
        }
      );
      await Promise.all([vt.finished, anim.finished]).catch(() => {});
      return;
    } catch {
      mutateFn();
      return;
    } finally {
      root.classList.remove('is-theme-switching');
    }
  }
  await mutateFn();
}

export async function loadInitialState() {
  state.settings = { ...DEFAULT_SETTINGS, sourceFolders: [], blurSourceIds: [], sourceSortPrefs: {}, allSourceOrder: [], pinnedSourceIds: [], perShowSkip: {} };
  state.sources = createDefaultSources();
  state.favorites = [];
  state.history = [];
  state.searchHistory = [];

  try {
    const winState = await callHost('window.getState');
    if (winState) {
      state.space = winState.space || 'primary';
      state.hostPaths = {
        dataDir: winState.dataDir || '',
        downloadDir: winState.downloadDir || '',
        proxyBaseUrl: winState.proxyBaseUrl || '',
        mpvAvailable: !!winState.mpvAvailable
      };
    }
    const [rawSettings, rawSources, rawFavs, rawHist, rawSearchHist] = await Promise.all([
      callHost('storage.get', { key: 'settings' }),
      callHost('storage.get', { key: 'sources' }),
      callHost('storage.get', { key: 'favorites' }),
      callHost('storage.get', { key: 'history' }),
      callHost('storage.get', { key: 'search_history' })
    ]);
    if (rawSettings) state.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(rawSettings) };
    if (!['appletv', 'netflix'].includes(state.settings.cinemaTheme)) state.settings.cinemaTheme = 'appletv';
    if (state.settings.danmakuApi === 'https://danmu.tvfans.top') state.settings.danmakuApi = '';
    if (rawSources) {
      const parsed = JSON.parse(rawSources);
      state.sources = {
        ...createDefaultSources(),
        ...parsed,
        web: Array.isArray(parsed.web) ? parsed.web : [],
        builtinEnabled: { ...createDefaultSources().builtinEnabled, ...(parsed.builtinEnabled || {}) }
      };
    }
    if (rawFavs) state.favorites = JSON.parse(rawFavs);
    if (rawHist) state.history = JSON.parse(rawHist);
    if (rawSearchHist) state.searchHistory = JSON.parse(rawSearchHist);
  } catch (e) {
    console.warn('loadInitialState error', e);
  }
  applyThemeSettings();
}

export async function saveSettings(patch, silent = false) {
  state.settings = { ...state.settings, ...patch };
  applyThemeSettings();
  await callHost('storage.set', { key: 'settings', value: JSON.stringify(state.settings) });
  if (!silent) notify();
}

export async function saveSources() {
  await callHost('storage.set', { key: 'sources', value: JSON.stringify(state.sources) });
  notify();
}

export async function toggleFavorite(item, silent = false) {
  const key = `${item.sourceId}:${item.id}`;
  const idx = state.favorites.findIndex(f => `${f.sourceId}:${f.id}` === key);
  if (idx >= 0) state.favorites.splice(idx, 1);
  else {
    const cleanFav = {
      ...item,
      preferredPlaySourceId: item.preferredPlaySourceId || item.playSourceId || item.sourceId,
      preferredPlaySourceName: item.preferredPlaySourceName || item.playSourceName || '',
      preferredPlayRemark: item.preferredPlayRemark || item.metaLine || '',
      savedAt: Date.now()
    };
    state.favorites.unshift(cleanFav);
  }
  await callHost('storage.set', { key: 'favorites', value: JSON.stringify(state.favorites) });
  if (!silent) notify();
  return idx < 0;
}

export async function updateFavoritePreferredSource(item, patch) {
  if (!item) return;
  const key = `${item.sourceId}:${item.id}`;
  const idx = state.favorites.findIndex(f => `${f.sourceId}:${f.id}` === key);
  if (idx < 0) return;
  state.favorites[idx] = { ...state.favorites[idx], ...patch };
  await callHost('storage.set', { key: 'favorites', value: JSON.stringify(state.favorites) });
}

export async function syncSettingsFromPrimarySpace() {
  if (state.space !== 'second') return { ok: false, message: '仅可在第二空间中使用' };
  const raw = await callHost('storage.getFromSpace', { space: 'primary', key: 'settings' });
  if (!raw) return { ok: false, message: '第一空间暂无已保存的设置' };
  let primaryCfg = {};
  try { primaryCfg = JSON.parse(raw) || {}; } catch { return { ok: false, message: '第一空间配置解析失败' }; }
  const EXCLUDED_KEYS = new Set([
    'sourceFolders',
    'sourceSortPrefs',
    'allSourceOrder',
    'pinnedSourceIds',
    'blurSourceIds',
    'homeSourceId',
    'secondSpacePass',
    'perShowSkip'
  ]);
  const patch = {};
  for (const [k, v] of Object.entries(primaryCfg)) {
    if (!EXCLUDED_KEYS.has(k)) patch[k] = v;
  }
  await saveSettings(patch);
  return { ok: true, count: Object.keys(patch).length };
}

export function isFavorite(item) {
  const key = `${item.sourceId}:${item.id}`;
  return state.favorites.some(f => `${f.sourceId}:${f.id}` === key);
}

export function normalizeMediaTitle(title) {
  return String(title || '')
    .replace(/【[^】]*】|\[[^\]]*\]|\([^)]*\)|（[^）]*）/g, '')
    .replace(/[\s·\-_:：,，.。!！?？'"“”‘’]/g, '')
    .trim()
    .toLowerCase();
}

export async function pushHistory(item) {
  if (!state.settings.historyEnabled || !state.settings.rememberProgress) return;
  const key = `${item.sourceId}:${item.id}`;
  const normTitle = normalizeMediaTitle(item.title);
  const existing = state.history.find(h => {
    if (`${h.sourceId}:${h.id}` === key) return true;
    if (!item.isLive && !h.isLive && normTitle && normalizeMediaTitle(h.title) === normTitle) return true;
    return false;
  });

  const merged = existing
    ? {
        ...existing,
        ...item,
        poster: item.poster || existing.poster || '',
        backdrop: item.backdrop || existing.backdrop || '',
        positionSec: item.positionSec > 0 ? item.positionSec : (existing.positionSec || 0),
        durationSec: item.durationSec > 0 ? item.durationSec : (existing.durationSec || 0),
        episodeTitle: item.episodeTitle || existing.episodeTitle || '',
        viewedAt: Date.now()
      }
    : { ...item, viewedAt: Date.now() };

  state.history = state.history.filter(h => {
    if (`${h.sourceId}:${h.id}` === key) return false;
    if (!item.isLive && !h.isLive && normTitle && normalizeMediaTitle(h.title) === normTitle) return false;
    return true;
  });
  state.history.unshift(merged);
  if (state.history.length > 200) state.history.length = 200;
  await callHost('storage.set', { key: 'history', value: JSON.stringify(state.history) });
}

export function findSharedProgress(title, excludeSourceId = '') {
  const norm = String(title || '').replace(/【[^】]*】|\[[^\]]*\]/g, '').trim().toLowerCase();
  if (!norm) return null;
  return (state.history || []).find(h => {
    if (excludeSourceId && h.sourceId === excludeSourceId) return false;
    const hNorm = String(h.title || '').replace(/【[^】]*】|\[[^\]]*\]/g, '').trim().toLowerCase();
    return hNorm === norm && (h.positionSec > 10 || h.episodeTitle);
  }) || null;
}

export async function pushSearchHistory(q) {
  const term = String(q || '').trim();
  if (!term) return;
  state.searchHistory = [term, ...state.searchHistory.filter(x => x !== term)].slice(0, 20);
  await callHost('storage.set', { key: 'search_history', value: JSON.stringify(state.searchHistory) });
}

export async function clearSearchHistory() {
  state.searchHistory = [];
  await callHost('storage.set', { key: 'search_history', value: '[]' });
}

export async function removeSearchHistory(query) {
  const q = String(query || '').trim();
  if (!q) return;
  state.searchHistory = state.searchHistory.filter(x => x !== q);
  await callHost('storage.set', { key: 'search_history', value: JSON.stringify(state.searchHistory) });
}

export async function switchSpace(targetSpace) {
  const info = await callHost('storage.switchSpace', { space: targetSpace });
  state.space = info.space;
  state.hostPaths.dataDir = info.dataDir;
  state.hostPaths.downloadDir = info.downloadDir;
  state.apiCache.clear();
  state.route = null;
  state.routeStack = [];
  await loadInitialState();
  notify();
}

export function getSourceSortPref(catKey = 'all') {
  const saved = state.settings.sourceSortPrefs?.[catKey] || {};
  return { mode: 'manual', abnormalBottom: false, ...saved };
}

export async function setSourceSortPref(catKey, patch) {
  const cur = state.settings.sourceSortPrefs || {};
  const next = {
    ...cur,
    [catKey]: { ...getSourceSortPref(catKey), ...patch }
  };
  await saveSettings({ sourceSortPrefs: next });
}

export function isSourcePinned(sourceId) {
  return Array.isArray(state.settings.pinnedSourceIds) && state.settings.pinnedSourceIds.includes(sourceId);
}

export async function togglePinSource(sourceId) {
  const cur = Array.isArray(state.settings.pinnedSourceIds) ? [...state.settings.pinnedSourceIds] : [];
  const idx = cur.indexOf(sourceId);
  let pinned = false;
  if (idx >= 0) cur.splice(idx, 1);
  else {
    cur.push(sourceId);
    pinned = true;
  }
  await saveSettings({ pinnedSourceIds: cur });
  return pinned;
}

export function isSourceAbnormal(s) {
  return s?.data?.lastCheck?.ok === false || s?.data?.enabled === false;
}

export function getSourceImportedAt(s) {
  const explicit = Number(s?.data?.importedAt || 0);
  if (explicit > 0) return explicit;
  const m = String(s?.id || '').match(/(\d{13})/);
  return m ? Number(m[1]) : 0;
}

export function sortSourcesList(list, catKey = 'all', manualOrderIds = null) {
  if (!Array.isArray(list) || list.length <= 1) return Array.isArray(list) ? [...list] : [];
  const pref = getSourceSortPref(catKey);
  const pinned = Array.isArray(state.settings.pinnedSourceIds) ? state.settings.pinnedSourceIds : [];
  const pinnedSet = new Set(pinned);
  const manual = Array.isArray(manualOrderIds) ? manualOrderIds : (Array.isArray(state.settings.allSourceOrder) ? state.settings.allSourceOrder : []);
  const manualIdx = new Map(manual.map((id, i) => [id, i]));
  const origIdx = new Map(list.map((s, i) => [s.id, i]));

  const cmp = (a, b) => {
    if (pref.mode === 'latency') {
      const la = a.data?.lastCheck?.ok ? (a.data.lastCheck.ms ?? 99999) : 99999;
      const lb = b.data?.lastCheck?.ok ? (b.data.lastCheck.ms ?? 99999) : 99999;
      if (la !== lb) return la - lb;
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
    }
    if (pref.mode === 'name') {
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
    }
    if (pref.mode === 'imported') {
      const diff = getSourceImportedAt(b) - getSourceImportedAt(a);
      if (diff !== 0) return diff;
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
    }
    const ia = manualIdx.has(a.id) ? manualIdx.get(a.id) : 100000 + (origIdx.get(a.id) ?? 0);
    const ib = manualIdx.has(b.id) ? manualIdx.get(b.id) : 100000 + (origIdx.get(b.id) ?? 0);
    return ia - ib;
  };

  const pinnedItems = list.filter(s => pinnedSet.has(s.id)).sort((a, b) => pinned.indexOf(a.id) - pinned.indexOf(b.id));
  const rest = list.filter(s => !pinnedSet.has(s.id));
  if (pref.abnormalBottom) {
    const normal = rest.filter(s => !isSourceAbnormal(s)).sort(cmp);
    const abnormal = rest.filter(s => isSourceAbnormal(s)).sort(cmp);
    return [...pinnedItems, ...normal, ...abnormal];
  }
  return [...pinnedItems, ...rest.sort(cmp)];
}

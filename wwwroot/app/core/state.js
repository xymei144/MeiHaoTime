import { callHost } from './bridge.js';

export const BUILD_INFO = {
  version: '1.0.0',
  build: '1',
  timestamp: '2026-12-22',
  revision: 'initial'
};

export const DEFAULT_SETTINGS = {
  themeMode: 'dark',        // dark | light | system
  themeColor: 'blue',       // blue | orange | obsidian | ocean | aurora | rainbow | purple
  posterDensity: 4,         // 3 | 4 | 5
  homeSourceId: 'tmdb',
  tmdbApiKey: '',
  tmdbProxy: '',
  tmdbPosterMirror: '',
  playerEngine: 'web',      // web | mpv | mpv_hw
  aspectMode: 'fit',        // fit | crop | stretch | pan
  playerVolume: 1.0,
  miniProgressBar: true,
  defaultSpeed: 1.0,
  skipIntroSec: 0,
  skipOutroSec: 0,
  autoNext: true,
  rememberProgress: true,
  geekOverlay: false,
  adFilterScope: 'off',     // off | vod | all
  videoBufferMb: 256,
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
  historyEnabled: true,
  apiCacheMinutes: 15,
  imageCacheMb: 256,
  downloadConcurrency: 4,   // 2 | 4 | 6
  httpProxy: '',
  navLayout: 'sidebar',     // sidebar | bottom
  uiStyle: 'glass',         // glass | pure
  windowSizeMode: 'auto',   // auto | remember | maximized | custom
  windowCustomWidth: 1440,
  windowCustomHeight: 860,
  secondSpacePass: '',
  blurSourceIds: [],
  sourceFolders: [],        // [{ id, name, icon, collapsed, sourceIds }]
  perShowSkip: {}           // { "src:id": { intro: 0, outro: 0 } }
};

export const THEME_COLORS = {
  blue: { accent: '#b4c5ff', text: '#0f172a', tint: 'rgba(180,197,255,0.18)', label: '经典蓝' },
  orange: { accent: '#ffb77c', text: '#241400', tint: 'rgba(255,183,124,0.18)', label: '暖橙' },
  obsidian: { accent: '#d0d5e0', text: '#111318', tint: 'rgba(208,213,224,0.18)', label: '曜黑' },
  ocean: { accent: '#7cd4ff', text: '#061d2b', tint: 'rgba(124,212,255,0.18)', label: '深海' },
  aurora: { accent: '#7ee8c4', text: '#042419', tint: 'rgba(126,232,196,0.18)', label: '极光' },
  rainbow: { accent: '#ff94c2', text: '#2b0918', tint: 'rgba(255,148,194,0.18)', label: '彩虹' },
  purple: { accent: '#d0bcff', text: '#1f1038', tint: 'rgba(208,188,255,0.18)', label: '霓虹紫' }
};

export const state = {
  tab: 'discover',
  favSegment: 'favorites',
  route: null,
  routeStack: [],
  space: 'primary',
  hostPaths: { dataDir: '', downloadDir: '', proxyBaseUrl: '' },
  settings: { ...DEFAULT_SETTINGS },
  sources: {
    js: [],
    vod: [],
    live: [],
    builtinEnabled: { zhuixin: true, podcasts: true, radio: true }
  },
  favorites: [],
  history: [],
  searchHistory: [],
  downloads: [],
  apiCache: new Map()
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
  state.route = route;
  notify();
}

export function replaceRoute(route) {
  state.route = route;
  notify();
}

export function popRoute() {
  state.route = state.routeStack.pop() || null;
  notify();
}

export function clearRoutes() {
  state.routeStack = [];
  state.route = null;
  notify();
}

export function applyThemeSettings() {
  const mode = state.settings.themeMode || 'dark';
  const isLight = mode === 'light' || (mode === 'system' && window.matchMedia?.('(prefers-color-scheme: light)').matches);
  const root = document.documentElement;
  if (isLight) {
    root.style.setProperty('--bg-canvas', '#f5f6fa');
    root.style.setProperty('--bg-surface', '#ffffff');
    root.style.setProperty('--bg-surface-2', '#eaedf4');
    root.style.setProperty('--text-primary', '#11141a');
    root.style.setProperty('--text-secondary', '#566070');
    root.style.setProperty('--border-subtle', 'rgba(0,0,0,0.08)');
  } else {
    root.style.setProperty('--bg-canvas', '#0d0f14');
    root.style.setProperty('--bg-surface', '#171a21');
    root.style.setProperty('--bg-surface-2', '#1f232d');
    root.style.setProperty('--text-primary', '#f2f4f8');
    root.style.setProperty('--text-secondary', '#9aa2b1');
    root.style.setProperty('--border-subtle', 'rgba(255,255,255,0.08)');
  }
  const palette = THEME_COLORS[state.settings.themeColor] || THEME_COLORS.blue;
  root.style.setProperty('--accent-primary', palette.accent);
  root.style.setProperty('--accent-primary-text', palette.text);
  root.style.setProperty('--accent-tint', palette.tint);

  const cols = Number(state.settings.posterDensity || 4);
  const minWidth = cols >= 5 ? '122px' : (cols === 3 ? '184px' : '144px');
  root.style.setProperty('--grid-min-card', minWidth);
  root.dataset.uiStyle = state.settings.uiStyle || 'glass';
  root.dataset.navLayout = state.settings.navLayout || 'sidebar';
}

export async function loadInitialState() {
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
    if (rawSources) state.sources = { ...state.sources, ...JSON.parse(rawSources) };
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

export async function toggleFavorite(item) {
  const key = `${item.sourceId}:${item.id}`;
  const idx = state.favorites.findIndex(f => `${f.sourceId}:${f.id}` === key);
  if (idx >= 0) state.favorites.splice(idx, 1);
  else state.favorites.unshift({ ...item, savedAt: Date.now() });
  await callHost('storage.set', { key: 'favorites', value: JSON.stringify(state.favorites) });
  notify();
  return idx < 0;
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

export async function switchSpace(targetSpace) {
  const info = await callHost('storage.switchSpace', { space: targetSpace });
  state.space = info.space;
  state.hostPaths.dataDir = info.dataDir;
  state.hostPaths.downloadDir = info.downloadDir;
  state.apiCache.clear();
  await loadInitialState();
  notify();
}

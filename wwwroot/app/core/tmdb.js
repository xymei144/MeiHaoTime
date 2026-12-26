import { callHost } from './bridge.js';
import { state } from './state.js';
import { cleanMediaTitle, scoreMatchCandidate } from './matcher.js';

const ARTWORK_CACHE_KEY = 'artwork_cache';
const ARTWORK_MAX_ITEMS = 2000;
const ARTWORK_HIT_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const ARTWORK_MISS_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const ARTWORK_DETAIL_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const artworkCache = new Map();
let artworkCacheLoaded = false;
let artworkSaveTimer = null;
const artworkInFlight = new Map();

function normalizeArtworkTitle(title = '') {
  return cleanMediaTitle(title)
    .toLowerCase()
    .replace(/[\s·:：\-_.,，。!！?？'"“”‘’()（）\[\]【】]+/g, '');
}

function makeArtworkKey(title = '', year = '') {
  const norm = normalizeArtworkTitle(title);
  if (!norm) return '';
  const y = String(year || '').trim().slice(0, 4);
  return y ? `${norm}|${y}` : norm;
}

function isArtworkEntryValid(entry, now = Date.now()) {
  if (!entry || !entry.ts) return false;
  if (entry.found) return (now - entry.ts) < ARTWORK_HIT_TTL_MS;
  if (entry.fallback) return (now - entry.ts) < ARTWORK_DETAIL_TTL_MS;
  return (now - entry.ts) < ARTWORK_MISS_TTL_MS;
}

export async function loadArtworkCache() {
  if (artworkCacheLoaded) return;
  artworkCacheLoaded = true;
  try {
    const raw = await callHost('storage.get', { key: ARTWORK_CACHE_KEY });
    if (!raw) return;
    const obj = JSON.parse(raw);
    const now = Date.now();
    for (const [k, v] of Object.entries(obj || {})) {
      if (isArtworkEntryValid(v, now)) {
        artworkCache.set(k, v);
      }
    }
  } catch { }
}

function scheduleSaveArtworkCache() {
  if (artworkSaveTimer) clearTimeout(artworkSaveTimer);
  artworkSaveTimer = setTimeout(async () => {
    try {
      const now = Date.now();
      const entries = [...artworkCache.entries()]
        .filter(([, v]) => isArtworkEntryValid(v, now))
        .sort((a, b) => (b[1]?.lastAccess || b[1]?.ts || 0) - (a[1]?.lastAccess || a[1]?.ts || 0))
        .slice(0, ARTWORK_MAX_ITEMS);
      const obj = {};
      for (const [k, v] of entries) {
        obj[k] = v;
      }
      await callHost('storage.set', { key: ARTWORK_CACHE_KEY, value: JSON.stringify(obj) });
    } catch { }
  }, 800);
}

export function getCachedArtwork(title = '', year = '') {
  const keyWithYear = makeArtworkKey(title, year);
  const keyNoYear = makeArtworkKey(title, '');
  if (!keyNoYear) return null;
  const now = Date.now();
  const candidates = keyWithYear && keyWithYear !== keyNoYear ? [keyWithYear, keyNoYear] : [keyNoYear];
  for (const k of candidates) {
    const entry = artworkCache.get(k);
    if (entry && isArtworkEntryValid(entry, now)) {
      entry.lastAccess = now;
      if (entry.customPoster || entry.customBackdrop) {
        return {
          ...entry,
          found: true,
          poster: entry.customPoster || entry.poster || '',
          backdrop: entry.customBackdrop || entry.backdrop || ''
        };
      }
      return entry;
    }
  }
  return null;
}

export async function setCustomArtwork(title = '', year = '', patch = {}) {
  await loadArtworkCache();
  const keyWithYear = makeArtworkKey(title, year);
  const keyNoYear = makeArtworkKey(title, '');
  const key = keyWithYear || keyNoYear;
  if (!key) return null;
  const now = Date.now();
  const prev = artworkCache.get(key) || (keyNoYear ? artworkCache.get(keyNoYear) : null) || {};
  let next;
  if (patch.clear) {
    const { customPoster, customBackdrop, ...rest } = prev;
    next = { ...rest, ts: rest.ts || now, lastAccess: now };
    if (!next.poster && !next.backdrop && !next.fallback) {
      artworkCache.delete(key);
      if (keyNoYear && keyNoYear !== key) artworkCache.delete(keyNoYear);
      scheduleSaveArtworkCache();
      return null;
    }
  } else {
    next = {
      ...prev,
      found: true,
      ts: prev.ts || now,
      lastAccess: now,
      customPoster: patch.customPoster !== undefined ? patch.customPoster : prev.customPoster,
      customBackdrop: patch.customBackdrop !== undefined ? patch.customBackdrop : prev.customBackdrop
    };
  }
  artworkCache.set(key, next);
  if (keyNoYear && keyNoYear !== key) artworkCache.set(keyNoYear, next);
  scheduleSaveArtworkCache();
  return getCachedArtwork(title, year);
}

export async function saveSourceFallbackArtwork(title = '', year = '', patch = {}) {
  await loadArtworkCache();
  const key = makeArtworkKey(title, year) || makeArtworkKey(title, '');
  if (!key) return;
  const now = Date.now();
  const prev = artworkCache.get(key);
  if (prev?.found && isArtworkEntryValid(prev, now)) return;
  artworkCache.set(key, {
    found: false,
    ts: now,
    lastAccess: now,
    fallback: {
      overview: patch.overview || prev?.fallback?.overview || '',
      rating: patch.rating || prev?.fallback?.rating || '',
      year: patch.year || prev?.fallback?.year || '',
      genres: patch.genres?.length ? patch.genres : (prev?.fallback?.genres || [])
    }
  });
  scheduleSaveArtworkCache();
}

export async function clearArtworkCache() {
  artworkCache.clear();
  artworkCacheLoaded = true;
  if (artworkSaveTimer) {
    clearTimeout(artworkSaveTimer);
    artworkSaveTimer = null;
  }
  try {
    await callHost('storage.set', { key: ARTWORK_CACHE_KEY, value: '{}' });
  } catch { }
}

export function getArtworkCacheCount() {
  const now = Date.now();
  let count = 0;
  for (const v of artworkCache.values()) {
    if (isArtworkEntryValid(v, now) && (v.found || v.fallback)) count++;
  }
  return count;
}

const MHT_TMDB_PRIMARY = 'https://tmdb.quswer.com';
const MHT_TMDB_GATEWAY = 'https://recommend.feifeiduck.com/tmdb';
const TMDB_OFFICIAL = 'https://api.themoviedb.org/3';
export const TMDB_IMG = 'https://image.tmdb.org/t/p';

export const TMDB_CATEGORIES = [
  { id: 'movie_popular', label: '热门电影', path: '/movie/popular', type: 'movie' },
  { id: 'tv_popular', label: '人气剧集', path: '/tv/popular', type: 'tv' },
  { id: 'movie_top', label: '高分电影', path: '/movie/top_rated', type: 'movie' },
  { id: 'zh_movie', label: '华语电影', path: '/discover/movie', params: { with_original_language: 'zh', sort_by: 'popularity.desc' }, type: 'movie' },
  { id: 'cn_tv', label: '国产剧集', path: '/discover/tv', params: { with_origin_country: 'CN', sort_by: 'popularity.desc' }, type: 'tv' },
  { id: 'kr_tv', label: '韩剧精选', path: '/discover/tv', params: { with_origin_country: 'KR', sort_by: 'popularity.desc' }, type: 'tv' },
  { id: 'jp_tv', label: '日剧精选', path: '/discover/tv', params: { with_origin_country: 'JP', sort_by: 'popularity.desc' }, type: 'tv' },
  { id: 'us_tv', label: '欧美剧集', path: '/discover/tv', params: { with_origin_country: 'US', sort_by: 'popularity.desc' }, type: 'tv' },
  { id: 'anim_movie', label: '动画电影', path: '/discover/movie', params: { with_genres: '16', sort_by: 'popularity.desc' }, type: 'movie' },
  { id: 'doc', label: '纪录片', path: '/discover/movie', params: { with_genres: '99', sort_by: 'popularity.desc' }, type: 'movie' },
  { id: 'action', label: '动作冒险', path: '/discover/movie', params: { with_genres: '28,12', sort_by: 'popularity.desc' }, type: 'movie' },
  { id: 'comedy', label: '轻松喜剧', path: '/discover/movie', params: { with_genres: '35', sort_by: 'popularity.desc' }, type: 'movie' }
];

const GENRE_MAP = {
  28: '动作', 12: '冒险', 16: '动画', 35: '喜剧', 80: '犯罪', 99: '纪录片',
  18: '剧情', 10751: '家庭', 14: '奇幻', 36: '历史', 27: '恐怖', 10402: '音乐',
  9648: '悬疑', 10749: '爱情', 878: '科幻', 53: '惊悚', 10752: '战争', 37: '西部'
};

const STATUS_ZH_MAP = {
  'Released': '已上映',
  'Returning Series': '连载中',
  'Ended': '已完结',
  'In Production': '制作中',
  'Post Production': '后期制作',
  'Planned': '企划中',
  'Canceled': '已取消',
  'Rumored': '传闻中'
};

const COUNTRY_ZH_MAP = {
  US: '美国', 'United States of America': '美国', 'United States': '美国',
  CN: '中国大陆', China: '中国大陆',
  HK: '中国香港', 'Hong Kong': '中国香港',
  TW: '中国台湾', Taiwan: '中国台湾',
  JP: '日本', Japan: '日本',
  KR: '韩国', 'South Korea': '韩国',
  GB: '英国', UK: '英国', 'United Kingdom': '英国',
  FR: '法国', France: '法国',
  DE: '德国', Germany: '德国',
  CA: '加拿大', Canada: '加拿大',
  AU: '澳大利亚', Australia: '澳大利亚',
  IN: '印度', India: '印度',
  TH: '泰国', Thailand: '泰国',
  IT: '意大利', Italy: '意大利',
  ES: '西班牙', Spain: '西班牙',
  RU: '俄罗斯', Russia: '俄罗斯',
  SE: '瑞典', Sweden: '瑞典',
  DK: '丹麦', Denmark: '丹麦',
  NZ: '新西兰', 'New Zealand': '新西兰'
};

export function tmdbImgUrl(path, size = 'w500') {
  if (!path) return '';
  if (path.startsWith('http')) return path;
  const mirror = (state.settings.tmdbPosterMirror || '').trim().replace(/\/$/, '');
  const base = mirror || TMDB_IMG;
  return `${base}/${size}${path}`;
}

export async function tmdbFetch(path, params = {}) {
  const key = (state.settings.tmdbApiKey || '').trim();
  const customProxy = (state.settings.tmdbProxy || '').trim().replace(/\/$/, '');
  const bases = customProxy
    ? [customProxy]
    : (key ? [TMDB_OFFICIAL] : [MHT_TMDB_PRIMARY, MHT_TMDB_GATEWAY]);

  const queryObj = { language: 'zh-CN', ...params };
  if (key) queryObj.api_key = key;
  const qs = new URLSearchParams(queryObj).toString();
  const cacheKey = `tmdb:${bases[0]}${path}?${qs}`;
  const ttlMs = (state.settings.apiCacheMinutes || 15) * 60000;
  const cached = state.apiCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < ttlMs) return cached.data;

  let lastStatus = 0;
  for (const base of bases) {
    const url = `${base}${path}?${qs}`;
    try {
      const res = await callHost('http.request', {
        url,
        method: 'GET',
        timeoutSec: 12,
        proxyUrl: state.settings.httpProxy || undefined
      });
      if (res && res.ok && res.body) {
        const data = JSON.parse(res.body);
        state.apiCache.set(cacheKey, { ts: Date.now(), data });
        return data;
      }
      lastStatus = res?.status || 0;
    } catch { }
  }
  throw new Error(`TMDB 请求失败 (${lastStatus})`);
}

export function mapTmdbCard(raw, forcedType) {
  const mediaType = forcedType || raw.media_type || (raw.first_air_date ? 'tv' : 'movie');
  const title = raw.title || raw.name || raw.original_title || raw.original_name || '未命名';
  const dateStr = raw.release_date || raw.first_air_date || '';
  const year = dateStr ? dateStr.slice(0, 4) : '';
  const typeLabel = mediaType === 'tv' ? '剧集' : '电影';
  const genres = (raw.genre_ids || []).slice(0, 2).map(id => GENRE_MAP[id]).filter(Boolean);

  return {
    id: String(raw.id),
    sourceId: 'tmdb',
    mediaType,
    title,
    subtitle: [year, typeLabel].filter(Boolean).join(' · '),
    year,
    rating: raw.vote_average ? Number(raw.vote_average).toFixed(1) : '',
    poster: raw.poster_path ? tmdbImgUrl(raw.poster_path, 'w780') : '',
    backdrop: raw.backdrop_path ? tmdbImgUrl(raw.backdrop_path, 'w1280') : '',
    overview: raw.overview || '',
    genres
  };
}

export async function loadTmdbDiscover() {
  const [trending, popularMovies, popularTv, topMovies] = await Promise.all([
    tmdbFetch('/trending/all/day'),
    tmdbFetch('/movie/popular'),
    tmdbFetch('/tv/popular'),
    tmdbFetch('/movie/top_rated')
  ]);

  const heroRaw = (trending.results || []).filter(x => x.backdrop_path).slice(0, 5);
  const heroItems = await Promise.all(heroRaw.map(async (item) => {
    const card = mapTmdbCard(item);
    try {
      const imgs = await tmdbFetch(`/${card.mediaType}/${card.id}/images`, { include_image_language: 'zh,en,null' });
      const logo = (imgs.logos || []).find(l => l.iso_639_1 === 'zh') || (imgs.logos || [])[0];
      if (logo?.file_path) card.logoUrl = tmdbImgUrl(logo.file_path, 'w500');
    } catch { }
    return card;
  }));

  return {
    heroType: 'backdrop',
    heroItems,
    categories: TMDB_CATEGORIES,
    rails: [
      { id: 'trending', title: '今日趋势', items: (trending.results || []).slice(0, 15).map(x => mapTmdbCard(x)) },
      { id: 'movie_popular', title: '热门电影', items: (popularMovies.results || []).slice(0, 15).map(x => mapTmdbCard(x, 'movie')) },
      { id: 'tv_popular', title: '人气剧集', items: (popularTv.results || []).slice(0, 15).map(x => mapTmdbCard(x, 'tv')) },
      { id: 'movie_top', title: '高分电影', items: (topMovies.results || []).slice(0, 15).map(x => mapTmdbCard(x, 'movie')) }
    ]
  };
}

export async function loadTmdbCategory(catId, page = 1) {
  const cat = TMDB_CATEGORIES.find(c => c.id === catId) || TMDB_CATEGORIES[0];
  const data = await tmdbFetch(cat.path, { ...(cat.params || {}), page });
  return {
    title: cat.label,
    items: (data.results || []).map(x => mapTmdbCard(x, cat.type)),
    page: data.page || 1,
    totalPages: data.total_pages || 1
  };
}

export async function loadTmdbDetail(mediaType, id) {
  let data;
  try {
    data = await tmdbFetch(`/${mediaType}/${id}`, {
      append_to_response: 'credits,recommendations,images,external_ids',
      include_image_language: 'zh,en,null'
    });
  } catch {
    data = await tmdbFetch(`/${mediaType}/${id}`);
    const [cred, imgs, recs] = await Promise.all([
      tmdbFetch(`/${mediaType}/${id}/credits`).catch(() => null),
      tmdbFetch(`/${mediaType}/${id}/images`, { include_image_language: 'zh,en,null' }).catch(() => null),
      tmdbFetch(`/${mediaType}/${id}/recommendations`).catch(() => null)
    ]);
    if (cred) data.credits = cred;
    if (imgs) data.images = imgs;
    if (recs) data.recommendations = recs;
  }

  const dateStr = data.release_date || data.first_air_date || '';
  const year = dateStr ? dateStr.slice(0, 4) : '';
  const runtime = data.runtime ? `${data.runtime} 分钟` : (data.episode_run_time?.[0] ? `${data.episode_run_time[0]} 分钟` : '');
  const genres = (data.genres || []).map(g => g.name).slice(0, 4);
  const typeLabel = mediaType === 'tv' ? '剧集' : '电影';

  const cast = (data.credits?.cast || []).slice(0, 16).map(c => ({
    name: c.name,
    role: c.character || '',
    avatar: c.profile_path ? tmdbImgUrl(c.profile_path, 'w300') : ''
  }));

  const directors = (data.credits?.crew || []).filter(c => c.job === 'Director').map(c => c.name);
  const creators = (data.created_by || []).map(c => c.name);
  const director = (directors.length > 0 ? directors : creators).slice(0, 3).join(' / ');

  const countries = [...new Set(
    (data.production_countries || [])
      .map(c => COUNTRY_ZH_MAP[c.iso_3166_1] || COUNTRY_ZH_MAP[c.name] || c.name || c.iso_3166_1)
      .filter(Boolean)
  )];
  if (countries.length === 0 && Array.isArray(data.origin_country)) {
    for (const oc of data.origin_country) {
      const mapped = COUNTRY_ZH_MAP[oc] || oc;
      if (mapped && !countries.includes(mapped)) countries.push(mapped);
    }
  }

  const posters = (data.images?.posters || []).slice(0, 18).map(i => tmdbImgUrl(i.file_path, 'w780'));
  const backdrops = (data.images?.backdrops || []).slice(0, 18).map(i => tmdbImgUrl(i.file_path, 'w1280'));
  const logos = (data.images?.logos || []).slice(0, 12).map(i => tmdbImgUrl(i.file_path, 'w500'));
  const zhLogo = (data.images?.logos || []).find(l => l.iso_639_1 === 'zh') || (data.images?.logos || [])[0];
  const logoUrl = zhLogo?.file_path ? tmdbImgUrl(zhLogo.file_path, 'w500') : '';

  const trailers = (data.videos?.results || [])
    .filter(v => v.site === 'YouTube' && v.key && (v.type === 'Trailer' || v.type === 'Teaser'))
    .slice(0, 5)
    .map(v => ({ name: v.name || '预告片', url: `https://www.youtube.com/watch?v=${v.key}` }));

  const baseRecs = (data.recommendations?.results || []).slice(0, 15).map(x => mapTmdbCard(x, mediaType));
  let seriesRecs = [];
  let collection = null;
  if (data.belongs_to_collection?.id) {
    try {
      const col = await tmdbFetch(`/collection/${data.belongs_to_collection.id}`);
      const sortedParts = [...(col.parts || [])].sort((a, b) => {
        const da = a.release_date || '9999-99-99';
        const db = b.release_date || '9999-99-99';
        return da.localeCompare(db);
      });
      if (sortedParts.length > 1) {
        collection = {
          name: col.name || data.belongs_to_collection.name || '系列合集',
          parts: sortedParts.map((p, idx) => ({
            ...mapTmdbCard(p, 'movie'),
            partIndex: idx + 1,
            isCurrent: String(p.id) === String(data.id)
          }))
        };
      }
      seriesRecs = sortedParts
        .filter(p => String(p.id) !== String(data.id))
        .map(p => mapTmdbCard(p, 'movie'));
    } catch { }
  }
  const titleText = data.title || data.name || '';
  if (seriesRecs.length === 0) {
    const baseName = titleText.replace(/\s*(?:第[一二三四五六七八九十0-9]+[部季]|\d+|[:：].*)$/i, '').trim();
    if (baseName && baseName.length >= 2 && baseName !== titleText) {
      try {
        const sHits = await searchTmdb(baseName);
        seriesRecs = sHits.filter(x => String(x.id) !== String(data.id) && x.title.includes(baseName)).slice(0, 6);
      } catch { }
    }
  }
  const seenRec = new Set([String(data.id), ...(collection ? collection.parts.map(p => String(p.id)) : [])]);
  const recommendations = [];
  for (const r of [...seriesRecs, ...baseRecs]) {
    if (!seenRec.has(String(r.id))) {
      seenRec.add(String(r.id));
      recommendations.push(r);
    }
  }

  return {
    id: String(data.id),
    sourceId: 'tmdb',
    mediaType,
    title: titleText,
    originalTitle: data.original_title || data.original_name || '',
    tagline: data.tagline || '',
    releaseDate: dateStr,
    runtime,
    status: STATUS_ZH_MAP[data.status] || data.status || '',
    countries,
    genres,
    director,
    logoUrl,
    seasonCount: data.number_of_seasons || 0,
    episodeCount: data.number_of_episodes || 0,
    externalUrl: `https://www.themoviedb.org/${mediaType}/${data.id}`,
    trailers,
    metaLine: [year, typeLabel, ...genres.slice(0, 3), runtime].filter(Boolean).join(' · '),
    rating: data.vote_average ? Number(data.vote_average).toFixed(1) : '',
    poster: data.poster_path ? tmdbImgUrl(data.poster_path, 'w780') : '',
    backdrop: data.backdrop_path ? tmdbImgUrl(data.backdrop_path, 'w1280') : '',
    overview: data.overview || '暂无简介',
    cast,
    collection,
    seasons: (data.seasons || []).filter(s => s.season_number >= 0).map(s => ({
      seasonNumber: s.season_number,
      name: s.name || `第 ${s.season_number} 季`,
      episodeCount: s.episode_count || 0
    })),
    artwork: { posters, backdrops, logos },
    recommendations: recommendations.slice(0, 18)
  };
}

export async function loadTmdbSeason(tvId, seasonNumber) {
  const data = await tmdbFetch(`/tv/${tvId}/season/${seasonNumber}`);
  return (data.episodes || []).map(ep => ({
    episodeNumber: ep.episode_number,
    name: ep.name || `第 ${ep.episode_number} 集`,
    airDate: ep.air_date || '',
    overview: ep.overview || '',
    still: ep.still_path ? tmdbImgUrl(ep.still_path, 'w780') : ''
  }));
}

export async function searchTmdb(query) {
  const data = await tmdbFetch('/search/multi', { query });
  return (data.results || [])
    .filter(x => x.media_type === 'movie' || x.media_type === 'tv')
    .map(x => mapTmdbCard(x));
}

export async function enrichArtworkByTitle(title = '', year = '') {
  await loadArtworkCache();
  const cached = getCachedArtwork(title, year);
  if (cached && cached.found) return cached;
  if (cached && !cached.found && !cached.fallback) return cached;

  const key = makeArtworkKey(title, year) || makeArtworkKey(title, '');
  if (!key) return { found: false };
  if (artworkInFlight.has(key)) return artworkInFlight.get(key);

  const task = (async () => {
    const now = Date.now();
    try {
      const query = cleanMediaTitle(title);
      if (!query) return { found: false };
      const candidates = await searchTmdb(query);
      let best = null;
      let bestScore = -1;
      for (const c of (candidates || []).slice(0, 6)) {
        const s = scoreMatchCandidate(query, year, c.title, c.year || '');
        if (s > bestScore) {
          bestScore = s;
          best = c;
        }
      }
      if (!best || bestScore < 40) {
        const miss = { found: false, ts: now, lastAccess: now, fallback: cached?.fallback || null };
        artworkCache.set(key, miss);
        scheduleSaveArtworkCache();
        return miss;
      }

      let backdrop = best.backdrop || '';
      let logoUrl = '';
      try {
        const imgs = await tmdbFetch(`/${best.mediaType}/${best.id}/images`, { include_image_language: 'zh,en,null' });
        const logo = (imgs?.logos || []).find(l => l.iso_639_1 === 'zh') || (imgs?.logos || [])[0];
        if (logo?.file_path) logoUrl = tmdbImgUrl(logo.file_path, 'w500');
        if (!backdrop && imgs?.backdrops?.[0]?.file_path) {
          backdrop = tmdbImgUrl(imgs.backdrops[0].file_path, 'w1280');
        }
      } catch { }

      const hit = {
        found: true,
        tmdbId: best.id,
        mediaType: best.mediaType,
        backdrop,
        poster: best.poster || '',
        logoUrl,
        rating: best.rating || '',
        year: best.year || '',
        genres: best.genres || [],
        overview: best.overview || '',
        ts: now,
        lastAccess: now
      };
      artworkCache.set(key, hit);
      const noYearKey = makeArtworkKey(title, '');
      if (noYearKey && noYearKey !== key && !artworkCache.has(noYearKey)) {
        artworkCache.set(noYearKey, hit);
      }
      scheduleSaveArtworkCache();
      return hit;
    } catch {
      return cached || { found: false };
    } finally {
      artworkInFlight.delete(key);
    }
  })();

  artworkInFlight.set(key, task);
  return task;
}

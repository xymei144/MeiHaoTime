import { callHost } from './bridge.js';
import { state } from './state.js';
import { logDiag } from './diagnostics.js';

const MATCH_STORE_KEY = 'mht_danmaku_matches_v2';
const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BILI_HEADERS = {
  'User-Agent': BILI_UA,
  'Referer': 'https://www.bilibili.com/'
};

let biliCookieCache = '';
let biliCookieExpireAt = 0;
let biliCookieInflight = null;
const seasonCache = new Map(); // cleanTitle -> { ts, hits: [...] }

export function getSavedDanmakuMatch(workKey) {
  try {
    const map = JSON.parse(localStorage.getItem(MATCH_STORE_KEY) || '{}');
    return map[workKey] || null;
  } catch {
    return null;
  }
}

export function saveDanmakuMatch(workKey, matchObj) {
  try {
    const map = JSON.parse(localStorage.getItem(MATCH_STORE_KEY) || '{}');
    if (matchObj) map[workKey] = matchObj;
    else delete map[workKey];
    localStorage.setItem(MATCH_STORE_KEY, JSON.stringify(map));
  } catch { }
}

function getBlockWords() {
  return String(state.settings.danmakuBlockKeywords || '')
    .split(/[,，]/)
    .map(w => w.trim().toLowerCase())
    .filter(Boolean);
}

function filterAndSortDanmaku(list) {
  const blockWords = getBlockWords();
  return (Array.isArray(list) ? list : [])
    .map(item => ({
      time: Number(item.time || 0),
      text: String(item.text || '').trim(),
      color: String(item.color || '#ffffff')
    }))
    .filter(c => {
      if (!c.text || !Number.isFinite(c.time)) return false;
      if (blockWords.length === 0) return true;
      const lower = c.text.toLowerCase();
      return !blockWords.some(w => lower.includes(w));
    })
    .sort((a, b) => a.time - b.time);
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function parseBiliXml(xmlText) {
  const out = [];
  const re = /<d\s+p="([^"]+)"[^>]*>([\s\S]*?)<\/d>/gi;
  let m;
  while ((m = re.exec(String(xmlText || ''))) !== null) {
    const parts = m[1].split(',');
    const time = Number(parts[0] || 0);
    const colorInt = Number(parts[3] || 16777215);
    const color = '#' + (colorInt & 0xffffff).toString(16).padStart(6, '0');
    const text = decodeXmlEntities(m[2]).replace(/\r?\n/g, ' ').trim();
    if (text) out.push({ time, text, color });
  }
  return filterAndSortDanmaku(out);
}

function parseDPlayerJson(data) {
  const arr = Array.isArray(data?.data) ? data.data : (Array.isArray(data) ? data : []);
  const out = arr.map(row => {
    if (Array.isArray(row)) {
      const colorVal = row[2];
      const color = typeof colorVal === 'string' && colorVal.startsWith('#')
        ? colorVal
        : '#' + (Number(colorVal || 16777215) & 0xffffff).toString(16).padStart(6, '0');
      return { time: Number(row[0] || 0), color, text: String(row[4] ?? row[3] ?? '') };
    }
    if (row && typeof row === 'object') {
      return {
        time: Number(row.time ?? row.timeMs / 1000 ?? 0),
        color: row.color || '#ffffff',
        text: String(row.text || row.m || row.content || '')
      };
    }
    return null;
  }).filter(Boolean);
  return filterAndSortDanmaku(out);
}

export async function fetchNativeDanmaku(spec) {
  if (!spec || typeof spec !== 'object') return [];
  if (Array.isArray(spec.items) && spec.items.length > 0) {
    return filterAndSortDanmaku(spec.items);
  }
  if (!spec.url) return [];
  const res = await callHost('http.request', {
    url: spec.url,
    method: 'GET',
    headers: spec.headers || {},
    timeoutSec: 8,
    skipAntiBot: true
  });
  if (!res?.ok || !res.body) return [];
  const body = String(res.body).trim();
  if (body.startsWith('<')) return parseBiliXml(body);
  try {
    const json = JSON.parse(body);
    return parseDPlayerJson(json);
  } catch {
    return [];
  }
}

function cleanBiliTitle(title) {
  return String(title || '')
    .replace(/<[^>]+>/g, '')
    .replace(/【.*?】|\[.*?\]|\(.*?\)|（.*?）/g, ' ')
    .replace(/\b(4K|2160P|1080P|720P|HD|BD|MP4|TS)\b/gi, ' ')
    .replace(/(第[一二三四五六七八九十\d]+季|全\d+集|更新至.*|完结|国语版?|粤语版?|中字|高清版?|重制版?)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractEpisodeNumber(epTitle) {
  const s = String(epTitle || '').trim();
  const m = s.match(/(?:第\s*0*(\d+)\s*[集话期章节回]|(?:EP?|E)\s*0*(\d+)|^0*(\d+)$)/i);
  if (m) return Number(m[1] || m[2] || m[3] || 0);
  const numOnly = s.match(/\d+/);
  return numOnly ? Number(numOnly[0]) : 0;
}

function scoreAnimeTitle(target, candidate) {
  const a = cleanBiliTitle(target).toLowerCase();
  const bRaw = String(candidate || '').replace(/<[^>]+>/g, '').trim();
  const b = cleanBiliTitle(bRaw).toLowerCase();
  if (!a || !b) return 0;
  let score = 0;
  if (a === b) score = 100;
  else if (b.startsWith(a) || a.startsWith(b)) score = 88 - Math.min(20, Math.abs(b.length - a.length));
  else if (b.includes(a) || a.includes(b)) score = 74 - Math.min(20, Math.abs(b.length - a.length));
  else score = 30;

  const penalties = ['动态漫', '中配', '粤配', '预告', '花絮', '特别篇', '番外', '剪辑', '解说', '总集篇'];
  for (const p of penalties) {
    if (!target.includes(p) && bRaw.includes(p)) score -= 28;
  }
  return score;
}

function parseDurationSec(durStr) {
  const parts = String(durStr || '').split(':').map(Number);
  if (parts.some(n => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

async function ensureBiliCookie(forceRefresh = false) {
  if (!forceRefresh && biliCookieCache && Date.now() < biliCookieExpireAt) {
    return biliCookieCache;
  }
  if (!forceRefresh && biliCookieInflight) return biliCookieInflight;
  biliCookieInflight = (async () => {
    try {
      const res = await callHost('http.request', {
        url: 'https://api.bilibili.com/x/frontend/finger/spi',
        method: 'GET',
        headers: { 'User-Agent': BILI_UA },
        timeoutSec: 6,
        skipAntiBot: true
      });
      if (res?.ok && res.body) {
        const j = JSON.parse(res.body);
        const b3 = j?.data?.b_3 || '';
        const b4 = j?.data?.b_4 || '';
        if (b3) {
          biliCookieCache = b4 ? `buvid3=${b3}; buvid4=${b4}` : `buvid3=${b3}`;
          biliCookieExpireAt = Date.now() + 30 * 60 * 1000;
          return biliCookieCache;
        }
      }
    } catch { }
    return '';
  })();
  try {
    return await biliCookieInflight;
  } finally {
    biliCookieInflight = null;
  }
}

async function fetchBiliJson(url, retryOnRisk = true) {
  const cookie = await ensureBiliCookie(false);
  const headers = cookie ? { ...BILI_HEADERS, Cookie: cookie } : { ...BILI_HEADERS };
  const res = await callHost('http.request', {
    url,
    method: 'GET',
    headers,
    timeoutSec: 8,
    skipAntiBot: true
  });
  if (!res?.ok || !res.body) return null;
  try {
    const json = JSON.parse(res.body);
    if (json && json.code === -412 && retryOnRisk) {
      await ensureBiliCookie(true);
      return await fetchBiliJson(url, false);
    }
    return json;
  } catch {
    return null;
  }
}

function rankSeasonEpisodes(items, targetNum) {
  return [...items]
    .map(it => {
      let s = it._baseScore || 0;
      if (targetNum > 0 && it._epNum === targetNum) s += 200;
      else if (targetNum > 0 && it._epNum > 0) s -= Math.min(40, Math.abs(it._epNum - targetNum));
      if (!it._isPreview) s += 30;
      return { ...it, _rank: s };
    })
    .sort((a, b) => b._rank - a._rank)
    .map(({ _baseScore, _epNum, _isPreview, _rank, ...rest }) => rest);
}

async function searchBilibiliEpisodes(animeTitle, epTitle = '') {
  const kw = cleanBiliTitle(animeTitle) || String(animeTitle || '').trim();
  if (!kw) return [];
  const targetNum = extractEpisodeNumber(epTitle);
  const cacheKey = kw.toLowerCase();
  const cached = seasonCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1000 && cached.items.length > 0) {
    return rankSeasonEpisodes(cached.items, targetNum);
  }

  const [bangumiJson, ftJson] = await Promise.all([
    fetchBiliJson(`https://api.bilibili.com/x/web-interface/search/type?search_type=media_bangumi&keyword=${encodeURIComponent(kw)}`),
    fetchBiliJson(`https://api.bilibili.com/x/web-interface/search/type?search_type=media_ft&keyword=${encodeURIComponent(kw)}`)
  ]);

  const seasonCandidates = [];
  for (const list of [bangumiJson?.data?.result || [], ftJson?.data?.result || []]) {
    for (const item of list) {
      if (!item?.season_id) continue;
      const cleanName = String(item.title || '').replace(/<[^>]+>/g, '').trim();
      seasonCandidates.push({
        seasonId: item.season_id,
        title: cleanName,
        score: scoreAnimeTitle(animeTitle, cleanName)
      });
    }
  }
  seasonCandidates.sort((a, b) => b.score - a.score);

  const collected = [];
  for (const cand of seasonCandidates.slice(0, 3)) {
    const seasonJson = await fetchBiliJson(`https://api.bilibili.com/pgc/view/web/season?season_id=${cand.seasonId}`);
    const eps = seasonJson?.result?.episodes || [];
    for (const ep of eps) {
      if (!ep?.cid) continue;
      const epRawTitle = String(ep.title || '').trim();
      const epLong = String(ep.long_title || '').trim();
      const isPreview = /预告|PV|花絮/i.test(`${ep.badge || ''} ${epRawTitle} ${epLong}`);
      const epNum = Number(epRawTitle) || extractEpisodeNumber(`${epRawTitle} ${epLong}`);
      collected.push({
        episodeId: `bili:${ep.cid}`,
        animeTitle: cand.title || seasonJson?.result?.season_title || kw,
        episodeTitle: [epRawTitle ? (/^\d+$/.test(epRawTitle) ? `第${epRawTitle}集` : epRawTitle) : '', epLong].filter(Boolean).join(' · ') || `CID ${ep.cid}`,
        _baseScore: cand.score,
        _epNum: Number.isFinite(epNum) ? epNum : 0,
        _isPreview: isPreview
      });
    }
    if (collected.length > 0 && cand.score >= 85) break;
  }

  if (collected.length === 0) {
    const vJson = await fetchBiliJson(
      `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(kw)}`
    );
    const vList = (vJson?.data?.result || [])
      .filter(v => v?.bvid && parseDurationSec(v.duration) >= 300)
      .sort((a, b) => Number(b.danmaku || b.video_review || 0) - Number(a.danmaku || a.video_review || 0));

    for (const v of vList.slice(0, 4)) {
      const cleanName = String(v.title || '').replace(/<[^>]+>/g, '').trim();
      const pgJson = await fetchBiliJson(`https://api.bilibili.com/x/player/pagelist?bvid=${encodeURIComponent(v.bvid)}`);
      const pages = pgJson?.data || [];
      for (const p of pages.slice(0, 40)) {
        if (!p?.cid) continue;
        collected.push({
          episodeId: `bili:${p.cid}`,
          animeTitle: cleanName || kw,
          episodeTitle: p.part || `P${p.page}`,
          _baseScore: scoreAnimeTitle(animeTitle, cleanName),
          _epNum: Number(p.page || 0),
          _isPreview: false
        });
      }
    }
  }

  if (collected.length > 0) {
    seasonCache.set(cacheKey, { ts: Date.now(), items: collected });
  }
  return rankSeasonEpisodes(collected, targetNum);
}

async function fetchBilibiliComments(cid) {
  if (!cid) return [];
  const res = await callHost('http.request', {
    url: `https://comment.bilibili.com/${encodeURIComponent(cid)}.xml`,
    method: 'GET',
    headers: BILI_HEADERS,
    timeoutSec: 8,
    skipAntiBot: true
  });
  if (!res?.ok || !res.body) return [];
  return parseBiliXml(res.body);
}

export async function searchDandanEpisodes(animeTitle, epTitle = '') {
  const base = (state.settings.danmakuApi || '').trim().replace(/\/$/, '');
  if (!base) {
    return await searchBilibiliEpisodes(animeTitle, epTitle);
  }

  const cleanTitle = String(animeTitle || '').replace(/【.*?】|\[.*?\]/g, '').trim();
  const url = `${base}/api/v2/search/episodes?anime=${encodeURIComponent(cleanTitle)}${epTitle ? '&episode=' + encodeURIComponent(epTitle) : ''}`;
  const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 8, skipAntiBot: true });
  if (!res?.ok) throw new Error(`弹幕服务拒绝或失败 (HTTP ${res?.status || 0})`);

  const data = JSON.parse(res.body);
  const results = [];
  for (const anime of data.animes || []) {
    for (const ep of anime.episodes || []) {
      results.push({
        episodeId: ep.episodeId,
        animeTitle: anime.animeTitle,
        episodeTitle: ep.episodeTitle
      });
    }
  }
  return results;
}

export async function fetchDandanComments(episodeId) {
  if (!episodeId) return [];
  if (String(episodeId).startsWith('bili:')) {
    return await fetchBilibiliComments(String(episodeId).slice(5));
  }

  const base = (state.settings.danmakuApi || '').trim().replace(/\/$/, '');
  if (!base) return [];

  const url = `${base}/api/v2/comment/${episodeId}?withRelated=true`;
  const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 8, skipAntiBot: true });
  if (!res?.ok) {
    logDiag('warn', 'danmaku', `拉取弹幕失败 HTTP ${res?.status || 0}`);
    return [];
  }
  const data = JSON.parse(res.body);
  const parsed = (data.comments || []).map(c => {
    const parts = String(c.p || '').split(',');
    const time = Number(parts[0] || 0);
    const colorInt = Number(parts[2] || 16777215);
    const hexColor = '#' + (colorInt & 0xffffff).toString(16).padStart(6, '0');
    return { time, text: String(c.m || ''), color: hexColor };
  });
  return filterAndSortDanmaku(parsed);
}

import { callHost } from './bridge.js';
import { state } from './state.js';
import { logDiag } from './diagnostics.js';

const MATCH_STORE_KEY = 'mht_danmaku_matches';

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

export async function searchDandanEpisodes(animeTitle, epTitle = '') {
  const base = (state.settings.danmakuApi || '').trim().replace(/\/$/, '');
  if (!base) throw new Error('请先在设置中配置弹幕服务');

  const cleanTitle = String(animeTitle || '').replace(/【.*?】|\[.*?\]/g, '').trim();
  const url = `${base}/api/v2/search/episodes?anime=${encodeURIComponent(cleanTitle)}${epTitle ? '&episode=' + encodeURIComponent(epTitle) : ''}`;
  const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 12 });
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
  const base = (state.settings.danmakuApi || '').trim().replace(/\/$/, '');
  if (!base || !episodeId) return [];

  const url = `${base}/api/v2/comment/${episodeId}?withRelated=true`;
  const res = await callHost('http.request', { url, method: 'GET', timeoutSec: 15 });
  if (!res?.ok) {
    logDiag('warn', 'danmaku', `拉取弹幕失败 HTTP ${res?.status || 0}`);
    return [];
  }
  const data = JSON.parse(res.body);
  const blockWords = String(state.settings.danmakuBlockKeywords || '')
    .split(/[,，]/)
    .map(w => w.trim().toLowerCase())
    .filter(Boolean);

  return (data.comments || []).map(c => {
    // Dandanplay format: p = "time,mode,color,uid", m = "text"
    const parts = String(c.p || '').split(',');
    const time = Number(parts[0] || 0);
    const colorInt = Number(parts[2] || 16777215);
    const hexColor = '#' + (colorInt & 0xffffff).toString(16).padStart(6, '0');
    return {
      time,
      text: String(c.m || ''),
      color: hexColor
    };
  }).filter(c => {
    if (!c.text) return false;
    const lower = c.text.toLowerCase();
    return !blockWords.some(w => lower.includes(w));
  }).sort((a, b) => a.time - b.time);
}

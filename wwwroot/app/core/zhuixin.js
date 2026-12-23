import { callHost } from './bridge.js';
import { tmdbFetch, mapTmdbCard } from './tmdb.js';

export const ZHUIXIN_CATEGORIES = [
  { id: 'all', label: '全部' },
  { id: 'coming', label: '大陆即将上映' },
  { id: 'hot', label: '热播' },
  { id: 'cn_hot', label: '华语热门' },
  { id: 'anime_today', label: '今日番剧' },
  { id: 'anime_tomorrow', label: '明日番剧' },
  { id: 'guoman', label: '热门国漫' },
  { id: 'season_anime', label: '本季新番' }
];

export async function loadZhuixinDiscover() {
  const [calendarRes, upcomingRes, hotRes, cnRes] = await Promise.all([
    callHost('http.request', { url: 'https://api.bgm.tv/calendar', method: 'GET', headers: { 'User-Agent': 'MeiHaoTime/1.0.0' } }).catch(() => null),
    tmdbFetch('/movie/upcoming', { region: 'CN' }).catch(() => ({ results: [] })),
    tmdbFetch('/trending/all/week').catch(() => ({ results: [] })),
    tmdbFetch('/discover/tv', { with_origin_country: 'CN', sort_by: 'popularity.desc' }).catch(() => ({ results: [] }))
  ]);

  let calendar = [];
  if (calendarRes?.ok) {
    try { calendar = JSON.parse(calendarRes.body); } catch { }
  }

  const dayIdx = new Date().getDay() === 0 ? 6 : new Date().getDay() - 1;
  const todayItems = (calendar[dayIdx]?.items || []).map(mapBgmCard);
  const tomorrowItems = (calendar[(dayIdx + 1) % 7]?.items || []).map(mapBgmCard);
  const allAnime = calendar.flatMap(d => (d.items || []).map(mapBgmCard));

  const comingItems = (upcomingRes.results || []).slice(0, 15).map(x => mapTmdbCard(x, 'movie'));
  const hotItems = (hotRes.results || []).slice(0, 15).map(x => mapTmdbCard(x));
  const cnItems = (cnRes.results || []).slice(0, 15).map(x => mapTmdbCard(x, 'tv'));

  return {
    heroType: 'fanned',
    heroItems: [...hotItems, ...allAnime].filter(x => x.poster).slice(0, 6),
    categories: ZHUIXIN_CATEGORIES,
    rails: [
      { id: 'hot', title: '热播', items: hotItems },
      { id: 'cn_hot', title: '华语热门', items: cnItems },
      { id: 'coming', title: '大陆即将上映', items: comingItems },
      { id: 'anime_today', title: '今日番剧', items: todayItems },
      { id: 'anime_tomorrow', title: '明日番剧', items: tomorrowItems },
      { id: 'season_anime', title: '本季新番', items: allAnime.slice(0, 18) }
    ]
  };
}

export async function loadZhuixinCategory(catId) {
  const data = await loadZhuixinDiscover();
  if (catId === 'all') return data.rails.flatMap(r => r.items);
  if (catId === 'guoman') {
    const res = await tmdbFetch('/discover/tv', { with_origin_country: 'CN', with_genres: '16', sort_by: 'popularity.desc' }).catch(() => ({ results: [] }));
    return (res.results || []).map(x => mapTmdbCard(x, 'tv'));
  }
  return data.rails.find(r => r.id === catId)?.items || [];
}

export async function loadZhuixinDetail(id) {
  const res = await callHost('http.request', {
    url: `https://api.bgm.tv/v0/subjects/${id}`,
    method: 'GET',
    headers: { 'User-Agent': 'MeiHaoTime/1.0.0' }
  });
  if (!res?.ok) return null;
  const s = JSON.parse(res.body);
  return {
    title: s.name_cn || s.name,
    overview: s.summary || '暂无简介',
    poster: s.images?.large || s.images?.common || '',
    rating: s.rating?.score ? Number(s.rating.score).toFixed(1) : '',
    metaLine: [s.date?.slice(0, 4), '番剧', ...(s.tags || []).slice(0, 2).map(t => t.name)].filter(Boolean).join(' · ')
  };
}

function mapBgmCard(item) {
  return {
    id: String(item.id),
    sourceId: 'zhuixin',
    mediaType: 'tv',
    title: item.name_cn || item.name || '未命名',
    subtitle: item.air_date ? `${item.air_date} · 番剧` : '番剧',
    rating: item.rating?.score ? Number(item.rating.score).toFixed(1) : '',
    poster: item.images?.large || item.images?.common || '',
    backdrop: item.images?.large || '',
    overview: item.summary || ''
  };
}

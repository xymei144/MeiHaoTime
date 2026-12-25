import { callHost, showToast } from './bridge.js';
import { state } from './state.js';

const xmltvCache = new Map();

export function parseM3u(text, sourceId = 'live') {
  const trimmed = String(text || '').trim();
  if (!trimmed.includes('#EXTINF:') && (/#genre#/i.test(trimmed) || /^[^,\n]+,https?:\/\//m.test(trimmed))) {
    return parseTxtLive(trimmed, sourceId);
  }

  const lines = trimmed.replace(/\r\n/g, '\n').split('\n');
  let embeddedEpgUrl = '';
  const rawChannels = [];
  let current = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTM3U')) {
      embeddedEpgUrl = matchAttr(line, 'x-tvg-url') || matchAttr(line, 'url-tvg') || '';
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const nameIdx = line.lastIndexOf(',');
      const title = nameIdx >= 0 ? line.slice(nameIdx + 1).trim() : '未命名频道';
      const logo = matchAttr(line, 'tvg-logo');
      const group = matchAttr(line, 'group-title') || '默认分组';
      const epgId = matchAttr(line, 'tvg-id') || matchAttr(line, 'tvg-name') || title;
      current = { title, logo, group, epgId };
    } else if (!line.startsWith('#')) {
      const ch = current || { title: '直播频道', logo: '', group: '默认分组', epgId: '' };
      rawChannels.push({ title: ch.title, logo: ch.logo, group: ch.group, epgId: ch.epgId, url: line, epgUrl: embeddedEpgUrl });
      current = null;
    }
  }
  return mergeLiveChannels(rawChannels, sourceId);
}

export function parseTxtLive(text, sourceId = 'live') {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  let group = '默认分组';
  const rawChannels = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(',');
    if (parts.length < 2) continue;
    if (parts[1].trim() === '#genre#') {
      group = parts[0].trim() || '默认分组';
      continue;
    }
    const title = parts[0].trim();
    const url = parts.slice(1).join(',').trim();
    if (/^https?:\/\//i.test(url)) {
      rawChannels.push({ title, logo: '', group, epgId: title, url, epgUrl: '' });
    }
  }
  return mergeLiveChannels(rawChannels, sourceId);
}

function mergeLiveChannels(rawChannels, sourceId) {
  const map = new Map();
  for (const ch of rawChannels) {
    const key = `${ch.group}::${ch.title.trim().toLowerCase()}`;
    if (!map.has(key)) {
      map.set(key, {
        id: `${sourceId}_${map.size}`,
        sourceId,
        mediaType: 'live',
        isLive: true,
        title: ch.title,
        subtitle: ch.group,
        group: ch.group,
        poster: ch.logo,
        epgId: ch.epgId,
        epgUrl: ch.epgUrl || '',
        url: ch.url,
        lines: [{ label: '线路 1', url: ch.url, latencyMs: null }]
      });
    } else {
      const existing = map.get(key);
      if (!existing.lines.some(l => l.url === ch.url)) {
        existing.lines.push({ label: `线路 ${existing.lines.length + 1}`, url: ch.url, latencyMs: null });
      }
      if (!existing.poster && ch.logo) existing.poster = ch.logo;
    }
  }
  return [...map.values()];
}

export function parseXtreamUrl(rawUrl) {
  const u = new URL(rawUrl.trim());
  return {
    server: `${u.protocol}//${u.host}`,
    username: u.searchParams.get('username') || '',
    password: u.searchParams.get('password') || ''
  };
}

export async function loadXtreamChannels(liveSrc) {
  const { server, username, password } = liveSrc.xtream || parseXtreamUrl(liveSrc.url);
  const base = `${server}/player_api.php?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  const [catsRes, streamsRes] = await Promise.all([
    callHost('http.request', { url: `${base}&action=get_live_categories`, method: 'GET' }),
    callHost('http.request', { url: `${base}&action=get_live_streams`, method: 'GET' })
  ]);
  const cats = catsRes?.ok ? JSON.parse(catsRes.body) : [];
  const catMap = new Map(cats.map(c => [String(c.category_id), c.category_name]));
  const streams = streamsRes?.ok ? JSON.parse(streamsRes.body) : [];

  const rawChannels = streams.map(s => ({
    title: s.name || '未命名频道',
    logo: s.stream_icon || '',
    group: catMap.get(String(s.category_id)) || 'Xtream 直播',
    epgId: s.epg_channel_id || s.name || '',
    url: `${server}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${s.stream_id}.ts`,
    epgUrl: `${server}/xmltv.php?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`
  }));
  return mergeLiveChannels(rawChannels, liveSrc.id);
}

function matchAttr(line, attr) {
  const re = new RegExp(`${attr}="([^"]*)"`, 'i');
  const m = line.match(re);
  return m ? m[1] : '';
}

export async function loadLiveSource(liveSrc) {
  if (liveSrc.xtream || /get\.php\?.*username=/i.test(liveSrc.url || '')) {
    return loadXtreamChannels(liveSrc);
  }
  let content = liveSrc.content || '';
  if (!content && liveSrc.url) {
    const res = await callHost('http.request', { url: liveSrc.url, method: 'GET', proxyUrl: state.settings.httpProxy || undefined });
    if (res?.ok) content = res.body;
  }
  return parseM3u(content, liveSrc.id);
}

export async function testLineLatency(url) {
  const t0 = performance.now();
  try {
    const res = await callHost('http.request', { url, method: 'HEAD', timeoutSec: 5 });
    const ms = Math.round(performance.now() - t0);
    return res?.ok ? ms : -1;
  } catch {
    return -1;
  }
}

export async function loadXmltvProgrammes(epgUrl, channelTitle, epgId) {
  const targetUrl = (epgUrl || state.settings.globalEpgUrl || '').trim();
  if (!targetUrl) return [];

  let docText = xmltvCache.get(targetUrl);
  if (!docText) {
    const res = await callHost('http.request', { url: targetUrl, method: 'GET', timeoutSec: 20 });
    if (!res?.ok) return [];
    docText = res.body;
    xmltvCache.set(targetUrl, docText);
  }

  const doc = new DOMParser().parseFromString(docText, 'text/xml');
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, '');
  const targets = new Set([norm(epgId), norm(channelTitle)].filter(Boolean));

  const matchedIds = new Set([...targets]);
  doc.querySelectorAll('channel').forEach(ch => {
    const id = ch.getAttribute('id') || '';
    const dns = [...ch.querySelectorAll('display-name')].map(n => norm(n.textContent));
    if (targets.has(norm(id)) || dns.some(d => targets.has(d))) {
      matchedIds.add(norm(id));
    }
  });

  const out = [];
  doc.querySelectorAll('programme').forEach((p, idx) => {
    const chAttr = norm(p.getAttribute('channel'));
    if (!matchedIds.has(chAttr)) return;
    const start = parseXmltvTime(p.getAttribute('start') || '');
    const stop = parseXmltvTime(p.getAttribute('stop') || '');
    if (!start || !stop || stop <= start) return;
    out.push({
      id: `xml_${idx}_${start}`,
      title: p.querySelector('title')?.textContent || '节目',
      startTime: start,
      endTime: stop,
      catchup: false
    });
  });
  return out.sort((a, b) => a.startTime - b.startTime);
}

function parseXmltvTime(str) {
  const m = String(str).match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!m) return 0;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Math.floor(d.getTime() / 1000);
}

export function groupProgrammesByDate(items = []) {
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const groups = new Map();

  for (const p of items) {
    const d = new Date((p.startTime || 0) * 1000);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!groups.has(key)) {
      const isToday = key === todayStr;
      groups.set(key, {
        dateKey: key,
        label: isToday ? `今天 (${key.slice(5)})` : key.slice(5),
        isToday,
        items: []
      });
    }
    groups.get(key).items.push(p);
  }
  return [...groups.values()];
}

const REMINDER_KEY = 'mht_epg_reminders';
export function getReminders() {
  try { return JSON.parse(localStorage.getItem(REMINDER_KEY) || '[]'); } catch { return []; }
}

export function toggleReminder(channelTitle, prog) {
  const list = getReminders();
  const id = `${channelTitle}_${prog.id}`;
  const idx = list.findIndex(r => r.id === id);
  if (idx >= 0) {
    list.splice(idx, 1);
    localStorage.setItem(REMINDER_KEY, JSON.stringify(list));
    showToast(`已取消预约：${prog.title}`);
    return false;
  }
  if (list.length >= 50) {
    showToast('最多可同时预约 50 档节目');
    return false;
  }
  list.push({ id, channelTitle, title: prog.title, startTime: prog.startTime });
  localStorage.setItem(REMINDER_KEY, JSON.stringify(list));
  showToast(`已预约节目提醒：${prog.title}`);
  return true;
}

export function startReminderWatcher() {
  setInterval(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    const list = getReminders();
    const remain = [];
    let changed = false;
    for (const r of list) {
      if (r.startTime <= nowSec && nowSec - r.startTime < 120) {
        showToast(`节目即将开始：${r.channelTitle} · ${r.title}`, 5000);
        changed = true;
      } else if (r.startTime > nowSec) {
        remain.push(r);
      } else {
        changed = true;
      }
    }
    if (changed) localStorage.setItem(REMINDER_KEY, JSON.stringify(remain));
  }, 30000);
}

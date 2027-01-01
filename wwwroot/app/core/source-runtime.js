import { callHost, onHostEvent } from './bridge.js';
import { state, saveSources } from './state.js';
import { resolveProxyUrlForSource } from './proxy-parser.js';
import { tmdbFetch } from './tmdb.js';
import { logDiag, formatSourceError } from './diagnostics.js';

const sandboxes = new Map(); // sourceId -> { iframe, readyPromise, meta, isNativeSource, pendingInvokes }
const resolvedBaseUrlCache = new Map(); // sourceId -> origin
let invokeSeq = 1;

function extractBaseUrlFromPlainText(text) {
  if (!text || typeof text !== 'string') return '';
  const candidates = [];
  const m1 = text.match(/(?:baseUrl|BASE_URL|HOST|host|siteUrl|DDYS_SITE|JUZI_SITE|MRDS_SITE|BADNEWS_SITE|origin)\s*[:=]\s*['"`](https?:\/\/[^'"`\s$]+)['"`]/);
  if (m1?.[1]) candidates.push(m1[1]);
  const mHost = text.match(/(?:_HOST|SITE_HOST|DEFAULT_HOST)\s*[:=]\s*['"`]([a-z0-9.-]+\.[a-z]{2,}(?::\d+)?)['"`]/i);
  if (mHost?.[1]) candidates.push(`https://${mHost[1]}`);
  for (const m of text.matchAll(/['"`](https?:\/\/[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/[^'"`\s$]*)?)['"`]/gi)) {
    const u = m[1];
    if (!/github|raw\.githubusercontent|jsdelivr|unpkg|tmdb\.org|themoviedb|dandanplay|bing\.com|google|apple|w3\.org|chaitin\.cn/i.test(u)) {
      candidates.push(u);
      break;
    }
  }
  for (const raw of candidates) {
    try { return new URL(raw).origin; } catch { }
  }
  return '';
}

export function resolveImageMeta(ref) {
  if (!ref) return { url: '', fallbacks: [] };
  let url = '';
  let headers = null;
  let decode = null;
  let rawFallbacks = [];

  if (typeof ref === 'string') {
    const imgPrefix = ref.startsWith('mht:image:') ? 'mht:image:' : '';
    if (imgPrefix) {
      try {
        const obj = JSON.parse(ref.slice(imgPrefix.length));
        url = obj.url || '';
        headers = obj.headers || null;
        decode = obj.decode || null;
        if (Array.isArray(obj.fallbacks)) rawFallbacks = obj.fallbacks;
      } catch {
        url = ref;
      }
    } else {
      url = ref;
    }
  } else if (typeof ref === 'object') {
    url = ref.url || '';
    headers = ref.headers || null;
    decode = ref.decode || null;
    if (Array.isArray(ref.fallbacks)) rawFallbacks = ref.fallbacks;
  }

  const wrap = (u) => {
    if (!u) return '';
    const hasHeaders = headers && Object.keys(headers).length > 0;
    const hasDecode = decode && typeof decode === 'object' && decode.algorithm;
    if ((hasHeaders || hasDecode) && state.hostPaths.proxyBaseUrl) {
      let out = `${state.hostPaths.proxyBaseUrl}/proxy?url=${encodeURIComponent(u)}`;
      if (hasHeaders) {
        const hdrB64 = btoa(unescape(encodeURIComponent(JSON.stringify(headers))));
        out += `&headers=${encodeURIComponent(hdrB64)}`;
      }
      if (hasDecode) {
        const decB64 = btoa(unescape(encodeURIComponent(JSON.stringify(decode))));
        out += `&decode=${encodeURIComponent(decB64)}`;
      }
      return out;
    }
    return u;
  };

  return {
    url: wrap(url),
    fallbacks: rawFallbacks.map(wrap).filter(Boolean)
  };
}

export function resolveImageUrl(ref) {
  return resolveImageMeta(ref).url;
}

export function buildMediaProxyUrl(url, headers) {
  if (!url) return '';
  if (!state.hostPaths.proxyBaseUrl) return url;
  const hdrPart = headers && Object.keys(headers).length > 0
    ? `&headers=${encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify(headers)))))}`
    : '';
  return `${state.hostPaths.proxyBaseUrl}/proxy?url=${encodeURIComponent(url)}${hdrPart}`;
}

export async function ensureJsSandbox(source) {
  if (sandboxes.has(source.id)) return sandboxes.get(source.id);

  let code = source.code || '';
  if (!code && source.url) {
    if (source.url.startsWith('/')) {
      const r = await fetch(source.url);
      if (!r.ok) throw new Error(`加载内置模块失败: ${source.name}`);
      code = await r.text();
    } else {
      const res = await callHost('http.request', {
        url: source.url,
        method: 'GET',
        proxyUrl: resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, source.id)
      });
      if (!res?.ok) throw new Error(`下载脚本失败: ${source.name}`);
      code = res.body;
    }
  }
  if (code.trim().startsWith('MHTJS3.')) {
    code = await callHost('crypto.decryptScript', { text: code.trim() });
  } else {
    const t = code.trim();
    if (/[\u0000-\u0008\u000E-\u001F\uFFFD]/.test(t) || /^[A-Z0-9]{4,12}\.[A-Za-z0-9+/_=-]{40,}$/.test(t)) {
      throw new Error('当前内容源版本过旧或格式不兼容，请导入新版 .mht 源');
    }
  }
  const detectedOrigin = extractBaseUrlFromPlainText(code);
  if (detectedOrigin) {
    if (source.id) resolvedBaseUrlCache.set(source.id, detectedOrigin);
    source._resolvedBaseUrl = detectedOrigin;
  }

  const iframe = document.createElement('iframe');
  iframe.src = '/sandbox.html';
  iframe.style.display = 'none';
  document.body.appendChild(iframe);

  const pendingInvokes = new Map();
  let resolveReady, rejectReady;
  const readyPromise = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });

  const entry = { iframe, readyPromise, meta: null, isNativeSource: false, allowBrowserSession: false, pendingInvokes };
  sandboxes.set(source.id, entry);

  const onMsg = async (ev) => {
    if (ev.source !== iframe.contentWindow) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'source-ready') {
      entry.meta = msg.meta;
      entry.isNativeSource = !!msg.isNativeSource;
      resolveReady(entry);
    } else if (msg.type === 'source-error') {
      sandboxes.delete(source.id);
      rejectReady(new Error(msg.error || '脚本加载失败'));
    } else if (msg.type === 'invoke-reply' && pendingInvokes.has(msg.reqId)) {
      const { resolve, reject } = pendingInvokes.get(msg.reqId);
      pendingInvokes.delete(msg.reqId);
      if (msg.ok) resolve(msg.data);
      else reject(new Error(msg.error || '调用失败'));
    } else if (msg.type === 'host-async') {
      try {
        const data = await handleSandboxHostCall(msg.method, msg.params, source.id);
        iframe.contentWindow.postMessage({ type: 'host-reply', reqId: msg.reqId, ok: true, data }, '*');
      } catch (err) {
        iframe.contentWindow.postMessage({ type: 'host-reply', reqId: msg.reqId, ok: false, error: err.message }, '*');
      }
    }
  };
  window.addEventListener('message', onMsg);

  iframe.addEventListener('load', () => {
    const savedSettings = source.settings || getBuiltinSettings(source.id);
    iframe.contentWindow.postMessage({
      type: 'eval-source',
      reqId: 'init',
      sourceId: source.id,
      code,
      settings: savedSettings
    }, '*');
  });

  return readyPromise;
}

function getBuiltinSettings(id) {
  try { return JSON.parse(localStorage.getItem('mht_builtin_cfg_' + id) || '{}'); } catch { return {}; }
}

export async function getJsSourceMeta(source) {
  const entry = await ensureJsSandbox(source);
  return entry.meta;
}

export async function updateJsSourceSettings(source, newSettings) {
  if (source.id.startsWith('builtin_')) {
    localStorage.setItem('mht_builtin_cfg_' + source.id, JSON.stringify(newSettings));
  } else {
    source.settings = newSettings;
  }
  const entry = await ensureJsSandbox(source);
  entry.meta = await invokeJsSource(source, '__wbSetSettings', [newSettings]);
  return entry.meta;
}

export async function registerMemoryHls(manifest, baseUrl, headers = {}, id = '') {
  const base = state.hostPaths.proxyBaseUrl;
  if (!base) return '';
  const res = await fetch(`${base}/memory-hls`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: id || undefined, manifest, baseUrl, headers })
  });
  const data = await res.json();
  return data?.url || '';
}

export async function updateMemoryHls(id, manifest, baseUrl, headers = {}) {
  if (!id) return '';
  return registerMemoryHls(manifest, baseUrl, headers, id);
}

async function handleSandboxHostCall(method, params, sourceId) {
  if (method === 'request') {
    let targetUrl = String(params.url || '');
    if (params.params && typeof params.params === 'object') {
      const u = new URL(targetUrl);
      for (const [k, v] of Object.entries(params.params)) {
        if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
      }
      targetUrl = u.toString();
    }
    const res = await callHost('http.request', {
      url: targetUrl,
      method: params.method || 'GET',
      headers: params.headers,
      body: typeof params.data === 'string' ? params.data : (params.data ? JSON.stringify(params.data) : undefined),
      bodyBase64: params.bodyBase64 || undefined,
      allowRedirects: params.allow_redirects !== false,
      responseType: params.base64Data ? 'base64' : 'text',
      timeoutSec: params.timeout ? Math.min(20, Math.max(5, Math.ceil(Number(params.timeout)))) : 10,
      proxyUrl: resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, sourceId)
    });
    const entry = sandboxes.get(sourceId);
    let data = params.base64Data ? (res?.bodyBase64 || '') : (res?.body || '');
    if (!entry?.isNativeSource && !params.base64Data && params.decodable !== false && typeof data === 'string') {
      try { data = JSON.parse(data); } catch { }
    }
    return {
      statusCode: res?.status || 0,
      headers: res?.headers || {},
      data,
      body: res?.body || '',
      bodyBase64: res?.bodyBase64 || '',
      url: res?.url || targetUrl
    };
  }
  if (method === 'tmdb') return tmdbFetch(params.api, params.params || {});
  if (method === 'compute') return runComputeWorker(params);
  if (method === 'dom') return runDomSandbox(params);
  if (method === 'browserSession') {
    const entry = sandboxes.get(sourceId);
    const u = String(params?.url || '');
    if (!/^https?:\/\//i.test(u)) return null;
    if (params?.steps || params?.success || params?.failure || params?.navigationOrigins) {
      const payload = { ...params, interactive: false };
      return await callHost('browser.run', payload);
    }
    if (!entry?.allowBrowserSession) return null;
    return runBrowserSession(params);
  }
  return null;
}

async function runComputeWorker(params) {
  const workerRaw = await fetch('/assets/runtime/compute-worker.js').then(r => r.text());
  const timeoutMs = Math.min(60000, Math.max(1000, Math.round(Number(params?.timeout || 30) * 1000)));
  return new Promise((resolve, reject) => {
    const blobUrl = URL.createObjectURL(new Blob([workerRaw], { type: 'text/javascript' }));
    const worker = new Worker(blobUrl);
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Compute timeout'));
    }, timeoutMs);
    worker.onmessage = (e) => {
      if (settled) return;
      settled = true;
      cleanup();
      const d = e.data;
      if (d && d.ok === false) {
        reject(new Error(d.error || 'Compute error'));
        return;
      }
      resolve((d && typeof d === 'object' && 'value' in d) ? d.value : d);
    };
    worker.onerror = (e) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(e?.message || 'Compute worker error'));
    };
    worker.postMessage(params);
  });
}

function runDomSandbox(params) {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.style.display = 'none';
    const done = (reply) => {
      window.removeEventListener('message', onMsg);
      frame.remove();
      resolve(reply);
    };
    const onMsg = (ev) => {
      if (ev.source !== frame.contentWindow) return;
      if (ev.data?.type === params.errorType) done({ ok: false, error: 'DOM task error' });
      else if (ev.data?.type === params.messageType) done({ ok: true, value: { result: ev.data.result } });
    };
    window.addEventListener('message', onMsg);
    const src = JSON.stringify(params.code || '').replace(/</g, '\\u003c');
    frame.srcdoc = `<!doctype html><html><body><script>try{(0,eval)(${src})}catch(e){parent.postMessage({type:${JSON.stringify(params.errorType)}},'*')}<\/script></body></html>`;
    document.body.appendChild(frame);
    setTimeout(() => done({ ok: false, error: 'DOM timeout' }), 15000);
  });
}

function runBrowserSession(params) {
  return new Promise(async (resolve) => {
    const sessionId = await callHost('browserSession.open', { url: params.url, title: params.title || '网页会话' });
    if (!sessionId) return resolve(null);
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      off();
      callHost('browserSession.close', { sessionId }).catch(() => {});
      resolve(res);
    };
    const off = onHostEvent('browserSession.media', (ev) => {
      if (ev.sessionId !== sessionId) return;
      try {
        const parsed = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : ev.payload;
        if (parsed?.url) {
          finish({ url: parsed.url, headers: parsed.headers || {} });
        }
      } catch { }
    });
    setTimeout(() => finish(null), 30000);
  });
}

export async function invokeJsSource(source, fn, args = []) {
  const entry = await ensureJsSandbox(source);
  return new Promise((resolve, reject) => {
    const reqId = 'inv_' + (invokeSeq++);
    entry.pendingInvokes.set(reqId, { resolve, reject });
    entry.iframe.contentWindow.postMessage({ type: 'invoke', reqId, fn, args }, '*');
  });
}

function resolveLiveLogoRef(title, sourceId) {
  const t = String(title || '').trim();
  if (!t) return null;
  let key = '';
  const m = t.match(/^CCTV-?(\d+\+?)/i);
  if (m) {
    key = 'CCTV' + m[1];
  } else if (sourceId.includes('yangshipin') || /卫视|CETV|CGTN|凤凰|北京|东方|湖南|浙江|江苏|广东|深圳|四川|安徽|山东|湖北|辽宁|天津|重庆|黑龙江|吉林|河北|河南|山西|陕西|江西|福建|广西|云南|贵州|甘肃|青海|宁夏|新疆|西藏|海南|兵团/.test(t)) {
    key = t.replace(/\s*(高清|超清|HD|4K|综合|频道).*$/i, '').replace(/\s+/g, '');
  }
  if (!key) return null;
  const proxyBase = state.hostPaths?.proxyBaseUrl || '';
  const primary = `https://live.fanmingming.com/tv/${encodeURIComponent(key)}.png`;
  const backup = `https://epg.112114.xyz/logo/${encodeURIComponent(key)}.png`;
  return {
    url: proxyBase ? `${proxyBase}/proxy?url=${encodeURIComponent(primary)}` : primary,
    fallbacks: [proxyBase ? `${proxyBase}/proxy?url=${encodeURIComponent(backup)}` : backup]
  };
}

export function mapJsCard(raw, sourceId, metaCategory = '') {
  const isLive = !!raw.isLive || raw.kind === 'live' || metaCategory === 'live';
  let posterMeta = resolveImageMeta(raw.posterPath || raw.poster || raw.cover || raw.pic || raw.vod_pic || '');
  let isChannelLogo = false;
  if (isLive && (!posterMeta.url || posterMeta.url.includes('20190925_7kv0qw0c3af3x'))) {
    const logo = resolveLiveLogoRef(raw.title || raw.name || '', sourceId);
    if (logo) {
      posterMeta = logo;
      isChannelLogo = true;
    }
  }
  const backdrop = resolveImageUrl(raw.backdropPath || raw.backdrop || '') || posterMeta.url;
  const isSquare = sourceId === 'builtin_radio' || sourceId === 'builtin_podcasts' || !!raw.isAudio || metaCategory === 'radio' || metaCategory === 'podcast';
  return {
    id: String(raw.id || raw.url || raw.vod_id || Math.random()),
    link: raw.link || '',
    sourceId,
    mediaType: raw.mediaType || raw.kind || raw.type || (isLive ? 'live' : 'movie'),
    isAudio: !!raw.isAudio,
    isSquare,
    isLive,
    isChannelLogo,
    title: raw.title || raw.name || raw.vod_name || '未命名',
    subtitle: raw.subtitle || raw.remark || raw.vod_remarks || '',
    rating: raw.rating ? (typeof raw.rating === 'object' ? String(raw.rating.value ?? raw.rating.label ?? '') : String(raw.rating)) : '',
    poster: posterMeta.url,
    posterFallbacks: posterMeta.fallbacks,
    backdrop,
    overview: raw.description || raw.summary || '',
    raw
  };
}

export async function loadJsSourceDiscover(source, opts = {}) {
  const entry = await ensureJsSandbox(source);
  const meta = entry.meta || {};

  if (entry.isNativeSource) {
    const res = await invokeJsSource(source, '__wbList', [{ __wb_page: 1, __wb_surface: 'home' }]);
    const cat = meta.category || '';
    const items = (res?.items || []).map(x => mapJsCard(x, source.id, cat));
    const rawFilters = (res?.filters || meta.modules?.[0]?.params || []).filter(f => f.type !== 'page');
    const firstEnum = rawFilters.find(f => Array.isArray(f.enumOptions) && f.enumOptions.length > 0);
    const categories = firstEnum
      ? firstEnum.enumOptions.map(o => ({ id: o.value, label: o.title, filterKey: firstEnum.name, home: o.home }))
      : [{ id: 'all', label: '全部' }];

    const result = {
      heroType: 'fanned',
      heroItems: items.filter(x => x.poster).slice(0, 6),
      categories,
      filters: rawFilters,
      rails: [{ id: 'home', title: meta.title || source.name, items }]
    };

    if (firstEnum && !opts.fastOnly) {
      const extraCats = categories.filter(c => c.home !== false && c.id !== firstEnum.value).slice(0, 3);
      if (typeof opts.onExtraRail === 'function') {
        extraCats.forEach(async (cItem) => {
          try {
            const r = await invokeJsSource(source, '__wbList', [{ [firstEnum.name]: cItem.id, __wb_page: 1, __wb_surface: 'home' }]);
            const er = { id: cItem.id, title: cItem.label, filterKey: firstEnum.name, items: (r?.items || []).map(x => mapJsCard(x, source.id, cat)) };
            if (er.items.length > 0) {
              result.rails.push(er);
              opts.onExtraRail(er, result);
            }
          } catch { }
        });
      } else {
        const extraRails = await Promise.all(extraCats.map(async (cItem) => {
          try {
            const r = await invokeJsSource(source, '__wbList', [{ [firstEnum.name]: cItem.id, __wb_page: 1, __wb_surface: 'home' }]);
            return { id: cItem.id, title: cItem.label, filterKey: firstEnum.name, items: (r?.items || []).map(x => mapJsCard(x, source.id, cat)) };
          } catch {
            return null;
          }
        }));
        for (const er of extraRails) {
          if (er && er.items.length > 0) result.rails.push(er);
        }
      }
    }

    return result;
  }

  // Legacy Widget fallback
  const modules = meta.modules || [];
  const categories = modules.map(m => ({ id: m.functionName || m.id || m.title, label: m.title, module: m }));
  let firstItems = [];
  if (categories.length > 0) {
    try {
      const res = await invokeJsSource(source, categories[0].module.functionName, [{ page: 1 }]);
      const list = Array.isArray(res) ? res : (res?.items || res?.list || []);
      firstItems = list.map(x => mapJsCard(x, source.id));
    } catch { }
  }
  return {
    heroType: 'fanned',
    heroItems: firstItems.filter(x => x.poster).slice(0, 6),
    categories: [{ id: 'all', label: '全部' }, ...categories],
    rails: categories.length > 0 ? [{ id: categories[0].id, title: categories[0].label, items: firstItems }] : []
  };
}

export async function loadJsSourcePage(source, filterParams = {}, page = 1) {
  const entry = await ensureJsSandbox(source);
  const cat = entry.meta?.category || '';
  if (entry.isNativeSource) {
    const res = await invokeJsSource(source, '__wbList', [{ ...filterParams, __wb_page: page, __wb_surface: 'browse' }]);
    return {
      items: (res?.items || []).map(x => mapJsCard(x, source.id, cat)),
      hasMore: !!res?.hasMore
    };
  }
  return { items: [], hasMore: false };
}

function withTimeout(promise, ms, label = '操作超时') {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms))
  ]);
}

export async function searchJsSource(source, keyword, page = 1) {
  const entry = await withTimeout(ensureJsSandbox(source), 8000, `${source.name || '源'} 初始化超时`);
  const cat = entry.meta?.category || '';
  if (entry.isNativeSource && entry.meta?.search) {
    const res = await withTimeout(invokeJsSource(source, '__wbSearch', [{ keyword, __wb_page: page }]), 10000, '搜索超时');
    return (res?.items || []).map(x => mapJsCard(x, source.id, cat));
  }
  const res = await withTimeout(invokeJsSource(source, 'search', [{ keyword, query: keyword, page }]), 10000, '搜索超时');
  const list = Array.isArray(res) ? res : (res?.items || res?.list || []);
  return list.map(x => mapJsCard(x, source.id, cat));
}

export async function loadJsSourceDetail(source, item) {
  const entry = await withTimeout(ensureJsSandbox(source), 10000, `${source.name || '源'} 初始化超时`);
  if (entry.isNativeSource) {
    const target = item.link || `mht:content:${encodeURIComponent(item.id)}`;
    const d = await withTimeout(invokeJsSource(source, '__wbDetail', [target]), 15000, '详情加载超时');
    const groupMap = new Map();
    for (const child of d?.childItems || []) {
      const gName = child.episodeGroup || source.name;
      if (!groupMap.has(gName)) groupMap.set(gName, []);
      groupMap.get(gName).push({
        id: child.id,
        title: child.title || '播放',
        subtitle: child.description || '',
        link: child.link,
        poster: resolveImageUrl(child.posterPath || '') || item.poster,
        isLive: !!child.isLive,
        isAudio: !!child.isAudio
      });
    }
    const cast = Array.isArray(d?.cast)
      ? d.cast.map(c => typeof c === 'string' ? { name: c, role: '', avatar: '' } : { name: c.name || '', role: c.role || '', avatar: resolveImageUrl(c.avatar || '') })
      : [];
    const genres = Array.isArray(d?.genres) ? d.genres : (typeof d?.genre === 'string' && d.genre ? d.genre.split(/[,/、\s]+/).filter(Boolean) : []);
    const article = Array.isArray(d?.article)
      ? d.article.map(b => {
          if (!b) return null;
          if (b.type === 'image') return { type: 'image', image: resolveImageUrl(b.image) };
          if (b.type === 'video') return { type: 'video', episodeId: String(b.episodeId || ''), title: String(b.title || ''), poster: b.poster ? resolveImageUrl(b.poster) : '' };
          if (b.type === 'link') return { type: 'link', text: String(b.text || ''), targetId: String(b.targetId || ''), url: String(b.url || '') };
          return { type: 'text', text: String(b.text || '') };
        }).filter(b => {
          if (!b) return false;
          if (b.type === 'image') return !!b.image;
          if (b.type === 'video') return !!b.episodeId;
          if (b.type === 'link') return !!b.text && (!!b.targetId || !!b.url);
          return !!b.text;
        })
      : [];
    const comments = Array.isArray(d?.comments) ? d.comments : [];
    const tags = Array.isArray(d?.tags) ? d.tags : [];
    const prevNext = d?.prevNext || null;
    return {
      title: d?.title || item.title,
      overview: d?.overview || item.overview || '暂无简介',
      poster: resolveImageUrl(d?.posterPath) || item.poster,
      backdrop: resolveImageUrl(d?.backdropPath) || item.backdrop || '',
      rating: d?.rating ? String(d.rating.value ?? d.rating) : (item.rating || ''),
      year: d?.year ? String(d.year) : (item.year || ''),
      genres,
      director: d?.director || '',
      cast,
      externalUrl: d?.externalUrl || d?.url || '',
      article,
      comments,
      tags,
      prevNext,
      lines: [...groupMap.entries()].map(([name, episodes]) => ({ name, episodes }))
    };
  }
  return null;
}

export async function resolveJsSourcePlay(source, ep, opts = {}) {
  const entry = await ensureJsSandbox(source);
  if (entry.isNativeSource && ep.link) {
    const payload = {
      link: ep.link,
      __wbPurpose: opts.purpose || 'playback'
    };
    if (opts.startTime && opts.endTime) {
      payload.__wbStartTime = opts.startTime;
      payload.__wbEndTime = opts.endTime;
    }
    entry.allowBrowserSession = true;
    try {
      const sources = await invokeJsSource(source, '__wbPlay', [payload]);
      return Array.isArray(sources) ? sources : [];
    } finally {
      entry.allowBrowserSession = false;
    }
  }
  return ep.url ? [{ name: ep.title, url: ep.url, headers: ep.headers || {} }] : [];
}

export async function loadJsSourceProgrammes(source, contentId, refresh = false) {
  const entry = await ensureJsSandbox(source);
  if (entry.isNativeSource && entry.meta?.liveProgrammes) {
    return invokeJsSource(source, '__wbProgrammes', [{ contentId, refresh }]);
  }
  return [];
}

export async function invokeMediaPlaylist(source, input) {
  return invokeJsSource(source, '__wbMediaPlaylist', [input]);
}

export async function invokeMediaRequest(source, input) {
  return invokeJsSource(source, '__wbMediaRequest', [input]);
}

export async function invokeMediaResponse(source, input) {
  return invokeJsSource(source, '__wbMediaResponse', [input]);
}

export async function invokeJsLogin(source) {
  const entry = await ensureJsSandbox(source);
  entry.allowBrowserSession = true;
  try {
    return await invokeJsSource(source, '__wbLogin', []);
  } finally {
    entry.allowBrowserSession = false;
  }
}

export async function invokeJsLogout(source) {
  return invokeJsSource(source, '__wbLogout', []);
}

export function extractSourceBaseUrl(source) {
  if (!source) return '';
  if (source.id && resolvedBaseUrlCache.has(source.id)) return resolvedBaseUrlCache.get(source.id);
  if (source._resolvedBaseUrl) return source._resolvedBaseUrl;
  if (typeof source.url === 'string' && /^https?:\/\//i.test(source.url)) {
    try { return new URL(source.url).origin; } catch { }
  }
  if (typeof source.code === 'string' && !source.code.trim().startsWith('MHTJS3.')) {
    const found = extractBaseUrlFromPlainText(source.code);
    if (found) return found;
  }
  if (typeof source.icon === 'string' && /^https?:\/\//i.test(source.icon)) {
    try {
      const u = new URL(source.icon);
      if (!/favicon\.im|google\.com|gstatic\.com|jsdelivr|github/i.test(u.hostname)) return u.origin;
    } catch { }
  }
  return '';
}

export async function resolveSourceBaseUrlAsync(source) {
  const cached = extractSourceBaseUrl(source);
  if (cached) return cached;
  if (typeof source?.code === 'string' && source.code.trim().startsWith('MHTJS3.')) {
    try {
      const plain = await callHost('crypto.decryptScript', { text: source.code.trim() });
      const found = extractBaseUrlFromPlainText(plain);
      if (found) {
        if (source.id) resolvedBaseUrlCache.set(source.id, found);
        source._resolvedBaseUrl = found;
        return found;
      }
    } catch { }
  }
  return '';
}

export function createSourceHlsLoader(source, processor, baseHeaders = {}) {
  const BaseLoader = window.Hls?.DefaultConfig?.loader;
  return class SourceHlsLoader {
    constructor(config) {
      this.config = config;
      this.aborted = false;
      this.fallback = BaseLoader ? new BaseLoader(config) : null;
      this.stats = { trequest: 0, tfirst: 0, tload: 0, tparsed: 0, loaded: 0, total: 0, bwEstimate: 0, retry: 0, loading: { start: 0, first: 0, end: 0 }, parsing: { start: 0, end: 0 }, buffering: { start: 0, first: 0, end: 0 } };
    }
    destroy() {
      this.aborted = true;
      this.fallback?.destroy?.();
    }
    abort() {
      this.aborted = true;
      this.fallback?.abort?.();
    }
    async load(context, config, callbacks) {
      if (this.aborted) return;
      const now = performance.now();
      this.stats.trequest = now;
      this.stats.loading.start = now;
      try {
        let targetUrl = context.url || '';
        const proxyBase = state.hostPaths?.proxyBaseUrl || '';
        if (proxyBase && targetUrl.startsWith(proxyBase + '/proxy?')) {
          try {
            const u = new URL(targetUrl);
            targetUrl = u.searchParams.get('url') || targetUrl;
          } catch { }
        }
        let reqObj = {
          url: targetUrl,
          method: 'GET',
          headers: { ...baseHeaders },
          kind: context.type || 'segment',
          context: processor?.context || {}
        };
        if (processor?.request) {
          const modified = await invokeMediaRequest(source, reqObj);
          if (modified && typeof modified === 'object') {
            reqObj = { ...reqObj, ...modified, headers: { ...reqObj.headers, ...(modified.headers || {}) } };
          }
        }
        if (this.aborted) return;
        const isBinary = context.responseType === 'arraybuffer';
        const res = await callHost('http.request', {
          url: reqObj.url,
          method: reqObj.method || 'GET',
          headers: reqObj.headers,
          body: reqObj.body,
          responseType: isBinary ? 'base64' : 'text',
          proxyUrl: resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, source.id)
        });
        if (this.aborted) return;
        const tEnd = performance.now();
        this.stats.tfirst = tEnd;
        this.stats.tload = tEnd;
        this.stats.loading.first = tEnd;
        this.stats.loading.end = tEnd;

        if (!res?.ok) {
          callbacks.onError({ code: res?.status || 0, text: `HTTP ${res?.status || 0}` }, context, null, this.stats);
          return;
        }

        let bodyText = res.body || '';
        let bodyBase64 = res.bodyBase64 || '';
        if (processor?.response) {
          const respMod = await invokeMediaResponse(source, {
            url: reqObj.url,
            status: res.status,
            headers: res.headers || {},
            body: bodyText,
            bodyBase64,
            kind: context.type || 'segment',
            context: processor?.context || {}
          });
          if (respMod && typeof respMod === 'object') {
            if (typeof respMod.body === 'string') bodyText = respMod.body;
            if (typeof respMod.bodyBase64 === 'string') bodyBase64 = respMod.bodyBase64;
          }
        }

        let outData;
        if (isBinary) {
          const binStr = atob(bodyBase64 || '');
          const bytes = new Uint8Array(binStr.length);
          for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
          outData = bytes.buffer;
          this.stats.loaded = bytes.byteLength;
          this.stats.total = bytes.byteLength;
        } else {
          outData = bodyText;
          this.stats.loaded = bodyText.length;
          this.stats.total = bodyText.length;
        }
        callbacks.onSuccess({ url: reqObj.url, data: outData }, this.stats, context, null);
      } catch (err) {
        if (!this.aborted) {
          callbacks.onError({ code: 0, text: err?.message || 'Loader error' }, context, null, this.stats);
        }
      }
    }
  };
}

const IGNORED_FAVICON_HOSTS = /^(localhost|127\.|0\.0\.0\.0|::1|github\.com|raw\.githubusercontent\.com|gist\.githubusercontent\.com|api\.themoviedb\.org|image\.tmdb\.org|themoviedb\.org|cdn\.jsdelivr\.net|unpkg\.com|w3\.org|schema\.org|apple\.com|google\.com|googleapis\.com|gstatic\.com|mozilla\.org|a\.favicon\.im|favicon\.im)/i;

export function inferSiteFavicon(codeOrUrl) {
  const str = String(codeOrUrl || '');
  if (!str) return '';
  const matches = str.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?/gi);
  for (const m of matches) {
    const host = (m[1] || '').toLowerCase();
    if (!host || IGNORED_FAVICON_HOSTS.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host)) continue;
    return `https://a.favicon.im/${host}?larger=true`;
  }
  return '';
}

export async function inspectAndNormalizeJsSource(rawCode, fallbackName = '未命名源', url = '') {
  let code = String(rawCode || '').trim();
  if (code.startsWith('MHTJS3.')) {
    code = await callHost('crypto.decryptScript', { text: code });
  } else if (/[\u0000-\u0008\u000E-\u001F\uFFFD]/.test(code) || /^[A-Z0-9]{4,12}\.[A-Za-z0-9+/_=-]{40,}$/.test(code)) {
    throw new Error('当前内容源版本过旧或格式不兼容，请导入新版 .mht 源');
  }
  const tempId = 'inspect_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const tempSrc = { id: tempId, name: fallbackName, code };
  const entry = await ensureJsSandbox(tempSrc);
  const meta = entry.meta || {};
  sandboxes.delete(tempId);
  entry.iframe?.remove();
  return {
    scriptId: meta.id || '',
    name: meta.title || fallbackName,
    icon: meta.icon || inferSiteFavicon(code),
    category: meta.sourceCategory || 'js',
    code: String(rawCode || '').trim(),
    url: url || undefined
  };
}

export async function loadVodDiscover(source, typeId = '', page = 1, opts = {}) {
  const qs = typeId && typeId !== 'all' ? `ac=detail&t=${encodeURIComponent(typeId)}&pg=${page}` : `ac=detail&pg=${page}`;
  const url = `${source.url}${source.url.includes('?') ? '&' : '?'}${qs}`;
  const proxyUrl = resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, source.id);
  const res = await callHost('http.request', { url, method: 'GET', proxyUrl });
  if (!res?.ok) throw new Error(`VOD 请求失败 (HTTP ${res?.status || 0})`);
  const parsed = parseVodResponse(res.body);
  const mapVodItem = (v) => ({
    id: String(v.vod_id),
    sourceId: source.id,
    mediaType: 'movie',
    title: v.vod_name,
    subtitle: [v.vod_year, v.vod_remarks].filter(Boolean).join(' · '),
    rating: v.vod_score && v.vod_score !== '0.0' ? String(v.vod_score) : '',
    poster: v.vod_pic,
    backdrop: v.vod_pic,
    overview: v.vod_content || v.vod_blurb || '',
    raw: v
  });
  const items = (parsed.list || []).map(mapVodItem);
  const rawClasses = Array.isArray(parsed.class) ? parsed.class : [];
  const topClasses = rawClasses.filter(c => c.type_pid === undefined || Number(c.type_pid) === 0);
  const orderedCats = (topClasses.length > 0 ? topClasses : rawClasses).map(c => ({
    id: String(c.type_id),
    label: String(c.type_name || '').trim()
  })).filter(c => c.label);
  const allCats = [{ id: 'all', label: '推荐' }, ...orderedCats];
  const filters = orderedCats.length > 0 ? [{
    name: 'typeId',
    title: '分类',
    value: typeId || 'all',
    enumOptions: allCats.map(c => ({ value: c.id, title: c.label }))
  }] : [];

  const result = {
    heroType: 'fanned',
    heroItems: items.filter(x => x.poster).slice(0, 6),
    categories: allCats,
    filters,
    rails: [{ id: typeId || 'latest', title: typeId && typeId !== 'all' ? (orderedCats.find(c => c.id === typeId)?.label || '分类内容') : '最近更新', items }]
  };

  if ((!typeId || typeId === 'all') && page === 1 && orderedCats.length > 0 && !opts.fastOnly) {
    const majorRe = /^(电影|电影片|剧集|连续剧|电视剧|动漫|动画|综艺|短剧|纪录片|美剧|韩剧|日剧|港剧|国产剧)/;
    const majorCats = [
      ...orderedCats.filter(c => majorRe.test(c.label)),
      ...orderedCats.filter(c => !majorRe.test(c.label))
    ].slice(0, 3);
    const extraRails = await Promise.all(majorCats.map(async (c) => {
      try {
        const subUrl = `${source.url}${source.url.includes('?') ? '&' : '?'}ac=detail&t=${encodeURIComponent(c.id)}&pg=1`;
        const r = await callHost('http.request', { url: subUrl, method: 'GET', proxyUrl, timeoutSec: 10 });
        if (!r?.ok) return null;
        const p = parseVodResponse(r.body);
        const list = (p.list || []).map(mapVodItem);
        return list.length > 0 ? { id: c.id, title: c.label, filterKey: 'typeId', items: list } : null;
      } catch {
        return null;
      }
    }));
    for (const er of extraRails) {
      if (er) result.rails.push(er);
    }
  }
  return result;
}

export function parseVodResponse(body = '') {
  const trimmed = String(body || '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return JSON.parse(trimmed);
  }
  // MacCMS XML fallback
  const doc = new DOMParser().parseFromString(trimmed, 'text/xml');
  const classes = [...doc.querySelectorAll('class > ty')].map(n => ({
    type_id: n.getAttribute('id') || '',
    type_name: n.textContent || ''
  }));
  const list = [...doc.querySelectorAll('list > video')].map(v => {
    const get = (tag) => v.querySelector(tag)?.textContent || '';
    const dds = [...v.querySelectorAll('dl > dd')];
    return {
      vod_id: get('id'),
      vod_name: get('name'),
      vod_pic: get('pic'),
      vod_year: get('year'),
      vod_remarks: get('note'),
      vod_content: get('des'),
      vod_play_from: dds.map(d => d.getAttribute('flag') || '默认').join('$$$'),
      vod_play_url: dds.map(d => d.textContent || '').join('$$$')
    };
  });
  return { class: classes, list };
}

export function detectImportType(text = '', urlOrName = '') {
  const s = String(text || '').trim();
  const u = String(urlOrName || '').trim();
  if (/get\.php\?.*username=/i.test(u) || /player_api\.php/i.test(u)) return 'xtream';
  if (s.startsWith('MHTJS3.') || /MeiHao\.define\s*\(/.test(s) || /WidgetMetadata\s*=/.test(s)) return 'js';
  if (s.includes('#EXTM3U') || /\.m3u8?(\?|$)/i.test(u)) return 'live';
  if (/#genre#/i.test(s) || /^[^,\n]+,https?:\/\//m.test(s) || /\.txt(\?|$)/i.test(u)) return 'live';
  if (s.startsWith('{') || s.startsWith('<rss')) return 'vod';
  return 'js';
}

export async function checkSourceHealth(type, src) {
  const t0 = performance.now();
  try {
    if (type === 'js') {
      await ensureJsSandbox(src);
      await loadJsSourceDiscover(src);
    } else if (type === 'vod') {
      await loadVodDiscover(src);
    }
    const ms = Math.round(performance.now() - t0);
    src.lastCheck = { ok: true, ms, at: Date.now() };
  } catch (e) {
    const ms = Math.round(performance.now() - t0);
    const msg = formatSourceError(e);
    src.lastCheck = { ok: false, ms, error: msg, at: Date.now() };
    logDiag('warn', 'health', `${src.name}: ${msg}`);
  }
  return src.lastCheck;
}

export async function updateRemoteSource(type, src) {
  if (!src.url) throw new Error('本地导入的源无远程订阅地址');
  const res = await callHost('http.request', { url: src.url, method: 'GET', proxyUrl: resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, src.id) });
  if (!res?.ok) throw new Error(`更新失败 (HTTP ${res?.status || 0})`);
  if (type === 'js') {
    let code = res.body;
    if (code.trim().startsWith('MHTJS3.')) {
      code = await callHost('crypto.decryptScript', { text: code.trim() });
    }
    if (!/MeiHao\.define|WidgetMetadata/.test(code)) throw new Error('更新脚本无效');
    sandboxes.delete(src.id);
    src.updatedAt = Date.now();
  } else if (type === 'live') {
    src.content = res.body;
    src.updatedAt = Date.now();
  }
  return true;
}

export function getAllHomeSources() {
  const list = [];
  if (state.sources.builtinEnabled?.tmdb !== false) {
    list.push({ id: 'tmdb', name: 'TMDB', group: '资料库', badge: 'DB' });
  }
  if (state.sources.builtinEnabled?.zhuixin !== false) {
    list.push({ id: 'zhuixin', name: '追新', group: '资料库', badge: '新' });
  }
  if (state.sources.builtinEnabled?.podcasts !== false) {
    list.push({ id: 'builtin_podcasts', name: '播客', group: '资料库', badge: 'POD', url: '/assets/runtime/modules/podcasts.source.js' });
  }
  if (state.sources.builtinEnabled?.radio !== false) {
    list.push({ id: 'builtin_radio', name: '电台', group: '资料库', badge: 'FM', url: '/assets/runtime/modules/radio.source.js' });
  }
  for (const s of state.sources.js) {
    if (s.enabled === false) continue;
    const displayName = s.customName || s.name;
    const group = s.category === 'live' ? '直播' : 'JS';
    list.push({ id: s.id, name: displayName, group, icon: s.customIcon || s.icon || '', badge: displayName.slice(0, 2), data: s });
  }
  for (const v of state.sources.vod) {
    if (v.enabled === false) continue;
    list.push({ id: v.id, name: v.customName || v.name, group: 'VOD', icon: v.customIcon || v.icon || inferSiteFavicon(v.url), badge: 'VOD', data: v });
  }
  for (const l of state.sources.live) {
    if (l.enabled === false) continue;
    list.push({ id: l.id, name: l.customName || l.name, group: '直播', icon: l.customIcon || l.icon || '', badge: 'LIVE', data: l });
  }
  for (const w of (state.sources.web || [])) {
    if (w.enabled === false) continue;
    list.push({ id: w.id, name: w.customName || w.name, group: '网页', icon: w.customIcon || w.icon || inferSiteFavicon(w.url), badge: 'WEB', data: w });
  }
  return list;
}

export async function autoMigrateExistingSources() {
  const list = state.sources.js || [];
  if (list.length === 0) return false;
  let changed = false;

  for (const s of list) {
    if (!s?.code) continue;
    const nameNeedsClean = !s.name || /\.(?:mht|js)$/i.test(s.name) || s.name === '未命名源';
    const isEncryptedUnmarked = String(s.code).trim().startsWith('MHTJS3.') && !s.category;
    const needsMigrate = !s.scriptId || !s.icon || nameNeedsClean || isEncryptedUnmarked;
    if (!needsMigrate) continue;

    try {
      const normalized = await Promise.race([
        inspectAndNormalizeJsSource(s.code, s.name || '未命名源', s.url || ''),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 6000))
      ]);
      if (normalized.scriptId && normalized.scriptId !== s.scriptId) {
        s.scriptId = normalized.scriptId;
        changed = true;
      }
      if (normalized.name && (nameNeedsClean || s.name === '未命名源') && normalized.name !== s.name) {
        s.name = normalized.name;
        changed = true;
      }
      if (normalized.icon && !s.icon) {
        s.icon = normalized.icon;
        changed = true;
      }
      if (normalized.category && normalized.category !== s.category) {
        s.category = normalized.category;
        changed = true;
      }
    } catch {
      // Skip failing/unresponsive source without blocking startup
    }
  }

  // Deduplicate by scriptId || name
  const seen = new Set();
  const deduped = [];
  for (const s of list) {
    const key = (s.scriptId || s.name || s.id || '').toLowerCase();
    if (key && seen.has(key)) {
      changed = true;
      continue;
    }
    if (key) seen.add(key);
    deduped.push(s);
  }
  if (deduped.length !== list.length) {
    state.sources.js = deduped;
  }

  if (changed) {
    await saveSources();
  }
  return changed;
}

export function findSourceById(sourceId) {
  if (sourceId === 'builtin_podcasts') return { id: 'builtin_podcasts', name: '播客', url: '/assets/runtime/modules/podcasts.source.js' };
  if (sourceId === 'builtin_radio') return { id: 'builtin_radio', name: '电台', url: '/assets/runtime/modules/radio.source.js' };
  return state.sources.js.find(s => s.id === sourceId)
    || (state.sources.web || []).find(w => w.id === sourceId)
    || null;
}

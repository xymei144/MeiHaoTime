import { callHost } from './bridge.js';
import { state } from './state.js';
import { resolveProxyUrlForSource } from './proxy-parser.js';

function toAbsUrl(raw, base) {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('data:') || s.startsWith('javascript:') || s === '#') return '';
  try { return new URL(s, base).toString(); } catch { return ''; }
}

function pickImgSrc(img, baseUrl) {
  if (!img) return '';
  const attrs = ['data-original', 'data-src', 'data-lazy-src', 'data-echo', 'src'];
  for (const a of attrs) {
    const val = img.getAttribute(a);
    if (val && !val.startsWith('data:') && !/loading|placeholder|blank\.(gif|png)/i.test(val)) {
      const abs = toAbsUrl(val, baseUrl);
      if (abs) return abs;
    }
  }
  const styleAttr = img.getAttribute('style') || '';
  const mBg = styleAttr.match(/background-image\s*:\s*url\((['"]?)([^'")]+)\1\)/i);
  if (mBg?.[2] && !mBg[2].startsWith('data:')) {
    const abs = toAbsUrl(mBg[2], baseUrl);
    if (abs) return abs;
  }
  return '';
}

function pickPosterFromCard(a, cardRoot, baseUrl) {
  const thumbSelf = a.matches('.lazyload, [data-original], [data-src], [data-bg], [style*="background-image"]') ? a : null;
  const img = a.querySelector('img') || cardRoot.querySelector('img');
  const thumbEl = thumbSelf || cardRoot.querySelector('.stui-vodlist__thumb, .myui-vodlist__thumb, .lazyload, [data-original], [data-bg], [style*="background-image"]');
  const el = img || thumbEl;
  if (!el) return '';
  const cls = `${el.className || ''} ${el.getAttribute('alt') || ''}`.toLowerCase();
  if (/\blogo\b|favicon|site-logo/.test(cls)) return '';
  const poster = pickImgSrc(el, baseUrl);
  if (!poster || /\/logo\.(png|jpg|webp|svg)/i.test(poster)) return '';
  return poster;
}

function formatBrowserErr(err, fallback = '操作失败') {
  const raw = String(err?.message || err || '').trim();
  const idx = raw.indexOf('MHT_BROWSER:');
  if (idx >= 0) {
    try {
      const parsed = JSON.parse(raw.slice(idx + 'MHT_BROWSER:'.length));
      if (parsed?.message) return parsed.message;
    } catch { }
  }
  return raw || fallback;
}

function extractCardsFromScope(scopeEl, baseUrl, sourceId, limit = 48) {
  const seenUrl = new Set();
  const items = [];
  const links = scopeEl.querySelectorAll('a[href]');
  for (const a of links) {
    if (a.closest('header, nav, .navbar, .header, .site-logo, .logo, .brand, footer')) continue;
    const href = toAbsUrl(a.getAttribute('href'), baseUrl);
    if (!href || seenUrl.has(href)) continue;
    if (/\/(login|register|user|vip|app|download|about|rss|sitemap|tag)\b/i.test(href)) continue;
    try {
      const u = new URL(href);
      if (u.pathname === '/' && !u.search) continue;
    } catch { }

    const cardRoot = a.closest('li, .module-item, .vodlist_item, .stui-vodlist__box, .myui-vodlist__box, .hl-list-item, article, .card, .item') || a;
    const poster = pickPosterFromCard(a, cardRoot, baseUrl);
    if (!poster) continue;

    const img = a.querySelector('img') || cardRoot.querySelector('img');
    const titleCandidate =
      a.getAttribute('title') ||
      img?.getAttribute('alt') ||
      cardRoot.querySelector('.title a, .title, .name, .module-poster-item-title, .stui-vodlist__title, h3, h4, .video-name')?.getAttribute?.('title') ||
      cardRoot.querySelector('.title a, .title, .name, .module-poster-item-title, .stui-vodlist__title, h3, h4, .video-name')?.textContent ||
      a.textContent ||
      '';
    const title = String(titleCandidate).replace(/\s+/g, ' ').trim();
    if (!title || title.length < 2 || title.length > 80) continue;
    if (/^(logo|首页|登录|注册|更多|换一批|上一页|下一页)$/i.test(title)) continue;

    const remarkEl = cardRoot.querySelector('.module-item-note, .pic-text, .remarks, .note, .tag, .badge');
    const subtitle = remarkEl ? remarkEl.textContent.replace(/\s+/g, ' ').trim() : '';

    seenUrl.add(href);
    items.push({
      id: href,
      detailUrl: href,
      sourceId,
      mediaType: 'movie',
      title,
      subtitle,
      poster,
      backdrop: poster,
      overview: ''
    });
    if (items.length >= limit) break;
  }
  return items;
}

function extractCardsFromHtml(html, baseUrl, sourceId) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const items = extractCardsFromScope(doc, baseUrl, sourceId, 48);
  return { doc, items };
}

function extractHomeRailsFromDoc(doc, baseUrl, sourceId, sourceTitle) {
  const rails = [];
  const sections = doc.querySelectorAll('section, .module, .stui-pannel, .myui-panel, .box-list, .vod-list');
  const seenTitles = new Set();
  for (const sec of sections) {
    const headEl = sec.querySelector('h2, h3, .module-title, .stui-pannel__head .title, .myui-panel__head .title, .title-txt');
    const title = String(headEl?.textContent || '').replace(/更多.*$/g, '').replace(/\s+/g, ' ').trim();
    if (!title || title.length < 2 || title.length > 24 || seenTitles.has(title)) continue;
    const secItems = extractCardsFromScope(sec, baseUrl, sourceId, 24);
    if (secItems.length >= 3) {
      seenTitles.add(title);
      rails.push({ id: `web_sec_${rails.length}`, title, items: secItems });
      if (rails.length >= 6) break;
    }
  }
  if (rails.length === 0) {
    const items = extractCardsFromScope(doc, baseUrl, sourceId, 48);
    if (items.length > 0) rails.push({ id: 'web_home', title: `${sourceTitle} · 影视内容`, items });
  }
  return rails;
}

function extractCategoriesFromDoc(doc, baseUrl) {
  const cats = [{ id: 'all', label: '首页推荐' }];
  const seen = new Set([baseUrl]);
  const navLinks = doc.querySelectorAll('nav a[href], header a[href], .header a[href], .nav a[href], .navbar a[href], .nav-menu a[href], .header-nav a[href], .stui-header__menu a[href], .myui-header__menu a[href], .menu a[href], a[href*="/vodtype/"], a[href*="/type/"], a[href*="/show/"]');
  for (const a of navLinks) {
    const href = toAbsUrl(a.getAttribute('href'), baseUrl);
    const label = String(a.textContent || '').replace(/\s+/g, ' ').trim();
    if (!href || seen.has(href) || !label || label.length < 2 || label.length > 10) continue;
    if (/首页|网站首页/.test(label)) continue;
    const isCatUrl = /\/(vodtype|type|show|channel|list)\b/i.test(href);
    const isCatLabel = /电影|剧集|电视剧|连续剧|综艺|动漫|动画|纪录|短剧|美剧|日剧|韩剧|港剧|国产|片库|影院|Netflix|热门|番剧|伦理/.test(label);
    if (isCatUrl || isCatLabel) {
      seen.add(href);
      cats.push({ id: href, label });
      if (cats.length >= 16) break;
    }
  }
  return cats;
}

function extractWebFiltersFromDoc(doc, baseUrl, categories = []) {
  const filters = [];
  if (categories.length > 1) {
    filters.push({
      name: 'catId',
      title: '栏目',
      value: categories[0].id,
      enumOptions: categories.map(c => ({ title: c.label, value: c.id }))
    });
  }
  const rowSelectors = [
    '.module-class-item',
    '.stui-screen__list',
    '.myui-screen__list',
    '.screen-list',
    '.filter-list',
    '.library-box'
  ];
  const rows = doc.querySelectorAll(rowSelectors.join(','));
  let rowIdx = 0;
  for (const row of rows) {
    const links = [...row.querySelectorAll('a[href]')];
    if (links.length < 2) continue;
    const labelEl = row.querySelector('.module-item-title, span, dt, .text-muted, strong');
    const rawTitle = String(labelEl?.textContent || '').replace(/[:：\s]+/g, '').trim();
    const title = rawTitle && rawTitle.length <= 8 ? rawTitle : `筛选${++rowIdx}`;
    const enumOptions = [];
    const seen = new Set();
    let activeVal = '';
    for (const a of links) {
      const href = toAbsUrl(a.getAttribute('href'), baseUrl);
      const optTitle = String(a.textContent || '').replace(/\s+/g, ' ').trim();
      if (!href || !optTitle || optTitle.length > 14 || seen.has(href)) continue;
      seen.add(href);
      enumOptions.push({ title: optTitle, value: href });
      if (a.classList.contains('active') || a.parentElement?.classList.contains('active') || a.classList.contains('selected')) {
        activeVal = href;
      }
    }
    if (enumOptions.length >= 2) {
      filters.push({
        name: `web_f_${filters.length}`,
        title,
        value: activeVal || enumOptions[0].value,
        enumOptions
      });
    }
    if (filters.length >= 6) break;
  }
  return filters;
}

async function fetchHtmlWithFallback(url, sourceId) {
  const proxyUrl = resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, sourceId);
  try {
    const res = await callHost('http.request', {
      url,
      method: 'GET',
      timeoutSec: 12,
      proxyUrl
    });
    if (res?.ok && res?.body && res.body.length > 400) {
      return res.body;
    }
  } catch { }

  // 兜底：隐藏 WebView2 抓取渲染后 HTML（兼容防爬/JS 渲染站）
  const br = await callHost('browser.run', {
    url,
    returnHtml: true,
    timeoutSec: 14,
    proxyUrl
  });
  return br?.html || '';
}

export async function loadWebSourceDiscover(source, categoryUrl = '') {
  const targetUrl = (categoryUrl && categoryUrl !== 'all' && /^https?:\/\//i.test(categoryUrl))
    ? categoryUrl
    : source.url;
  const html = await fetchHtmlWithFallback(targetUrl, source.id);
  if (!html) throw new Error(`无法加载网页站点：${source.name}`);

  const { doc, items } = extractCardsFromHtml(html, targetUrl, source.id);
  if (items.length === 0) {
    throw new Error(`未在 ${source.name} 识别到影视封面列表（可能需要先登录）`);
  }
  const rails = (categoryUrl && categoryUrl !== 'all')
    ? [{ id: 'web_cat', title: `${source.customName || source.name}`, items }]
    : extractHomeRailsFromDoc(doc, targetUrl, source.id, source.customName || source.name);
  const categories = extractCategoriesFromDoc(doc, source.url);
  const filters = extractWebFiltersFromDoc(doc, targetUrl, categories);
  return {
    heroType: 'fanned',
    heroItems: items.slice(0, 6),
    categories,
    filters,
    rails
  };
}

export async function loadWebSourceDetail(source, item) {
  const detailUrl = item.detailUrl || item.id;
  const html = await fetchHtmlWithFallback(detailUrl, source.id);
  if (!html) return null;

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const descMeta = doc.querySelector('meta[name="description"], meta[property="og:description"]')?.getAttribute('content') || '';
  const descEl = doc.querySelector('.module-info-introduction-content, .stui-content__desc, .myui-content__desc, .vod_content, .detail-sketch');
  const overview = (descEl?.textContent || descMeta || item.overview || '').replace(/\s+/g, ' ').trim();
  const ogImg = doc.querySelector('meta[property="og:image"]')?.getAttribute('content');
  const poster = ogImg ? (toAbsUrl(ogImg, detailUrl) || item.poster) : item.poster;

  const containerSelectors = [
    '.anthology-list-play',
    '.module-play-list-content',
    '.module-play-list-base',
    '.module-play-list',
    '.stui-content__playlist',
    '.myui-content__list',
    '.hl-plays-list',
    '.playlist',
    '.play-list',
    '.episode-list',
    'ul[class*="play"]'
  ];

  const tabNames = [...doc.querySelectorAll('.module-tab-item span, .module-tab-item, .anthology-tab a, .nav-tabs li a, .stui-pannel__head h3')]
    .map(el => String(el.textContent || '').replace(/\s+/g, ' ').trim())
    .filter(t => t && t.length <= 20);

  const lines = [];
  const containers = [...doc.querySelectorAll(containerSelectors.join(','))].filter(box => {
    return !box.parentElement?.closest(containerSelectors.join(','));
  });
  let lineIdx = 1;
  for (let idx = 0; idx < containers.length; idx++) {
    const box = containers[idx];
    const eps = [];
    const lineSeen = new Set();
    for (const a of box.querySelectorAll('a[href]')) {
      const epUrl = toAbsUrl(a.getAttribute('href'), detailUrl);
      if (!epUrl || lineSeen.has(epUrl)) continue;
      lineSeen.add(epUrl);
      const title = String(a.textContent || `第${eps.length + 1}集`).replace(/\s+/g, ' ').trim();
      eps.push({ title: title || `第${eps.length + 1}集`, url: epUrl, isWebPlayPage: true });
    }
    if (eps.length > 0) {
      const label = tabNames[idx] && !/^(简介|评论|猜你喜欢)/.test(tabNames[idx]) ? tabNames[idx] : `线路 ${lineIdx}`;
      lines.push({ name: label, episodes: eps });
      lineIdx++;
    }
  }

  // 兜底：按父级容器或 URL 线路号位分桶，绝不把多条线路拍扁混成一条
  if (lines.length === 0) {
    const buckets = new Map();
    for (const a of doc.querySelectorAll('a[href]')) {
      const href = toAbsUrl(a.getAttribute('href'), detailUrl);
      if (!href || !/play|vodplay|watch|episode/i.test(href)) continue;
      const title = String(a.textContent || '').replace(/\s+/g, ' ').trim();
      if (!title || title.length > 36 || /^(立即播放|在线播放|播放|详情|收藏)$/.test(title)) continue;
      const mLine = href.match(/[-_/](\d+)-(\d+)(?:\.html?)?(?:[?#]|$)/i);
      const bucketKey = mLine ? `line_${mLine[1]}` : (a.closest('ul, ol, .swiper-wrapper, .play-box')?.dataset?.mhtLineKey || (() => {
        const box = a.closest('ul, ol');
        if (box) {
          const k = `dom_${buckets.size + 1}`;
          box.dataset.mhtLineKey = k;
          return k;
        }
        return 'line_default';
      })());
      if (!buckets.has(bucketKey)) buckets.set(bucketKey, { urls: new Set(), eps: [] });
      const b = buckets.get(bucketKey);
      if (b.urls.has(href)) continue;
      b.urls.add(href);
      b.eps.push({ title, url: href, isWebPlayPage: true });
    }
    let bIdx = 1;
    for (const b of buckets.values()) {
      if (b.eps.length > 0) {
        lines.push({ name: `线路 ${bIdx++}`, episodes: b.eps });
      }
    }
  }

  if (lines.length === 0) {
    lines.push({ name: '当前网页', episodes: [{ title: '立即播放', url: detailUrl, isWebPlayPage: true }] });
  }

  return {
    title: item.title,
    poster,
    backdrop: poster,
    overview,
    lines
  };
}

export async function resolveWebEpisodeStream(source, episode) {
  const pageUrl = episode.url;
  const proxyUrl = resolveProxyUrlForSource(state.settings.sidecarProxy, state.settings.httpProxy, source?.id);
  try {
    const res = await callHost('http.request', { url: pageUrl, method: 'GET', timeoutSec: 12, proxyUrl });
    const body = res?.body || '';
    if (body) {
      // 1. 苹果 CMS player_aaaa JSON 直提
      const mP = body.match(/player_aaaa\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/i) || body.match(/player_aaaa\s*=\s*(\{[^\n]+\})/i);
      if (mP?.[1]) {
        try {
          const obj = JSON.parse(mP[1]);
          let u = String(obj.url || '').replace(/\\\//g, '/');
          if (obj.encrypt === 1) u = decodeURIComponent(u);
          else if (obj.encrypt === 2) u = decodeURIComponent(atob(u));
          if (/^https?:\/\/.+\.(m3u8|mp4|flv)(\?|$)/i.test(u)) {
            return { url: u, headers: { Referer: pageUrl } };
          }
        } catch { }
      }
      // 2. HTML 内直接出现的 .m3u8 / .mp4
      const mDirect = body.match(/https?:\/\/[^"'\\\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\\\s<>]*)?/i);
      if (mDirect?.[0]) {
        return { url: mDirect[0].replace(/\\\//g, '/'), headers: { Referer: pageUrl } };
      }
    }
  } catch { }

  // 3. 隐藏 WebView2 真实流嗅探（防后台冻结）
  try {
    const sniff = await callHost('browser.run', {
      url: pageUrl,
      sniffMedia: true,
      timeoutSec: 16,
      proxyUrl
    });
    if (sniff?.mediaUrl) {
      return {
        url: sniff.mediaUrl,
        headers: sniff.headers || { Referer: pageUrl }
      };
    }
  } catch { }

  // 4. 若站点有强加密或人机验证，弹出可交互校验/播放捕获窗口，人工过检后自动回到原生播放器
  try {
    const interactiveSniff = await callHost('browser.run', {
      url: pageUrl,
      sniffMedia: true,
      interactive: true,
      title: `${source?.customName || source?.name || '网页源'} · 请完成校验或点击播放（捕获后自动返回）`,
      timeoutSec: 90,
      proxyUrl
    });
    if (interactiveSniff?.mediaUrl) {
      return {
        url: interactiveSniff.mediaUrl,
        headers: interactiveSniff.headers || { Referer: pageUrl }
      };
    }
  } catch (err) {
    throw new Error(formatBrowserErr(err, '未能捕获到可播放的视频流，请尝试切换线路或先登录'));
  }
  throw new Error('未能从该网页捕获到可播放的视频流，请尝试切换线路或先登录该站点');
}

export async function searchWebSource(source, keyword) {
  const origin = (() => { try { return new URL(source.url).origin; } catch { return source.url; } })();
  const q = encodeURIComponent(keyword);
  const candidates = [
    `${origin}/vodsearch/-------------.html?wd=${q}`,
    `${origin}/index.php/vod/search.html?wd=${q}`,
    `${origin}/?s=${q}`
  ];
  for (const url of candidates) {
    try {
      const html = await fetchHtmlWithFallback(url, source.id);
      if (!html) continue;
      const { items } = extractCardsFromHtml(html, url, source.id);
      if (items.length > 0) return items;
    } catch { }
  }
  return [];
}

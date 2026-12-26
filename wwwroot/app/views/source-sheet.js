import { state, saveSettings, notify, getSourceSortPref, setSourceSortPref, togglePinSource, isSourcePinned, isSourceAbnormal, sortSourcesList } from '../core/state.js';
import { getAllHomeSources, extractSourceBaseUrl, resolveSourceBaseUrlAsync } from '../core/source-runtime.js';
import { invalidateDiscoverCache } from './discover.js';
import { callHost, showToast, showConfirmDialog } from '../core/bridge.js';
import { escapeHtml, escapeAttr } from '../components/poster-card.js';

function showFloatingMenu(x, y, items) {
  document.getElementById('mht-ctx-menu')?.remove();
  const menu = document.createElement('div');
  menu.id = 'mht-ctx-menu';
  menu.style.cssText = 'position:fixed;z-index:1600;min-width:170px;padding:6px;border-radius:12px;background:var(--bg-popover);border:1px solid var(--border-strong);box-shadow:var(--shadow-modal);display:flex;flex-direction:column;gap:2px;';
  items.forEach((it) => {
    const btn = document.createElement('button');
    btn.textContent = it.label;
    btn.style.cssText = 'text-align:left;padding:7px 10px;border-radius:8px;border:none;background:transparent;color:var(--text-primary);font-size:12.5px;cursor:pointer;';
    btn.onmouseenter = () => { btn.style.background = 'var(--bg-hover)'; };
    btn.onmouseleave = () => { btn.style.background = 'transparent'; };
    btn.onclick = (e) => { e.stopPropagation(); close(); it.onClick?.(); };
    menu.appendChild(btn);
  });
  document.body.appendChild(menu);
  const mw = menu.offsetWidth || 180;
  const mh = menu.offsetHeight || 120;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - mw - 8, x))}px`;
  menu.style.top = `${Math.max(8, Math.min(window.innerHeight - mh - 8, y))}px`;

  const close = () => {
    menu.remove();
    document.removeEventListener('mousedown', onOut, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onOut = (e) => { if (!menu.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  setTimeout(() => {
    document.addEventListener('mousedown', onOut, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
}

export const FOLDER_PRESET_ICONS = [
  { id: 'folder', label: '文件夹', svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>` },
  { id: 'movie', label: '影视', svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><line x1="7" y1="4" x2="7" y2="20"/><line x1="17" y1="4" x2="17" y2="20"/><line x1="2" y1="12" x2="22" y2="12"/></svg>` },
  { id: 'anime', label: '动漫', svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>` },
  { id: 'tv', label: '直播', svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="2"/><polyline points="17 2 12 7 7 2"/></svg>` },
  { id: 'music', label: '音频', svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>` },
  { id: 'star', label: '精选', svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>` },
  { id: 'fire', label: '热门', svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>` },
  { id: 'lock', label: '私密', svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>` }
];

function toCachedIconUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url || /^data:image\//i.test(url)) return url;
  const proxyBase = state.hostPaths?.proxyBaseUrl || '';
  if (!proxyBase || !/^https?:\/\//i.test(url)) return url;
  if (url.startsWith(`${proxyBase}/proxy`)) {
    return url.includes('cache=icon') ? url : `${url}&cache=icon`;
  }
  return `${proxyBase}/proxy?url=${encodeURIComponent(url)}&cache=icon`;
}

export function renderFolderIconHtml(icon = 'folder', size = 18) {
  const val = String(icon || 'folder').trim();
  const r = Math.round(size * 0.28);
  const preset = FOLDER_PRESET_ICONS.find(p => p.id === val);
  if (preset) {
    const svgScaled = preset.svg.replace('<svg ', `<svg width="${Math.round(size * 0.72)}" height="${Math.round(size * 0.72)}" `);
    return `<span style="width:${size}px;height:${size}px;border-radius:${r}px;background:rgba(180,197,255,0.14);color:var(--accent-primary);display:inline-grid;place-items:center;flex:0 0 auto;">${svgScaled}</span>`;
  }
  if (/^(https?:\/\/|data:image\/)/i.test(val)) {
    const src = toCachedIconUrl(val);
    return `
      <span style="width:${size}px;height:${size}px;border-radius:${r}px;overflow:hidden;display:inline-grid;place-items:center;flex:0 0 auto;">
        <img src="${escapeAttr(src)}" decoding="async" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover;display:block;" onerror="this.style.display='none';" />
      </span>
    `;
  }
  return `<span style="width:${size}px;height:${size}px;border-radius:${r}px;background:rgba(255,255,255,0.08);font-size:${Math.max(11, Math.round(size * 0.72))}px;display:inline-grid;place-items:center;flex:0 0 auto;line-height:1;">${escapeHtml(val.slice(0, 2))}</span>`;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const REAL_ICON_DOMAIN_MAP = {
  'reading.snssdk.com': 'fanqienovel.com',
  'sh12.fannaz.top': 'sanhao.tv',
  'qbfbf.zshtys888.com': 'mengquan.tv'
};

const failedSourceIconUrls = new Set();

if (typeof window !== 'undefined' && !window.__mhtSrcIconErr) {
  window.__mhtSrcIconErr = (img, url) => {
    if (url) failedSourceIconUrls.add(url);
    if (!img) return;
    img.style.display = 'none';
    const fb = img.nextElementSibling;
    if (fb) fb.style.display = 'grid';
  };
}
if (typeof window !== 'undefined' && !window.__mhtSrcIconLoad) {
  window.__mhtSrcIconLoad = (img, url) => {
    if (!img) return;
    const u = String(url || '');
    if ((u.includes('s2/favicons') || u.includes('favicon')) && img.naturalWidth <= 16 && img.naturalHeight <= 16) {
      window.__mhtSrcIconErr?.(img, url);
    }
  };
}

const LETTER_ICON_PALETTES = [
  ['#6d28d9', '#a855f7'],
  ['#1d4ed8', '#38bdf8'],
  ['#0f766e', '#34d399'],
  ['#be185d', '#f472b6'],
  ['#b45309', '#fbbf24'],
  ['#4338ca', '#818cf8'],
  ['#0369a1', '#22d3ee'],
  ['#9f1239', '#fb7185']
];

function renderLetterSourceIcon(name, size) {
  const txt = String(name || '源').trim();
  const ch = txt ? txt[0].toUpperCase() : '源';
  let hash = 0;
  for (let i = 0; i < txt.length; i++) hash = ((hash << 5) - hash + txt.charCodeAt(i)) | 0;
  const [c1, c2] = LETTER_ICON_PALETTES[Math.abs(hash) % LETTER_ICON_PALETTES.length];
  const r = Math.round(size * 0.28);
  const fs = Math.max(10, Math.round(size * 0.48));
  return `<span style="width:${size}px;height:${size}px;border-radius:${r}px;background:linear-gradient(135deg,${c1},${c2});color:#fff;font-size:${fs}px;font-weight:700;display:grid;place-items:center;flex:0 0 auto;line-height:1;box-shadow:inset 0 1px 0 rgba(255,255,255,0.22);">${escapeHtml(ch)}</span>`;
}

function renderFallbackVideoIcon(size, name = '') {
  if (name) return renderLetterSourceIcon(name, size);
  return `
    <span style="width:${size}px;height:${size}px;border-radius:${Math.round(size * 0.28)}px;background:rgba(120,145,195,0.22);display:grid;place-items:center;flex:0 0 auto;">
      <svg width="${Math.round(size * 0.62)}" height="${Math.round(size * 0.62)}" viewBox="0 0 24 24" fill="none">
        <rect x="2.5" y="4.5" width="19" height="15" rx="3.5" fill="rgba(168,188,232,0.88)"/>
        <path d="M10.2 9.2L15.2 12L10.2 14.8V9.2Z" fill="#1e2433"/>
      </svg>
    </span>
  `;
}

export function renderSourceIconHtml(item, size = 34) {
  const id = item?.id || '';
  const r = Math.round(size * 0.26);

  if (id === 'tmdb') {
    return `
      <span style="width:${size}px;height:${size}px;border-radius:${r}px;background:#032541;display:grid;place-items:center;overflow:hidden;flex:0 0 auto;">
        <svg width="${size}" height="${size}" viewBox="0 0 36 36">
          <defs>
            <linearGradient id="tmdbGrad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#90cea1"/>
              <stop offset="100%" stop-color="#01b4e4"/>
            </linearGradient>
          </defs>
          <rect width="36" height="36" rx="9" fill="#0d253f"/>
          <text x="5" y="13.5" font-size="6.4" font-weight="900" font-family="system-ui,sans-serif" fill="url(#tmdbGrad)">THE</text>
          <rect x="20" y="9" width="11" height="4" rx="2" fill="url(#tmdbGrad)"/>
          <text x="5" y="21" font-size="6.4" font-weight="900" font-family="system-ui,sans-serif" fill="url(#tmdbGrad)">MOVIE</text>
          <rect x="5" y="24" width="14" height="4.2" rx="2.1" fill="url(#tmdbGrad)"/>
          <text x="21" y="28.3" font-size="6.4" font-weight="900" font-family="system-ui,sans-serif" fill="url(#tmdbGrad)">DB</text>
        </svg>
      </span>
    `;
  }

  if (id === 'zhuixin') {
    const now = new Date();
    const wk = WEEKDAYS[now.getDay()];
    const day = now.getDate();
    return `
      <span style="width:${size}px;height:${size}px;border-radius:${r}px;overflow:hidden;display:inline-flex;flex-direction:column;background:#1c202a;flex:0 0 auto;">
        <span style="height:36%;background:#e14842;color:#fff;font-size:${Math.max(8, Math.round(size * 0.25))}px;font-weight:700;display:grid;place-items:center;line-height:1;">${wk}</span>
        <span style="flex:1;color:#f5f7fb;font-size:${Math.max(11, Math.round(size * 0.44))}px;font-weight:700;display:grid;place-items:center;line-height:1;">${day}</span>
      </span>
    `;
  }

  if (id === 'builtin_podcasts') {
    return `
      <span style="width:${size}px;height:${size}px;border-radius:${r}px;background:rgba(120,145,195,0.22);color:#9eb5e8;display:grid;place-items:center;flex:0 0 auto;">
        <svg width="${Math.round(size * 0.56)}" height="${Math.round(size * 0.56)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="9" y="2.5" width="6" height="11" rx="3"/>
          <path d="M5 10.5v1a7 7 0 0 0 14 0v-1"/>
          <line x1="12" y1="18.5" x2="12" y2="21.5"/>
          <line x1="8.5" y1="21.5" x2="15.5" y2="21.5"/>
        </svg>
      </span>
    `;
  }

  if (id === 'builtin_radio') {
    return `
      <span style="width:${size}px;height:${size}px;border-radius:${r}px;background:rgba(120,145,195,0.22);color:#9eb5e8;display:grid;place-items:center;flex:0 0 auto;">
        <svg width="${Math.round(size * 0.58)}" height="${Math.round(size * 0.58)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/>
          <path d="M8.5 8.5a5 5 0 0 0 0 7"/>
          <path d="M15.5 8.5a5 5 0 0 1 0 7"/>
          <path d="M5.6 5.6a9 9 0 0 0 0 12.8"/>
          <path d="M18.4 5.6a9 9 0 0 1 0 12.8"/>
        </svg>
      </span>
    `;
  }

  let iconUrl = String(item?.icon || '').trim();
  if (iconUrl.includes('a.favicon.im/')) {
    try {
      const u = new URL(iconUrl);
      const rawHost = u.pathname.replace(/^\/+/, '');
      const realHost = REAL_ICON_DOMAIN_MAP[rawHost] || rawHost;
      if (realHost) {
        iconUrl = toCachedIconUrl(`https://www.google.com/s2/favicons?sz=128&domain=${realHost}`);
      }
    } catch { }
  }
  if (iconUrl) {
    const cachedSrc = toCachedIconUrl(iconUrl);
    if (!failedSourceIconUrls.has(cachedSrc)) {
      return `
        <span style="position:relative;width:${size}px;height:${size}px;border-radius:${r}px;overflow:hidden;display:inline-grid;place-items:center;flex:0 0 auto;">
          <img src="${escapeAttr(cachedSrc)}" data-src="${escapeAttr(cachedSrc)}" decoding="async" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover;display:block;" onload="window.__mhtSrcIconLoad && window.__mhtSrcIconLoad(this, this.dataset.src)" onerror="window.__mhtSrcIconErr && window.__mhtSrcIconErr(this, this.dataset.src)" />
          <span style="display:none;width:100%;height:100%;place-items:center;">${renderFallbackVideoIcon(size, item?.name || '')}</span>
        </span>
      `;
    }
  }

  return renderFallbackVideoIcon(size, item?.name || '');
}

// =========================================================
// 1. Wide Multi-Column Source Launcher
// =========================================================
export function openSourceSheet() {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  let filter = '';
  let activeCat = 'all';
  let dragCardId = null;

  const openAssignMenu = (x, y, sourceItem) => {
    const curFolders = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
    const pinned = isSourcePinned(sourceItem.id);
    const items = [
      {
        label: pinned ? '取消固定置顶' : '固定置顶（跨排序优先）',
        onClick: async () => {
          const nowPinned = await togglePinSource(sourceItem.id);
          showToast(nowPinned ? `已固定置顶「${sourceItem.name}」` : `已取消置顶「${sourceItem.name}」`);
          render();
        }
      },
      ...curFolders.map(f => ({
        label: `${(f.sourceIds || []).includes(sourceItem.id) ? '✓ ' : ''}移入「${f.name}」`,
        onClick: async () => {
          const next = curFolders.map(fld => ({
            ...fld,
            sourceIds: fld.id === f.id
              ? [...new Set([...(fld.sourceIds || []), sourceItem.id])]
              : (fld.sourceIds || []).filter(id => id !== sourceItem.id)
          }));
          await saveSettings({ sourceFolders: next });
          showToast(`已将「${sourceItem.name}」移入「${f.name}」`);
          render();
        }
      }))
    ];
    if (curFolders.some(f => (f.sourceIds || []).includes(sourceItem.id))) {
      items.push({
        label: '移出当前分类',
        onClick: async () => {
          const next = curFolders.map(fld => ({ ...fld, sourceIds: (fld.sourceIds || []).filter(id => id !== sourceItem.id) }));
          await saveSettings({ sourceFolders: next });
          showToast(`已将「${sourceItem.name}」移至未分类`);
          render();
        }
      });
    }
    items.push({
      label: '+ 新建分类并移入...',
      onClick: () => openFolderManagerModal('__new__', sourceItem.id)
    });
    if (sourceItem?.group === 'JS') {
      items.push({
        label: '安全校验 / 登录（同步 Cookie）',
        onClick: async () => {
          const loginUrl = await resolveSourceBaseUrlAsync(sourceItem.data);
          if (!loginUrl) {
            showToast('未解析到该内容源站点地址');
            return;
          }
          const res = await callHost('browser.loginWeb', {
            url: loginUrl,
            title: sourceItem?.name || '安全校验 / 登录',
            proxyUrl: state.settings.httpProxy || undefined
          });
          if (res?.ok) {
            try {
              for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && k.startsWith(`mht_ss_${sourceItem.id}_sess_`)) localStorage.removeItem(k);
              }
            } catch { }
            showToast(`已完成校验并同步 ${res.cookieCount || 0} 条 Cookie`);
            invalidateDiscoverCache(sourceItem.id);
            notify();
          }
        }
      });
    }
    showFloatingMenu(x, y, items);
  };

  const render = () => {
    const all = getAllHomeSources();
    const byId = new Map(all.map(s => [s.id, s]));
    const folders = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
    const folderOwner = new Map();
    const orderedAll = [];
    const seenIds = new Set();

    folders.forEach(f => {
      (f.sourceIds || []).forEach(id => {
        const s = byId.get(id);
        if (s && !seenIds.has(id)) {
          seenIds.add(id);
          folderOwner.set(id, f);
          orderedAll.push(s);
        }
      });
    });
    all.forEach(s => {
      if (!seenIds.has(s.id)) orderedAll.push(s);
    });
    const unassignedCount = orderedAll.filter(s => !folderOwner.has(s.id)).length;

    const catChips = folders.length > 0
      ? [
          { id: 'all', label: `全部 (${orderedAll.length})` },
          ...folders.map(f => ({
            id: `fld:${f.id}`,
            label: f.name,
            count: (f.sourceIds || []).filter(id => byId.has(id)).length,
            icon: f.icon
          })),
          ...(unassignedCount > 0 ? [{ id: 'unassigned', label: `未分类 (${unassignedCount})` }] : [])
        ]
      : [
          { id: 'all', label: `全部 (${orderedAll.length})` },
          { id: 'grp:资料库', label: '资料库' },
          { id: 'grp:影视', label: '影视 (JS/VOD)' },
          { id: 'grp:直播', label: '直播' }
        ];

    const filteredRaw = orderedAll.filter(s => {
      if (filter && !s.name.toLowerCase().includes(filter.toLowerCase())) return false;
      if (activeCat === 'all') return true;
      if (activeCat.startsWith('fld:')) {
        const fid = activeCat.slice(4);
        const f = folders.find(x => x.id === fid);
        return !!(f && (f.sourceIds || []).includes(s.id));
      }
      if (activeCat === 'unassigned') return !folderOwner.has(s.id);
      if (activeCat === 'grp:资料库') return s.group === '资料库';
      if (activeCat === 'grp:影视') return s.group === 'JS' || s.group === 'VOD';
      if (activeCat === 'grp:直播') return s.group === '直播';
      return true;
    });

    const sortKey = activeCat.startsWith('fld:') ? activeCat : 'all';
    const curFolderObj = activeCat.startsWith('fld:') ? folders.find(x => x.id === activeCat.slice(4)) : null;
    const sortPref = getSourceSortPref(sortKey);
    const filtered = sortSourcesList(filteredRaw, sortKey, curFolderObj ? curFolderObj.sourceIds : state.settings.allSourceOrder);
    const canDragHere = !filter && (activeCat === 'all' || !!curFolderObj);
    const layoutMode = state.settings.sourceSheetLayout || 'card';
    const gridCls = layoutMode === 'list' ? 'launcher-grid is-list' : (layoutMode === 'compact' ? 'launcher-grid is-compact' : 'launcher-grid');

    const renderCard = (item) => {
      const active = state.settings.homeSourceId === item.id;
      const pinned = isSourcePinned(item.id);
      const abnormal = isSourceAbnormal(item);
      const ms = item.data?.lastCheck?.ok ? item.data.lastCheck.ms : null;
      const owner = folderOwner.get(item.id);
      const subLabel = (activeCat === 'all' && owner) ? owner.name : item.group;

      if (layoutMode === 'compact') {
        return `
          <div class="launcher-item is-compact ${active ? 'is-active' : ''}" data-pick-source="${escapeAttr(item.id)}" ${canDragHere ? 'draggable="true"' : ''} style="${abnormal ? 'opacity:0.6;' : ''}" title="${escapeAttr(item.name)}">
            ${renderSourceIconHtml(item, 42)}
            <div style="width:100%;font-size:12px;font-weight:600;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;">
              ${pinned ? '📌 ' : ''}${escapeHtml(item.name)}
            </div>
            <button class="launcher-item-move" data-pin-source="${escapeAttr(item.id)}" style="right:42px;${pinned ? 'opacity:1;color:var(--accent-primary);' : ''}" title="${pinned ? '取消置顶' : '固定置顶'}">${pinned ? '已钉' : '置顶'}</button>
            <button class="launcher-item-move" data-move-source="${escapeAttr(item.id)}" title="归类到分类">归类</button>
          </div>
        `;
      }

      return `
        <div class="launcher-item ${layoutMode === 'list' ? 'is-list' : ''} ${active ? 'is-active' : ''}" data-pick-source="${escapeAttr(item.id)}" ${canDragHere ? 'draggable="true"' : ''} style="${abnormal ? 'opacity:0.62;' : ''}">
          ${renderSourceIconHtml(item, layoutMode === 'list' ? 32 : 36)}
          <div style="min-width:0;flex:1;${layoutMode === 'list' ? 'display:flex;align-items:center;justify-content:space-between;gap:10px;' : ''}">
            <div style="display:flex;align-items:center;gap:4px;min-width:0;">
              ${pinned ? `<span style="color:var(--accent-primary);font-size:11px;flex:0 0 auto;" title="固定置顶">📌</span>` : ''}
              <span style="font-size:13.5px;font-weight:600;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(item.name)}</span>
            </div>
            <div style="display:flex;align-items:center;gap:5px;${layoutMode === 'list' ? 'margin-top:0;flex:0 0 auto;' : 'margin-top:4px;'}overflow:hidden;">
              <span class="launcher-badge" style="${owner && activeCat === 'all' ? 'color:var(--accent-primary);' : ''}">${escapeHtml(subLabel)}</span>
              ${abnormal ? `<span class="launcher-badge" style="color:var(--accent-danger);background:rgba(242,109,109,0.14);">异常</span>` : (ms ? `<span class="launcher-badge">${ms}ms</span>` : '')}
            </div>
          </div>
          <button class="launcher-item-move" data-pin-source="${escapeAttr(item.id)}" style="right:48px;${pinned ? 'opacity:1;color:var(--accent-primary);' : ''}" title="${pinned ? '取消置顶' : '固定置顶'}">${pinned ? '已钉' : '置顶'}</button>
          <button class="launcher-item-move" data-move-source="${escapeAttr(item.id)}" title="归类到分类">归类</button>
        </div>
      `;
    };

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="source-sheet-backdrop">
        <div class="launcher-card">
          <div class="launcher-head">
            <div style="display:flex;align-items:center;gap:10px;">
              <span style="font-size:16px;font-weight:800;">全部内容源</span>
              <span class="launcher-badge">${all.length} 个可用</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <button class="btn-tonal-pill" id="source-sheet-manage" style="height:32px;padding:0 14px;font-size:12.5px;">管理收纳</button>
              <button class="circle-icon-btn" id="source-sheet-close" style="width:32px;height:32px;">✕</button>
            </div>
          </div>
          <div class="launcher-toolbar">
            <div class="search-pill-box" style="width:230px;height:34px;flex:0 0 auto;">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input id="source-sheet-search" type="text" placeholder="搜索内容源..." value="${escapeAttr(filter)}" />
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;">
              ${catChips.map(c => `
                <button class="chip-btn ${activeCat === c.id ? 'is-active' : ''}" data-launch-cat="${escapeAttr(c.id)}" style="height:30px;font-size:12px;display:inline-flex;align-items:center;gap:5px;">
                  ${c.icon ? renderFolderIconHtml(c.icon, 14) : ''}
                  <span>${escapeHtml(c.label)}${c.count !== undefined ? ` (${c.count})` : ''}</span>
                </button>
              `).join('')}
            </div>
          </div>
          <div class="launcher-toolbar" style="padding:8px 20px;justify-content:space-between;">
            <div class="sort-toolbar-mini">
              <span style="font-size:11.5px;color:var(--text-muted);margin-right:2px;">排序：</span>
              ${[['latency', '按延迟'], ['name', '按名称'], ['imported', '按导入时间']].map(([m, l]) =>
                `<button class="sort-pill-btn ${sortPref.mode === m ? 'is-active' : ''}" data-sheet-sort="${m}">${l}</button>`
              ).join('')}
              <span style="font-size:11px;color:var(--text-muted);margin-left:6px;">${canDragHere ? '可直接拖动排序' : '切换到全部分类或自定义分类可拖动排序'}</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <div class="seg-control" id="sheet-view-mode">
                ${[['card', '卡片'], ['list', '列表'], ['compact', '图标']].map(([m, l]) =>
                  `<button class="seg-btn ${layoutMode === m ? 'is-active' : ''}" data-sheet-layout="${m}">${l}</button>`
                ).join('')}
              </div>
              <button class="sort-pill-btn ${sortPref.abnormalBottom ? 'is-active' : ''}" id="sheet-abnormal-bottom">异常源置底</button>
            </div>
          </div>
          <div class="launcher-body">
            ${filtered.length > 0
              ? `<div class="${gridCls}">${filtered.map(renderCard).join('')}</div>`
              : `<div style="text-align:center;color:var(--text-secondary);padding:48px 0;">没有匹配的内容源</div>`}
          </div>
        </div>
      </div>
    `;

    modalRoot.querySelector('#source-sheet-manage')?.addEventListener('click', () => openFolderManagerModal());
    modalRoot.querySelector('#source-sheet-close')?.addEventListener('click', close);
    modalRoot.querySelector('#source-sheet-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'source-sheet-backdrop') close();
    });
    modalRoot.querySelectorAll('[data-launch-cat]').forEach(btn => btn.addEventListener('click', () => {
      activeCat = btn.dataset.launchCat;
      render();
    }));
    const input = modalRoot.querySelector('#source-sheet-search');
    input?.addEventListener('input', (e) => {
      filter = e.target.value;
      render();
      const nextInput = modalRoot.querySelector('#source-sheet-search');
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(filter.length, filter.length);
      }
    });
    modalRoot.querySelectorAll('[data-sheet-sort]').forEach(btn => btn.addEventListener('click', async () => {
      const m = btn.dataset.sheetSort;
      await setSourceSortPref(sortKey, { mode: sortPref.mode === m ? 'manual' : m });
      render();
    }));
    modalRoot.querySelector('#sheet-abnormal-bottom')?.addEventListener('click', async () => {
      await setSourceSortPref(sortKey, { abnormalBottom: !sortPref.abnormalBottom });
      render();
    });
    modalRoot.querySelectorAll('[data-sheet-layout]').forEach(btn => btn.addEventListener('click', async () => {
      await saveSettings({ sourceSheetLayout: btn.dataset.sheetLayout }, true);
      render();
    }));
    modalRoot.querySelectorAll('[data-pin-source]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const sid = btn.dataset.pinSource;
        const nowPinned = await togglePinSource(sid);
        showToast(nowPinned ? '已固定置顶' : '已取消置顶');
        render();
      });
    });
    modalRoot.querySelectorAll('[data-move-source]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = all.find(x => x.id === btn.dataset.moveSource);
        if (item) {
          const r = btn.getBoundingClientRect();
          openAssignMenu(r.left, r.bottom + 4, item);
        }
      });
    });
    modalRoot.querySelectorAll('[data-pick-source]').forEach(card => {
      const sid = card.dataset.pickSource;
      const item = all.find(x => x.id === sid);
      if (canDragHere) {
        card.addEventListener('dragstart', () => { dragCardId = sid; card.style.opacity = '0.45'; });
        card.addEventListener('dragend', () => {
          dragCardId = null;
          card.style.opacity = '';
          modalRoot.querySelectorAll('.launcher-item.is-drag-over').forEach(el => el.classList.remove('is-drag-over'));
        });
        card.addEventListener('dragover', (e) => {
          e.preventDefault();
          if (dragCardId && dragCardId !== sid) card.classList.add('is-drag-over');
        });
        card.addEventListener('dragleave', () => card.classList.remove('is-drag-over'));
        card.addEventListener('drop', async (e) => {
          e.preventDefault();
          card.classList.remove('is-drag-over');
          if (!dragCardId || dragCardId === sid) return;
          if (curFolderObj) {
            const ids = filtered.map(x => x.id);
            const from = ids.indexOf(dragCardId);
            const to = ids.indexOf(sid);
            if (from >= 0 && to >= 0) {
              ids.splice(from, 1);
              ids.splice(to, 0, dragCardId);
              const nextFolders = folders.map(f => f.id === curFolderObj.id ? { ...f, sourceIds: ids } : f);
              await setSourceSortPref(sortKey, { mode: 'manual' });
              await saveSettings({ sourceFolders: nextFolders });
              render();
            }
          } else {
            const ids = filtered.map(x => x.id);
            const from = ids.indexOf(dragCardId);
            const to = ids.indexOf(sid);
            if (from >= 0 && to >= 0) {
              ids.splice(from, 1);
              ids.splice(to, 0, dragCardId);
              await setSourceSortPref(sortKey, { mode: 'manual' });
              await saveSettings({ allSourceOrder: ids });
              render();
            }
          }
        });
      }
      card.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (item) openAssignMenu(e.clientX, e.clientY, item);
      });
      card.addEventListener('click', async () => {
        close();
        await saveSettings({ homeSourceId: sid });
        state.tab = 'discover';
        state.route = null;
        notify();
      });
    });
  };

  function close() {
    modalRoot.innerHTML = '';
  }

  render();
}

// =========================================================
// 2. Two-Column Folder Manager Workbench
// =========================================================
export function openFolderManagerModal(initialEditId = null, preAssignSourceId = null) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  let folders = JSON.parse(JSON.stringify(Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : []));
  let selectedId = '__all__';
  let editing = null; // { id, name, icon, collapsed, sourceIds: string[], isNew }
  let poolFilter = '';
  let viewTab = 'sort'; // sort | pick
  let pickScope = 'all'; // all | unassigned
  let iconPickerOpen = false;
  let dragSid = null;

  const hasSource = (id) => !!(editing && editing.sourceIds.includes(id));
  const addSourceId = (id) => { if (editing && !editing.sourceIds.includes(id)) editing.sourceIds.push(id); };
  const removeSourceId = (id) => { if (editing) editing.sourceIds = editing.sourceIds.filter(x => x !== id); };

  const loadFolderIntoEditor = (f, isNew = false) => {
    selectedId = f.id;
    iconPickerOpen = false;
    poolFilter = '';
    editing = {
      id: f.id,
      name: f.name || '',
      icon: f.icon || 'folder',
      collapsed: !!f.collapsed,
      sourceIds: [...new Set(f.sourceIds || [])],
      isNew
    };
    viewTab = (!isNew && editing.sourceIds.length > 0) ? 'sort' : 'pick';
  };

  if (initialEditId === '__new__') {
    loadFolderIntoEditor({
      id: 'fld_' + Date.now().toString(36),
      name: '',
      icon: 'folder',
      collapsed: false,
      sourceIds: preAssignSourceId ? [preAssignSourceId] : []
    }, true);
  } else if (initialEditId && initialEditId !== '__all__') {
    const found = folders.find(x => x.id === initialEditId);
    if (found) loadFolderIntoEditor(found, false);
  }

  const persist = async () => {
    await saveSettings({ sourceFolders: folders });
  };

  const commitEditing = async (showSavedToast = false) => {
    if (!editing || editing.isNew) return;
    const cleanName = (editing.name || '').trim();
    if (!cleanName) return;
    const pickedIds = [...editing.sourceIds];
    const pickedSet = new Set(pickedIds);
    for (const f of folders) {
      if (f.id !== editing.id) {
        f.sourceIds = (f.sourceIds || []).filter(id => !pickedSet.has(id));
      }
    }
    const entry = {
      id: editing.id,
      name: cleanName,
      icon: editing.icon || 'folder',
      collapsed: editing.collapsed,
      sourceIds: pickedIds
    };
    const idx = folders.findIndex(x => x.id === editing.id);
    if (idx >= 0) folders[idx] = entry;
    await persist();
    if (showSavedToast) showToast(`已保存分类「${cleanName}」`);
  };

  const smartGroup = async () => {
    const allSources = getAllHomeSources();
    const assigned = new Set();
    folders.forEach(f => (f.sourceIds || []).forEach(id => assigned.add(id)));

    const buckets = [
      { key: 'movie', name: '常用影视', icon: 'movie', match: s => s.group === 'JS' || s.group === 'VOD' },
      { key: 'tv', name: '电视直播', icon: 'tv', match: s => s.group === '直播' },
      { key: 'lib', name: '资料与音频', icon: 'music', match: s => s.group === '资料库' }
    ];

    let created = 0;
    for (const b of buckets) {
      const ids = allSources.filter(s => !assigned.has(s.id) && b.match(s)).map(s => s.id);
      if (ids.length === 0) continue;
      let target = folders.find(f => f.name === b.name);
      if (!target) {
        target = { id: 'fld_' + b.key + '_' + Date.now().toString(36), name: b.name, icon: b.icon, collapsed: false, sourceIds: [] };
        folders.push(target);
        created++;
      }
      target.sourceIds = [...new Set([...(target.sourceIds || []), ...ids])];
      ids.forEach(id => assigned.add(id));
    }
    await persist();
    if (folders.length > 0 && !editing) loadFolderIntoEditor(folders[0], false);
    else if (editing) {
      const synced = folders.find(x => x.id === editing.id);
      if (synced) loadFolderIntoEditor(synced, false);
    }
    showToast(created > 0 ? `已智能生成 ${created} 个分类` : '已将未分类源归入对应分组');
    render(false);
  };

  const render = (preserveScroll = true) => {
    const prevPoolScroll = preserveScroll ? (modalRoot.querySelector('#fld-pool-scroll')?.scrollTop || 0) : 0;
    const prevListScroll = preserveScroll ? (modalRoot.querySelector('#fld-list-scroll')?.scrollTop || 0) : 0;

    const allSources = getAllHomeSources();
    const byId = new Map(allSources.map(s => [s.id, s]));
    const ownerMap = new Map();
    folders.forEach(f => {
      if (!editing || f.id !== editing.id) {
        (f.sourceIds || []).forEach(id => ownerMap.set(id, f.name));
      }
    });

    const isAllView = selectedId === '__all__' && !editing;
    const activeSortKey = isAllView ? 'all' : (editing ? `fld:${editing.id}` : 'all');
    const activeSortPref = getSourceSortPref(activeSortKey);

    const allSortedRaw = sortSourcesList(allSources, 'all', state.settings.allSourceOrder);
    const allSortedList = allSortedRaw.filter(s => !poolFilter || s.name.toLowerCase().includes(poolFilter.toLowerCase()));

    const sortListRaw = editing
      ? sortSourcesList(editing.sourceIds.map(id => byId.get(id)).filter(Boolean), `fld:${editing.id}`, editing.sourceIds)
      : [];
    const sortList = sortListRaw.filter(s => !poolFilter || s.name.toLowerCase().includes(poolFilter.toLowerCase()));

    const pickList = editing
      ? allSources.filter(s => {
          if (poolFilter && !s.name.toLowerCase().includes(poolFilter.toLowerCase())) return false;
          if (pickScope === 'unassigned') return !ownerMap.has(s.id) && !hasSource(s.id);
          return true;
        })
      : [];

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="fld-bd">
        <div class="folder-desk-card">
          <div class="launcher-head">
            <div style="display:flex;align-items:center;gap:10px;">
              <span style="font-size:16px;font-weight:800;">内容源分类收纳</span>
              <span class="launcher-badge">修改即时同步到侧边栏与内容源</span>
            </div>
            <button class="btn-tonal-pill" id="fld-close" style="height:32px;padding:0 16px;font-size:12.5px;">完成</button>
          </div>
          <div class="folder-desk-body">
            <div class="folder-list-pane">
              <div style="padding:12px 10px 8px;display:flex;gap:6px;">
                <button class="btn-primary-pill" id="fld-new" style="flex:1;height:32px;font-size:12.5px;padding:0 10px;">+ 新建分类</button>
                <button class="btn-tonal-pill" id="fld-smart" style="height:32px;font-size:12px;padding:0 10px;" title="按影视/直播/资料库自动归类">智能分组</button>
              </div>
              <div class="folder-list-scroll" id="fld-list-scroll">
                <div class="folder-nav-item ${isAllView ? 'is-active' : ''}" data-fld-select="__all__">
                  ${renderFolderIconHtml('star', 24)}
                  <div style="min-width:0;flex:1;">
                    <div style="font-size:13px;font-weight:700;color:var(--text-primary);">全部源</div>
                    <div style="font-size:11px;color:var(--text-muted);">${allSources.length} 个源 · 全局排序</div>
                  </div>
                </div>
                <div style="height:1px;background:var(--border-subtle);margin:4px 4px;"></div>
                ${folders.length === 0 && !editing
                  ? `<div style="text-align:center;color:var(--text-muted);font-size:12px;padding:24px 12px;">暂无自定义分类<br/>点上方「+ 新建分类」或「智能分组」</div>`
                  : folders.map((f, i) => `
                    <div class="folder-nav-item ${selectedId === f.id ? 'is-active' : ''}" data-fld-select="${escapeAttr(f.id)}">
                      ${renderFolderIconHtml(f.icon, 24)}
                      <div style="min-width:0;flex:1;">
                        <div style="font-size:13px;font-weight:600;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(f.name)}</div>
                        <div style="font-size:11px;color:var(--text-muted);">${(f.sourceIds || []).length} 个源</div>
                      </div>
                      <div class="folder-nav-actions">
                        ${i > 0 ? `<button class="btn-tonal-pill" data-fld-up="${i}" style="height:24px;padding:0 6px;font-size:11px;" title="上移">↑</button>` : ''}
                        ${i < folders.length - 1 ? `<button class="btn-tonal-pill" data-fld-down="${i}" style="height:24px;padding:0 6px;font-size:11px;" title="下移">↓</button>` : ''}
                        <button class="btn-tonal-pill" data-fld-del="${escapeAttr(f.id)}" style="height:24px;padding:0 7px;font-size:11px;color:var(--accent-danger);" title="解散">✕</button>
                      </div>
                    </div>
                  `).join('')}
                ${editing?.isNew ? `
                  <div class="folder-nav-item is-active">
                    ${renderFolderIconHtml(editing.icon, 24)}
                    <div style="min-width:0;flex:1;">
                      <div style="font-size:13px;font-weight:600;color:var(--accent-primary);">${escapeHtml(editing.name || '新分类（未创建）')}</div>
                      <div style="font-size:11px;color:var(--text-muted);">${editing.sourceIds.length} 个源</div>
                    </div>
                  </div>
                ` : ''}
              </div>
            </div>

            <div class="folder-edit-pane">
              ${editing ? `
                <div class="folder-edit-head">
                  <button class="folder-icon-btn" id="fld-icon-toggle" title="更换图标">${renderFolderIconHtml(editing.icon, 22)}</button>
                  <input id="fld-name-inp" class="set-input" style="flex:1;height:38px;font-size:14px;font-weight:600;" placeholder="输入分类名称，例如：常用影视、动漫追番" value="${escapeAttr(editing.name)}" />
                  ${editing.isNew
                    ? `<button class="btn-primary-pill" id="fld-save" style="height:38px;padding:0 18px;flex:0 0 auto;">创建分类</button>`
                    : `<span class="launcher-badge" style="padding:5px 10px;color:#67cf90;background:rgba(103,207,144,0.12);">✓ 已实时同步</span>`}
                  ${iconPickerOpen ? `
                    <div class="folder-icon-popover" id="fld-icon-pop">
                      <div style="font-size:12px;font-weight:700;color:var(--text-secondary);">选择内置图标</div>
                      <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        ${FOLDER_PRESET_ICONS.map(p => `
                          <button class="chip-btn ${editing.icon === p.id ? 'is-active' : ''}" data-fld-preset="${p.id}" style="height:32px;padding:0 9px;display:inline-flex;align-items:center;gap:4px;">
                            ${renderFolderIconHtml(p.id, 16)}
                            <span style="font-size:11.5px;">${p.label}</span>
                          </button>
                        `).join('')}
                      </div>
                      <div style="font-size:12px;color:var(--text-secondary);">或输入 Emoji / 图片链接</div>
                      <div style="display:flex;gap:6px;">
                        <input id="fld-icon-inp" class="set-input" style="flex:1;" placeholder="🎬 或 https://..." value="${escapeAttr(FOLDER_PRESET_ICONS.some(p => p.id === editing.icon) ? '' : editing.icon)}" />
                        <button class="btn-tonal-pill" id="fld-icon-apply" style="height:34px;padding:0 12px;font-size:12px;">确定</button>
                      </div>
                    </div>
                  ` : ''}
                </div>

                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
                  <div class="folder-seg-tabs">
                    <button class="folder-seg-btn ${viewTab === 'sort' ? 'is-active' : ''}" data-fld-tab="sort">组内排序 (${editing.sourceIds.length})</button>
                    <button class="folder-seg-btn ${viewTab === 'pick' ? 'is-active' : ''}" data-fld-tab="pick">勾选管理</button>
                  </div>
                  <div class="search-pill-box" style="width:210px;height:32px;flex:0 0 auto;">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                    <input id="fld-pool-search" type="text" placeholder="搜索内容源..." value="${escapeAttr(poolFilter)}" />
                  </div>
                </div>

                ${viewTab === 'pick' ? `
                  <div style="display:flex;align-items:center;gap:6px;">
                    <button class="chip-btn ${pickScope === 'all' ? 'is-active' : ''}" data-pick-scope="all" style="height:26px;font-size:11.5px;">全部 (${allSources.length})</button>
                    <button class="chip-btn ${pickScope === 'unassigned' ? 'is-active' : ''}" data-pick-scope="unassigned" style="height:26px;font-size:11.5px;">仅看未分类</button>
                    <div style="margin-left:auto;display:flex;gap:6px;">
                      <button class="btn-tonal-pill" id="fld-pick-all" style="height:26px;padding:0 10px;font-size:11.5px;">全选当前</button>
                      <button class="btn-tonal-pill" id="fld-clear-sel" style="height:26px;padding:0 10px;font-size:11.5px;">清空本组</button>
                    </div>
                  </div>
                ` : ''}

                <div class="folder-src-scroll" id="fld-pool-scroll">
                  ${viewTab === 'sort' ? `
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
                      <div class="sort-toolbar-mini">
                        ${[['latency', '按延迟'], ['name', '按名称'], ['imported', '按导入时间']].map(([m, l]) =>
                          `<button class="sort-pill-btn ${activeSortPref.mode === m ? 'is-active' : ''}" data-mgr-sort="${m}">${l}</button>`
                        ).join('')}
                      </div>
                      <button class="sort-pill-btn ${activeSortPref.abnormalBottom ? 'is-active' : ''}" id="mgr-abnormal-bottom">异常源置底</button>
                    </div>
                    ${sortList.length === 0
                      ? `<div style="text-align:center;color:var(--text-muted);padding:48px 0;">当前分类还没有内容源<br/><span style="font-size:12px;">请切换到「勾选管理」添加内容源</span></div>`
                      : sortList.map((s, idx) => {
                        const pinned = isSourcePinned(s.id);
                        const abnormal = isSourceAbnormal(s);
                        const ms = s.data?.lastCheck?.ok ? s.data.lastCheck.ms : null;
                        return `
                        <div class="folder-sort-row" data-sort-card="${escapeAttr(s.id)}" draggable="true" style="${abnormal ? 'opacity:0.65;' : ''}">
                          <span class="folder-drag-handle" title="按住拖动排序">⋮⋮</span>
                          <span class="folder-rank-num">${idx + 1}</span>
                          ${renderSourceIconHtml(s, 24)}
                          <div style="min-width:0;flex:1;display:flex;align-items:center;gap:6px;">
                            <span style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(s.name)}</span>
                            <span class="launcher-badge">${escapeHtml(s.group)}</span>
                            ${abnormal ? `<span class="launcher-badge" style="color:var(--accent-danger);background:rgba(242,109,109,0.14);">异常</span>` : (ms ? `<span class="launcher-badge">${ms}ms</span>` : '')}
                          </div>
                          <div style="display:flex;gap:4px;flex:0 0 auto;">
                            <button class="folder-sort-btn" data-src-pin="${escapeAttr(s.id)}" style="${pinned ? 'background:var(--accent-tint);color:var(--accent-primary);font-weight:700;' : ''}" title="跨排序固定置顶">${pinned ? '📌 已置顶' : '固定置顶'}</button>
                            ${idx > 0 ? `<button class="folder-sort-btn" data-src-up="${escapeAttr(s.id)}" title="上移一位">↑</button>` : ''}
                            ${idx < sortList.length - 1 ? `<button class="folder-sort-btn" data-src-down="${escapeAttr(s.id)}" title="下移一位">↓</button>` : ''}
                            <button class="folder-sort-btn is-danger" data-src-rem="${escapeAttr(s.id)}" title="移出当前分类">移出</button>
                          </div>
                        </div>`;
                      }).join('')}
                  ` : `
                    <div class="folder-src-grid">
                      ${pickList.map(s => {
                        const checked = hasSource(s.id);
                        const ownerName = ownerMap.get(s.id);
                        return `
                          <div class="folder-src-card ${checked ? 'is-checked' : ''}" data-fld-card="${escapeAttr(s.id)}">
                            <input type="checkbox" ${checked ? 'checked' : ''} style="width:15px;height:15px;accent-color:var(--accent-primary);pointer-events:none;flex:0 0 auto;" />
                            ${renderSourceIconHtml(s, 24)}
                            <div style="min-width:0;flex:1;">
                              <div style="font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(s.name)}</div>
                              <div style="display:flex;align-items:center;gap:4px;margin-top:2px;">
                                <span style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(s.group)}</span>
                                ${ownerName && !checked ? `<span class="folder-src-owner">已在：${escapeHtml(ownerName)}</span>` : ''}
                              </div>
                            </div>
                          </div>
                        `;
                      }).join('')}
                    </div>
                    ${pickList.length === 0 ? `<div style="text-align:center;color:var(--text-muted);padding:40px 0;">当前筛选条件下无内容源</div>` : ''}
                  `}
                </div>
              ` : `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
                  <div>
                    <div style="font-size:15px;font-weight:700;">全部源排序管理</div>
                    <div style="font-size:12px;color:var(--text-muted);">独立记忆「全部源」排序，固定置顶项在所有排序模式下始终靠前</div>
                  </div>
                  <div class="search-pill-box" style="width:210px;height:32px;flex:0 0 auto;">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                    <input id="fld-all-search" type="text" placeholder="搜索全部源..." value="${escapeAttr(poolFilter)}" />
                  </div>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <div class="sort-toolbar-mini">
                    ${[['latency', '按延迟'], ['name', '按名称'], ['imported', '按导入时间']].map(([m, l]) =>
                      `<button class="sort-pill-btn ${activeSortPref.mode === m ? 'is-active' : ''}" data-mgr-sort="${m}">${l}</button>`
                    ).join('')}
                  </div>
                  <button class="sort-pill-btn ${activeSortPref.abnormalBottom ? 'is-active' : ''}" id="mgr-abnormal-bottom">异常源置底</button>
                </div>
                <div class="folder-src-scroll" id="fld-pool-scroll">
                  ${allSortedList.map((s, idx) => {
                    const pinned = isSourcePinned(s.id);
                    const abnormal = isSourceAbnormal(s);
                    const ms = s.data?.lastCheck?.ok ? s.data.lastCheck.ms : null;
                    return `
                      <div class="folder-sort-row" data-all-sort-card="${escapeAttr(s.id)}" draggable="true" style="${abnormal ? 'opacity:0.65;' : ''}">
                        <span class="folder-drag-handle" title="按住拖动排序">⋮⋮</span>
                        <span class="folder-rank-num">${idx + 1}</span>
                        ${renderSourceIconHtml(s, 24)}
                        <div style="min-width:0;flex:1;display:flex;align-items:center;gap:6px;">
                          <span style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(s.name)}</span>
                          <span class="launcher-badge">${escapeHtml(s.group)}</span>
                          ${abnormal ? `<span class="launcher-badge" style="color:var(--accent-danger);background:rgba(242,109,109,0.14);">异常</span>` : (ms ? `<span class="launcher-badge">${ms}ms</span>` : '')}
                        </div>
                        <div style="display:flex;gap:4px;flex:0 0 auto;">
                          <button class="folder-sort-btn" data-src-pin="${escapeAttr(s.id)}" style="${pinned ? 'background:var(--accent-tint);color:var(--accent-primary);font-weight:700;' : ''}" title="跨排序固定置顶">${pinned ? '📌 已置顶' : '固定置顶'}</button>
                          ${idx > 0 ? `<button class="folder-sort-btn" data-all-up="${escapeAttr(s.id)}" title="上移一位">↑</button>` : ''}
                          ${idx < allSortedList.length - 1 ? `<button class="folder-sort-btn" data-all-down="${escapeAttr(s.id)}" title="下移一位">↓</button>` : ''}
                        </div>
                      </div>
                    `;
                  }).join('')}
                </div>
              `}
            </div>
          </div>
        </div>
      </div>
    `;

    if (preserveScroll) {
      const nextPool = modalRoot.querySelector('#fld-pool-scroll');
      if (nextPool) nextPool.scrollTop = prevPoolScroll;
      const nextList = modalRoot.querySelector('#fld-list-scroll');
      if (nextList) nextList.scrollTop = prevListScroll;
    }

    const closeModal = () => { modalRoot.innerHTML = ''; };
    modalRoot.querySelector('#fld-close')?.addEventListener('click', closeModal);
    modalRoot.querySelector('#fld-bd')?.addEventListener('click', (e) => { if (e.target.id === 'fld-bd') closeModal(); });
    modalRoot.querySelector('#fld-new')?.addEventListener('click', () => {
      loadFolderIntoEditor({ id: 'fld_' + Date.now().toString(36), name: '', icon: 'folder', collapsed: false, sourceIds: [] }, true);
      render(false);
      modalRoot.querySelector('#fld-name-inp')?.focus();
    });
    modalRoot.querySelector('#fld-smart')?.addEventListener('click', smartGroup);

    modalRoot.querySelectorAll('[data-fld-select]').forEach(el => el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const sid = el.dataset.fldSelect;
      if (sid === '__all__') {
        selectedId = '__all__';
        editing = null;
        poolFilter = '';
        render(false);
        return;
      }
      const f = folders.find(x => x.id === sid);
      if (f) { loadFolderIntoEditor(f, false); render(false); }
    }));
    modalRoot.querySelectorAll('[data-fld-up]').forEach(btn => btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const i = Number(btn.dataset.fldUp);
      if (i > 0) {
        [folders[i - 1], folders[i]] = [folders[i], folders[i - 1]];
        await persist();
        render(true);
      }
    }));
    modalRoot.querySelectorAll('[data-fld-down]').forEach(btn => btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const i = Number(btn.dataset.fldDown);
      if (i < folders.length - 1) {
        [folders[i], folders[i + 1]] = [folders[i + 1], folders[i]];
        await persist();
        render(true);
      }
    }));
      modalRoot.querySelectorAll('[data-fld-del]').forEach(btn => btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const f = folders.find(x => x.id === btn.dataset.fldDel);
      if (!f || !await showConfirmDialog({ title: '解散分类', message: `确定解散分类「${f.name}」？（内容源不会被删除，仅放回未分类）`, confirmText: '解散', danger: true })) return;
      folders = folders.filter(x => x.id !== f.id);
      if (selectedId === f.id) {
        selectedId = '__all__';
        editing = null;
      }
      await persist();
      showToast(`已解散分类「${f.name}」`);
      render(false);
    }));

    modalRoot.querySelectorAll('[data-mgr-sort]').forEach(btn => btn.addEventListener('click', async () => {
      const m = btn.dataset.mgrSort;
      await setSourceSortPref(activeSortKey, { mode: activeSortPref.mode === m ? 'manual' : m });
      render(true);
    }));
    modalRoot.querySelector('#mgr-abnormal-bottom')?.addEventListener('click', async () => {
      await setSourceSortPref(activeSortKey, { abnormalBottom: !activeSortPref.abnormalBottom });
      render(true);
    });
    modalRoot.querySelectorAll('[data-src-pin]').forEach(btn => btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const nowPinned = await togglePinSource(btn.dataset.srcPin);
      showToast(nowPinned ? '已固定置顶' : '已取消置顶');
      render(true);
    }));

    if (isAllView) {
      const allSearch = modalRoot.querySelector('#fld-all-search');
      allSearch?.addEventListener('input', (e) => {
        poolFilter = e.target.value;
        render(false);
        const nextInp = modalRoot.querySelector('#fld-all-search');
        if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(poolFilter.length, poolFilter.length); }
      });
      const moveAllOrder = async (sid, dir) => {
        const ids = allSortedRaw.map(x => x.id);
        const i = ids.indexOf(sid);
        if (i < 0) return;
        if (dir === 'up' && i > 0) [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
        else if (dir === 'down' && i < ids.length - 1) [ids[i], ids[i + 1]] = [ids[i + 1], ids[i]];
        await setSourceSortPref('all', { mode: 'manual' });
        await saveSettings({ allSourceOrder: ids });
        render(true);
      };
      modalRoot.querySelectorAll('[data-all-up]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); moveAllOrder(b.dataset.allUp, 'up'); }));
      modalRoot.querySelectorAll('[data-all-down]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); moveAllOrder(b.dataset.allDown, 'down'); }));
      modalRoot.querySelectorAll('[data-all-sort-card]').forEach(row => {
        const sid = row.dataset.allSortCard;
        row.addEventListener('dragstart', () => { dragSid = sid; row.classList.add('is-dragging'); });
        row.addEventListener('dragend', () => { dragSid = null; row.classList.remove('is-dragging'); modalRoot.querySelectorAll('.is-drag-over').forEach(el => el.classList.remove('is-drag-over')); });
        row.addEventListener('dragover', (e) => { e.preventDefault(); if (dragSid && dragSid !== sid) row.classList.add('is-drag-over'); });
        row.addEventListener('dragleave', () => row.classList.remove('is-drag-over'));
        row.addEventListener('drop', async (e) => {
          e.preventDefault();
          row.classList.remove('is-drag-over');
          if (!dragSid || dragSid === sid) return;
          const ids = allSortedRaw.map(x => x.id);
          const from = ids.indexOf(dragSid);
          const to = ids.indexOf(sid);
          if (from >= 0 && to >= 0) {
            ids.splice(from, 1);
            ids.splice(to, 0, dragSid);
            await setSourceSortPref('all', { mode: 'manual' });
            await saveSettings({ allSourceOrder: ids });
            render(true);
          }
        });
      });
    }

    if (editing) {
      modalRoot.querySelector('#fld-icon-toggle')?.addEventListener('click', () => { iconPickerOpen = !iconPickerOpen; render(true); });
      modalRoot.querySelector('#fld-name-inp')?.addEventListener('input', (e) => { editing.name = e.target.value; });
      modalRoot.querySelector('#fld-name-inp')?.addEventListener('change', async () => {
        if (!editing.isNew && editing.name.trim()) {
          await commitEditing(false);
          render(true);
        }
      });
      modalRoot.querySelectorAll('[data-fld-preset]').forEach(btn => btn.addEventListener('click', async () => {
        editing.icon = btn.dataset.fldPreset;
        iconPickerOpen = false;
        await commitEditing(false);
        render(true);
      }));
      modalRoot.querySelector('#fld-icon-apply')?.addEventListener('click', async () => {
        const v = (modalRoot.querySelector('#fld-icon-inp')?.value || '').trim();
        if (v) editing.icon = v;
        iconPickerOpen = false;
        await commitEditing(false);
        render(true);
      });

      modalRoot.querySelectorAll('[data-fld-tab]').forEach(btn => btn.addEventListener('click', () => {
        viewTab = btn.dataset.fldTab;
        render(false);
      }));
      modalRoot.querySelectorAll('[data-pick-scope]').forEach(btn => btn.addEventListener('click', () => {
        pickScope = btn.dataset.pickScope;
        render(false);
      }));

      const poolSearch = modalRoot.querySelector('#fld-pool-search');
      poolSearch?.addEventListener('input', (e) => {
        poolFilter = e.target.value;
        render(false);
        const nextInp = modalRoot.querySelector('#fld-pool-search');
        if (nextInp) {
          nextInp.focus();
          nextInp.setSelectionRange(poolFilter.length, poolFilter.length);
        }
      });
      modalRoot.querySelector('#fld-pick-all')?.addEventListener('click', async () => {
        pickList.forEach(s => addSourceId(s.id));
        await commitEditing(false);
        render(true);
      });
      modalRoot.querySelector('#fld-clear-sel')?.addEventListener('click', async () => {
        editing.sourceIds = [];
        await commitEditing(false);
        render(true);
      });

      const moveInFolder = async (sid, targetMode) => {
        const arr = sortListRaw.map(x => x.id);
        const i = arr.indexOf(sid);
        if (i < 0) return;
        if (targetMode === 'top' && i > 0) {
          arr.splice(i, 1);
          arr.unshift(sid);
        } else if (targetMode === 'up' && i > 0) {
          [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
        } else if (targetMode === 'down' && i < arr.length - 1) {
          [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]];
        }
        editing.sourceIds = arr;
        await setSourceSortPref(`fld:${editing.id}`, { mode: 'manual' });
        await commitEditing(false);
        render(true);
      };
      modalRoot.querySelectorAll('[data-src-top]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); moveInFolder(b.dataset.srcTop, 'top'); }));
      modalRoot.querySelectorAll('[data-src-up]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); moveInFolder(b.dataset.srcUp, 'up'); }));
      modalRoot.querySelectorAll('[data-src-down]').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); moveInFolder(b.dataset.srcDown, 'down'); }));
      modalRoot.querySelectorAll('[data-src-rem]').forEach(b => b.addEventListener('click', async (e) => {
        e.stopPropagation();
        removeSourceId(b.dataset.srcRem);
        await commitEditing(false);
        render(true);
      }));

      // Drag-and-drop in Sort tab
      modalRoot.querySelectorAll('[data-sort-card]').forEach(row => {
        const sid = row.dataset.sortCard;
        row.addEventListener('dragstart', () => {
          dragSid = sid;
          row.classList.add('is-dragging');
        });
        row.addEventListener('dragend', () => {
          dragSid = null;
          row.classList.remove('is-dragging');
          modalRoot.querySelectorAll('.is-drag-over').forEach(el => el.classList.remove('is-drag-over'));
        });
        row.addEventListener('dragover', (e) => {
          e.preventDefault();
          if (dragSid && dragSid !== sid) row.classList.add('is-drag-over');
        });
        row.addEventListener('dragleave', () => row.classList.remove('is-drag-over'));
        row.addEventListener('drop', async (e) => {
          e.preventDefault();
          row.classList.remove('is-drag-over');
          if (!dragSid || dragSid === sid) return;
          const arr = sortListRaw.map(x => x.id);
          const from = arr.indexOf(dragSid);
          const to = arr.indexOf(sid);
          if (from >= 0 && to >= 0) {
            arr.splice(from, 1);
            arr.splice(to, 0, dragSid);
            editing.sourceIds = arr;
            await setSourceSortPref(`fld:${editing.id}`, { mode: 'manual' });
            await commitEditing(false);
            render(true);
          }
        });
      });

      // Local in-place toggle in Pick tab + instant auto-save
      modalRoot.querySelectorAll('[data-fld-card]').forEach(card => {
        const sid = card.dataset.fldCard;
        card.addEventListener('click', async () => {
          const chk = card.querySelector('input[type="checkbox"]');
          if (hasSource(sid)) {
            removeSourceId(sid);
            card.classList.remove('is-checked');
            if (chk) chk.checked = false;
          } else {
            addSourceId(sid);
            card.classList.add('is-checked');
            if (chk) chk.checked = true;
          }
          const sortTabBtn = modalRoot.querySelector('[data-fld-tab="sort"]');
          if (sortTabBtn) sortTabBtn.textContent = `组内排序 (${editing.sourceIds.length})`;
          await commitEditing(false);
          const navCountEl = modalRoot.querySelector(`[data-fld-select="${editing.id}"] div div:last-child`);
          if (navCountEl) navCountEl.textContent = `${editing.sourceIds.length} 个源`;
        });
      });

      modalRoot.querySelector('#fld-save')?.addEventListener('click', async () => {
        const name = (modalRoot.querySelector('#fld-name-inp')?.value || '').trim();
        if (!name) return showToast('请输入分类名称');
        const pickedIds = [...editing.sourceIds];
        const pickedSet = new Set(pickedIds);
        for (const f of folders) {
          if (f.id !== editing.id) {
            f.sourceIds = (f.sourceIds || []).filter(id => !pickedSet.has(id));
          }
        }
        const entry = { id: editing.id, name, icon: editing.icon || 'folder', collapsed: editing.collapsed, sourceIds: pickedIds };
        folders.push(entry);
        editing.isNew = false;
        await persist();
        showToast(`已创建分类「${name}」`);
        render(false);
      });
    }
  };

  render(false);
}

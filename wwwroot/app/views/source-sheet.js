import { state, saveSettings, notify } from '../core/state.js';
import { getAllHomeSources } from '../core/source-runtime.js';
import { showToast } from '../core/bridge.js';
import { escapeHtml, escapeAttr } from '../components/poster-card.js';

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

export function renderFolderIconHtml(icon = 'folder', size = 18) {
  const val = String(icon || 'folder').trim();
  const r = Math.round(size * 0.28);
  const preset = FOLDER_PRESET_ICONS.find(p => p.id === val);
  if (preset) {
    const svgScaled = preset.svg.replace('<svg ', `<svg width="${Math.round(size * 0.72)}" height="${Math.round(size * 0.72)}" `);
    return `<span style="width:${size}px;height:${size}px;border-radius:${r}px;background:rgba(180,197,255,0.14);color:var(--accent-primary);display:inline-grid;place-items:center;flex:0 0 auto;">${svgScaled}</span>`;
  }
  if (/^(https?:\/\/|data:image\/)/i.test(val)) {
    const proxyBase = state.hostPaths?.proxyBaseUrl || '';
    const proxied = proxyBase && /^https?:\/\//i.test(val) && !val.startsWith(proxyBase)
      ? `${proxyBase}/proxy?url=${encodeURIComponent(val)}`
      : '';
    return `
      <span style="width:${size}px;height:${size}px;border-radius:${r}px;overflow:hidden;display:inline-grid;place-items:center;flex:0 0 auto;">
        <img src="${escapeAttr(val)}" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover;display:block;" onerror="if(!this.dataset.proxied&&'${escapeAttr(proxied)}'){this.dataset.proxied='1';this.src='${escapeAttr(proxied)}';return;}this.style.display='none';" />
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

function renderFallbackVideoIcon(size) {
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
  const proxyBase = state.hostPaths?.proxyBaseUrl || '';
  if (iconUrl.includes('a.favicon.im/')) {
    try {
      const u = new URL(iconUrl);
      const rawHost = u.pathname.replace(/^\/+/, '');
      const realHost = REAL_ICON_DOMAIN_MAP[rawHost] || rawHost;
      if (realHost && proxyBase) {
        iconUrl = `${proxyBase}/proxy?url=${encodeURIComponent(`https://www.google.com/s2/favicons?sz=128&domain=${realHost}`)}`;
      }
    } catch { }
  }
  if (iconUrl) {
    const proxied = proxyBase && /^https?:\/\//i.test(iconUrl) && !iconUrl.startsWith(proxyBase)
      ? `${proxyBase}/proxy?url=${encodeURIComponent(iconUrl)}`
      : '';
    return `
      <span style="position:relative;width:${size}px;height:${size}px;border-radius:${r}px;overflow:hidden;display:inline-grid;place-items:center;flex:0 0 auto;">
        <img src="${escapeAttr(iconUrl)}" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover;display:block;" onerror="if(!this.dataset.proxied&&'${escapeAttr(proxied)}'){this.dataset.proxied='1';this.src='${escapeAttr(proxied)}';return;}this.style.display='none';this.nextElementSibling.style.display='grid';" />
        <span style="display:none;width:100%;height:100%;place-items:center;">${renderFallbackVideoIcon(size)}</span>
      </span>
    `;
  }

  return renderFallbackVideoIcon(size);
}

export function openSourceSheet() {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  let filter = '';

  const render = () => {
    const all = getAllHomeSources();
    const filtered = filter
      ? all.filter(s => s.name.toLowerCase().includes(filter.toLowerCase()))
      : all;

    const folders = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
    const byId = new Map(filtered.map(s => [s.id, s]));
    const assigned = new Set();

    const renderRow = (item) => {
      const active = state.settings.homeSourceId === item.id;
      return `
        <div class="grouped-row ${active ? 'is-selected' : ''}" data-pick-source="${escapeHtml(item.id)}">
          <div class="row-icon-box">${renderSourceIconHtml(item, 34)}</div>
          <div class="row-main">
            <div class="row-title">${escapeHtml(item.name)}</div>
          </div>
          <div class="row-trail">
            ${active ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent-primary)" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>` : ''}
          </div>
        </div>
      `;
    };

    let sectionsHtml = '';
    if (folders.length > 0) {
      sectionsHtml = folders.map(f => {
        const items = (f.sourceIds || []).map(id => {
          const s = byId.get(id);
          if (s) assigned.add(id);
          return s;
        }).filter(Boolean);
        if (items.length === 0) return '';
        return `
          <div class="group-label" style="display:flex;align-items:center;gap:6px;">${renderFolderIconHtml(f.icon, 16)}<span>${escapeHtml(f.name)} (${items.length})</span></div>
          <div class="grouped-card">${items.map(renderRow).join('')}</div>
        `;
      }).join('');
      const rest = filtered.filter(s => !assigned.has(s.id));
      if (rest.length > 0) {
        sectionsHtml += `<div class="group-label">未分类 (${rest.length})</div><div class="grouped-card">${rest.map(renderRow).join('')}</div>`;
      }
    } else {
      const groups = ['资料库', 'JS', 'VOD', '直播'];
      sectionsHtml = groups.map(g => {
        const items = filtered.filter(x => x.group === g);
        if (items.length === 0) return '';
        return `
          <div class="group-label">${g}</div>
          <div class="grouped-card">${items.map(renderRow).join('')}</div>
        `;
      }).join('');
    }

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="source-sheet-backdrop">
        <div class="sheet-card">
          <div class="sheet-handle"></div>
          <div class="sheet-head">
            <button class="sheet-done-btn" id="source-sheet-manage" style="justify-self:start;">管理收纳</button>
            <div class="sheet-title">内容源</div>
            <button class="sheet-done-btn" id="source-sheet-close">完成</button>
          </div>
          <div class="sheet-body">
            <div class="search-pill-box">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input id="source-sheet-search" type="text" placeholder="查找内容源" value="${escapeHtml(filter)}" />
            </div>
            ${sectionsHtml || `<div style="text-align:center;color:var(--text-secondary);padding:32px 0;">没有匹配的内容源</div>`}
          </div>
        </div>
      </div>
    `;

    modalRoot.querySelector('#source-sheet-manage')?.addEventListener('click', () => {
      openFolderManagerModal();
    });
    modalRoot.querySelector('#source-sheet-close')?.addEventListener('click', close);
    modalRoot.querySelector('#source-sheet-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'source-sheet-backdrop') close();
    });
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
    modalRoot.querySelectorAll('[data-pick-source]').forEach(row => {
      row.addEventListener('click', async () => {
        const id = row.dataset.pickSource;
        close();
        await saveSettings({ homeSourceId: id });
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

export function openFolderManagerModal(initialEditId = null, preAssignSourceId = null) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  let folders = JSON.parse(JSON.stringify(Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : []));
  let editing = null; // { id, name, icon, sourceIds: Set, isNew }

  const startEdit = (f, isNew = false) => {
    editing = {
      id: f.id,
      name: f.name || '',
      icon: f.icon || 'folder',
      collapsed: !!f.collapsed,
      sourceIds: new Set(f.sourceIds || []),
      isNew
    };
    render();
  };

  if (initialEditId === '__new__') {
    startEdit({ id: 'fld_' + Date.now().toString(36), name: '', icon: 'folder', collapsed: false, sourceIds: preAssignSourceId ? [preAssignSourceId] : [] }, true);
  } else if (initialEditId) {
    const found = folders.find(x => x.id === initialEditId);
    if (found) startEdit(found, false);
  }

  const persist = async () => {
    await saveSettings({ sourceFolders: folders });
  };

  const render = () => {
    const allSources = getAllHomeSources();

    if (editing) {
      modalRoot.innerHTML = `
        <div class="modal-backdrop" id="fld-bd">
          <div class="sheet-card">
            <div class="sheet-handle"></div>
            <div class="sheet-head">
              <button class="sheet-done-btn" id="fld-back" style="justify-self:start;">返回</button>
              <div class="sheet-title">${editing.isNew ? '新建分类' : '编辑分类'}</div>
              <button class="circle-icon-btn" id="fld-close" style="width:32px;height:32px;justify-self:end;">✕</button>
            </div>
            <div class="sheet-body" style="display:flex;flex-direction:column;gap:12px;">
              <div>
                <label class="row-sub">分类名称</label>
                <input id="fld-name-inp" class="search-pill-box" style="width:100%;margin-top:4px;color:var(--text-primary);" placeholder="例如：常用影视、动漫追番、直播电台" value="${escapeAttr(editing.name)}" />
              </div>

              <div>
                <label class="row-sub">选择内置图标</label>
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">
                  ${FOLDER_PRESET_ICONS.map(p => `
                    <button class="chip-btn ${editing.icon === p.id ? 'is-active' : ''}" data-fld-preset="${p.id}" style="height:34px;padding:0 10px;display:inline-flex;align-items:center;gap:5px;" title="${p.label}">
                      ${renderFolderIconHtml(p.id, 18)}
                      <span style="font-size:12px;">${p.label}</span>
                    </button>
                  `).join('')}
                </div>
              </div>

              <div>
                <label class="row-sub">或输入自定义图标（Emoji 或图片链接）</label>
                <input id="fld-icon-inp" class="search-pill-box" style="width:100%;margin-top:4px;color:var(--text-primary);" placeholder="例如：🎬 或 https://..." value="${escapeAttr(FOLDER_PRESET_ICONS.some(p => p.id === editing.icon) ? '' : editing.icon)}" />
              </div>

              <div>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                  <label class="row-sub">勾选收纳到此分类的内容源 (${editing.sourceIds.size})</label>
                  <button class="btn-tonal-pill" id="fld-clear-sel" style="height:26px;padding:0 10px;font-size:11.5px;">清空勾选</button>
                </div>
                <div style="max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;padding:6px;border-radius:12px;background:var(--bg-surface);">
                  ${allSources.map(s => {
                    const checked = editing.sourceIds.has(s.id);
                    return `
                      <label style="display:flex;align-items:center;gap:10px;padding:6px 8px;border-radius:8px;cursor:pointer;background:${checked ? 'var(--accent-tint)' : 'transparent'};">
                        <input type="checkbox" data-fld-src="${escapeAttr(s.id)}" ${checked ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--accent-primary);" />
                        ${renderSourceIconHtml(s, 20)}
                        <span style="font-size:13px;flex:1;">${escapeHtml(s.name)}</span>
                        <span style="font-size:11px;color:var(--text-muted);">${escapeHtml(s.group)}</span>
                      </label>
                    `;
                  }).join('')}
                </div>
              </div>

              <button class="btn-primary-pill" id="fld-save" style="flex:0 0 auto;width:100%;height:42px;margin-top:4px;">保存分类</button>
            </div>
          </div>
        </div>
      `;

      modalRoot.querySelector('#fld-close')?.addEventListener('click', () => { modalRoot.innerHTML = ''; });
      modalRoot.querySelector('#fld-bd')?.addEventListener('click', (e) => { if (e.target.id === 'fld-bd') modalRoot.innerHTML = ''; });
      modalRoot.querySelector('#fld-back')?.addEventListener('click', () => { editing = null; render(); });
      modalRoot.querySelector('#fld-name-inp')?.addEventListener('input', (e) => { editing.name = e.target.value; });
      modalRoot.querySelector('#fld-icon-inp')?.addEventListener('input', (e) => {
        const v = e.target.value.trim();
        if (v) editing.icon = v;
      });
      modalRoot.querySelectorAll('[data-fld-preset]').forEach(btn => btn.addEventListener('click', () => {
        editing.icon = btn.dataset.fldPreset;
        render();
      }));
      modalRoot.querySelector('#fld-clear-sel')?.addEventListener('click', () => {
        editing.sourceIds.clear();
        render();
      });
      modalRoot.querySelectorAll('[data-fld-src]').forEach(chk => chk.addEventListener('change', () => {
        const sid = chk.dataset.fldSrc;
        if (chk.checked) editing.sourceIds.add(sid);
        else editing.sourceIds.delete(sid);
        render();
      }));
      modalRoot.querySelector('#fld-save')?.addEventListener('click', async () => {
        const name = (modalRoot.querySelector('#fld-name-inp')?.value || '').trim();
        if (!name) return showToast('请输入分类名称');
        const iconInp = (modalRoot.querySelector('#fld-icon-inp')?.value || '').trim();
        const icon = iconInp || editing.icon || 'folder';
        const pickedIds = [...editing.sourceIds];
        // Remove picked sources from other folders so each source lives in one folder
        for (const f of folders) {
          if (f.id !== editing.id) {
            f.sourceIds = (f.sourceIds || []).filter(id => !editing.sourceIds.has(id));
          }
        }
        const entry = { id: editing.id, name, icon, collapsed: editing.collapsed, sourceIds: pickedIds };
        const idx = folders.findIndex(x => x.id === editing.id);
        if (idx >= 0) folders[idx] = entry;
        else folders.push(entry);
        await persist();
        showToast(`已保存分类「${name}」`);
        editing = null;
        render();
      });
      return;
    }

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="fld-bd">
        <div class="sheet-card">
          <div class="sheet-handle"></div>
          <div class="sheet-head">
            <button class="sheet-done-btn" id="fld-new" style="justify-self:start;">+ 新建分类</button>
            <div class="sheet-title">内容源分类收纳</div>
            <button class="sheet-done-btn" id="fld-close">完成</button>
          </div>
          <div class="sheet-body" style="display:flex;flex-direction:column;gap:10px;">
            <div class="row-sub" style="padding:0 4px;">提示：在左侧边栏右键任意内容源或分类标题，也可快速移动和编辑。</div>
            ${folders.length === 0
              ? `<div style="text-align:center;color:var(--text-secondary);padding:28px 0;">暂无自定义分类，点击左上角「+ 新建分类」开始收纳</div>`
              : `<div class="grouped-card">${folders.map((f, i) => `
                  <div class="grouped-row" style="cursor:default;">
                    <div class="row-icon-box">${renderFolderIconHtml(f.icon, 28)}</div>
                    <div class="row-main">
                      <div class="row-title">${escapeHtml(f.name)}</div>
                      <div class="row-sub">${(f.sourceIds || []).length} 个内容源</div>
                    </div>
                    <div style="display:flex;gap:6px;align-items:center;">
                      ${i > 0 ? `<button class="btn-tonal-pill" data-fld-up="${i}" style="height:28px;padding:0 8px;font-size:12px;" title="上移">↑</button>` : ''}
                      ${i < folders.length - 1 ? `<button class="btn-tonal-pill" data-fld-down="${i}" style="height:28px;padding:0 8px;font-size:12px;" title="下移">↓</button>` : ''}
                      <button class="btn-tonal-pill" data-fld-edit="${escapeAttr(f.id)}" style="height:28px;padding:0 10px;font-size:12px;">编辑</button>
                      <button class="btn-tonal-pill" data-fld-del="${escapeAttr(f.id)}" style="height:28px;padding:0 10px;font-size:12px;color:var(--accent-danger);">解散</button>
                    </div>
                  </div>
                `).join('')}</div>`}
          </div>
        </div>
      </div>
    `;

    modalRoot.querySelector('#fld-close')?.addEventListener('click', () => { modalRoot.innerHTML = ''; });
    modalRoot.querySelector('#fld-bd')?.addEventListener('click', (e) => { if (e.target.id === 'fld-bd') modalRoot.innerHTML = ''; });
    modalRoot.querySelector('#fld-new')?.addEventListener('click', () => {
      startEdit({ id: 'fld_' + Date.now().toString(36), name: '', icon: 'folder', collapsed: false, sourceIds: [] }, true);
    });
    modalRoot.querySelectorAll('[data-fld-edit]').forEach(btn => btn.addEventListener('click', () => {
      const f = folders.find(x => x.id === btn.dataset.fldEdit);
      if (f) startEdit(f, false);
    }));
    modalRoot.querySelectorAll('[data-fld-up]').forEach(btn => btn.addEventListener('click', async () => {
      const i = Number(btn.dataset.fldUp);
      if (i > 0) {
        [folders[i - 1], folders[i]] = [folders[i], folders[i - 1]];
        await persist();
        render();
      }
    }));
    modalRoot.querySelectorAll('[data-fld-down]').forEach(btn => btn.addEventListener('click', async () => {
      const i = Number(btn.dataset.fldDown);
      if (i < folders.length - 1) {
        [folders[i], folders[i + 1]] = [folders[i + 1], folders[i]];
        await persist();
        render();
      }
    }));
    modalRoot.querySelectorAll('[data-fld-del]').forEach(btn => btn.addEventListener('click', async () => {
      const f = folders.find(x => x.id === btn.dataset.fldDel);
      if (!f || !window.confirm(`确定解散分类「${f.name}」？（内容源不会被删除，仅放回未分类）`)) return;
      folders = folders.filter(x => x.id !== f.id);
      await persist();
      showToast(`已解散分类「${f.name}」`);
      render();
    }));
  };

  render();
}

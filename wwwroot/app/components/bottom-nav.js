import { state, clearRoutes, pushRoute, saveSettings, notify, switchSpace, getSourceSortPref, setSourceSortPref, togglePinSource, isSourcePinned, isSourceAbnormal, sortSourcesList } from '../core/state.js';
import { getAllHomeSources } from '../core/source-runtime.js';
import { openSourceSheet, openFolderManagerModal, renderSourceIconHtml, renderFolderIconHtml } from '../views/source-sheet.js';
import { setFavSegment } from '../views/favorites.js';
import { invalidateDiscoverCache } from '../views/discover.js';
import { showToast, showConfirmDialog } from '../core/bridge.js';
import { installDownloadedUpdate } from '../core/updater.js';
import { setActiveSettingsSection } from '../views/settings.js';
import { escapeHtml } from './poster-card.js';

let sidebarCollapsed = window.innerWidth < 900;
let savedSourcesScrollTop = 0;

export function renderBottomNav() {
  const host = document.getElementById('bottom-nav-host');
  const appShell = document.getElementById('app');
  if (!host) return;

  const prevScroll = host.querySelector('.pc-sb-sources-scroll');
  if (prevScroll) savedSourcesScrollTop = prevScroll.scrollTop;

  const isPlayer = state.route?.name === 'player' || state.route?.name === 'audio';
  const useSidebar = true;

  if (appShell) {
    appShell.classList.toggle('has-sidebar', useSidebar && !isPlayer);
    appShell.classList.toggle('is-sidebar-collapsed', useSidebar && !isPlayer && sidebarCollapsed);
  }

  if (isPlayer) {
    host.innerHTML = '';
    return;
  }

  if (!useSidebar) {
    if (state.route) {
      host.innerHTML = '';
      return;
    }
    const tabs = [
      { id: 'discover', label: '发现', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>` },
      { id: 'favorites', label: '收藏', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>` },
      { id: 'settings', label: '设置', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>` }
    ];
    host.innerHTML = `
      <div id="bottom-nav-wrap" class="bottom-nav-wrap">
        <nav class="bottom-nav" aria-label="主导航">
          ${tabs.map(t => `<button class="bottom-nav-btn ${state.tab === t.id ? 'is-active' : ''}" data-tab="${t.id}" title="${t.label}">${t.icon}</button>`).join('')}
        </nav>
      </div>
    `;
    host.querySelectorAll('[data-tab]').forEach(btn => {
      btn.addEventListener('click', () => { state.tab = btn.dataset.tab; clearRoutes(); });
    });
    return;
  }

  const allSources = getAllHomeSources();
  const byId = new Map(allSources.map(s => [s.id, s]));
  const folders = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
  const assignedIds = new Set();
  const activeNav = state.route?.name === 'search'
    ? 'search'
    : (state.tab === 'favorites' ? (state.favSegment || 'favorites') : state.tab);

  const renderSrcBtn = (s) => {
    const pinned = isSourcePinned(s.id);
    const abnormal = isSourceAbnormal(s);
    return `
      <button class="pc-sb-item ${state.settings.homeSourceId === s.id && activeNav === 'discover' ? 'is-active' : ''}" data-sb-src="${escapeHtml(s.id)}" title="${escapeHtml(s.name)}" style="${abnormal ? 'opacity:0.55;' : ''}">
        ${renderSourceIconHtml(s, 18)}
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.name)}</span>
        ${pinned ? `<span style="font-size:10px;opacity:0.85;flex:0 0 auto;" title="固定置顶">📌</span>` : ''}
      </button>
    `;
  };

  const foldersHtml = folders.map(f => {
    const rawItems = (f.sourceIds || []).map(id => {
      const s = byId.get(id);
      if (s) assignedIds.add(id);
      return s;
    }).filter(Boolean);
    const items = sortSourcesList(rawItems, `fld:${f.id}`, f.sourceIds);
    return `
      <div class="pc-sb-folder">
        <button class="pc-sb-folder-head ${f.collapsed ? 'is-collapsed' : ''}" data-folder-toggle="${escapeHtml(f.id)}" data-folder-ctx="${escapeHtml(f.id)}" title="${escapeHtml(f.name)} (${items.length})">
          ${renderFolderIconHtml(f.icon, 18)}
          <span class="pc-sb-folder-name">${escapeHtml(f.name)}</span>
          <span class="pc-sb-folder-count">${items.length}</span>
          <svg class="pc-sb-folder-arrow" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
        ${!f.collapsed && items.length > 0 ? `<div class="pc-sb-folder-items">${items.map(renderSrcBtn).join('')}</div>` : ''}
      </div>
    `;
  }).join('');

  const unassignedSources = sortSourcesList(allSources.filter(s => !assignedIds.has(s.id)), 'all', state.settings.allSourceOrder);
  const unassignedHtml = unassignedSources.map(renderSrcBtn).join('');

  const navItems = [
    { id: 'discover', label: '发现', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>` },
    { id: 'search', label: '聚合搜索', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>` },
    { id: 'favorites', label: '收藏', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>` },
    { id: 'history', label: '历史记录', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>` },
    { id: 'downloads', label: '离线下载', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>` }
  ];

  host.innerHTML = `
    <aside class="pc-sidebar ${sidebarCollapsed ? 'is-collapsed' : ''}" aria-label="PC 侧边栏">
      <div class="pc-sb-brand">
        ${sidebarCollapsed
          ? `<button class="pc-sb-collapsed-brand" id="sb-expand-drawer" title="展开侧边栏" aria-label="展开侧边栏">
               <img class="pc-sb-brand-img" src="/app-icon.ico" alt="" />
               <span class="pc-sb-expand-overlay">
                 <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="9 18 15 12 9 6"/></svg>
               </span>
             </button>`
          : `<div class="pc-sb-logo">
               <img src="/app-icon.ico" alt="" style="width:24px;height:24px;border-radius:6px;flex:0 0 auto;object-fit:contain;" />
               <span class="pc-sb-name">莓好时光</span>
             </div>
             <button class="pc-sb-collapse" id="sb-collapse-btn" title="收起侧边栏" aria-label="收起侧边栏">
               <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="3"/><line x1="9" y1="3" x2="9" y2="21"/><polyline points="15 9 12 12 15 15"/></svg>
             </button>`}
      </div>

      ${state.space === 'second' && !sidebarCollapsed ? `
        <button class="pc-sb-space-badge" id="sb-exit-second-space" title="点击返回第一空间">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          <span>第二空间 · 返回</span>
        </button>
      ` : ''}

      <div class="pc-sb-group">
        ${navItems.map(n => `
          <button class="pc-sb-item ${activeNav === n.id ? 'is-active' : ''}" data-sb-nav="${n.id}" title="${n.label}">
            ${n.icon}
            <span>${n.label}</span>
          </button>
        `).join('')}
      </div>

      <div class="pc-sb-divider"></div>
      <div class="pc-sb-section-head">
        <span class="pc-sb-section-label">内容源 (${allSources.length})</span>
        <div style="display:flex;align-items:center;gap:2px;">
          ${folders.length > 0 ? (() => {
            const allCollapsed = folders.every(f => f.collapsed);
            return `
              <button class="pc-sb-section-add" id="sb-toggle-all-folders" title="${allCollapsed ? '展开全部分类' : '收起全部分类'}" aria-label="${allCollapsed ? '展开全部分类' : '收起全部分类'}">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                  ${allCollapsed
                    ? '<polyline points="7 9 12 4 17 9"/><polyline points="7 15 12 20 17 15"/>'
                    : '<polyline points="7 4 12 9 17 4"/><polyline points="7 20 12 15 17 20"/>'}
                </svg>
              </button>
            `;
          })() : ''}
          <button class="pc-sb-section-add" id="sb-manage-folders" title="自定义分类收纳" aria-label="自定义分类收纳">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
        </div>
      </div>
      <div class="pc-sb-sources-scroll">
        ${foldersHtml}
        ${folders.length > 0 && unassignedSources.length > 0 ? `<div class="pc-sb-divider" style="margin:4px 10px;"></div>` : ''}
        ${unassignedHtml}
      </div>

      <div class="pc-sb-footer">
        <button class="pc-sb-item" id="sb-all-sources" title="全部内容源">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
          <span>全部内容源 (${allSources.length})</span>
        </button>
        <button class="pc-sb-item ${activeNav === 'settings' ? 'is-active' : ''}" data-sb-nav="settings" title="设置">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          <span>设置</span>
          ${(() => {
            const u = state.updateInfo;
            if (!u) return '';
            if (u.readyToInstall) return `<span class="pc-sb-update-pill is-ready" id="sb-update-pill" title="v${escapeHtml(u.latestVersion)} 已下载就绪，点击安装重启">待安装</span>`;
            if (u.downloading) return `<span class="pc-sb-update-pill" id="sb-update-pill" title="正在后台下载更新，点击查看进度">${u.stage === 'extracting' ? '解压中' : `${u.progress || 0}%`}</span>`;
            if (u.hasUpdate) return `<span class="pc-sb-update-pill" id="sb-update-pill" title="发现新版本 v${escapeHtml(u.latestVersion)}，点击前往设置下载">有更新</span>`;
            return '';
          })()}
        </button>
      </div>
    </aside>
  `;

  host.querySelector('#sb-exit-second-space')?.addEventListener('click', async () => {
    invalidateDiscoverCache();
    await switchSpace('primary');
    showToast('已返回第一空间');
  });

  host.querySelector('#sb-update-pill')?.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (state.updateInfo?.readyToInstall) {
      installDownloadedUpdate();
      return;
    }
    setActiveSettingsSection('data');
    clearRoutes();
    state.tab = 'settings';
    notify();
  });

  const newScroll = host.querySelector('.pc-sb-sources-scroll');
  if (newScroll) {
    newScroll.scrollTop = savedSourcesScrollTop;
    newScroll.addEventListener('scroll', () => {
      savedSourcesScrollTop = newScroll.scrollTop;
    }, { passive: true });
  }

  host.querySelector('#sb-collapse-btn')?.addEventListener('click', () => {
    sidebarCollapsed = true;
    renderBottomNav();
  });
  host.querySelector('#sb-expand-drawer')?.addEventListener('click', () => {
    sidebarCollapsed = false;
    renderBottomNav();
  });
  host.querySelector('#sb-logo-expand')?.addEventListener('click', () => {
    sidebarCollapsed = false;
    renderBottomNav();
  });
  host.querySelector('#sb-all-sources')?.addEventListener('click', openSourceSheet);
  host.querySelector('#sb-manage-folders')?.addEventListener('click', () => openFolderManagerModal());
  host.querySelector('#sb-toggle-all-folders')?.addEventListener('click', async () => {
    const curFolders = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
    if (curFolders.length === 0) return;
    const allCollapsed = curFolders.every(f => f.collapsed);
    const next = curFolders.map(f => ({ ...f, collapsed: !allCollapsed }));
    await saveSettings({ sourceFolders: next });
    showToast(allCollapsed ? '已展开全部分类' : '已收起全部分类');
  });

  host.querySelectorAll('[data-folder-toggle]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fid = btn.dataset.folderToggle;
      const next = (state.settings.sourceFolders || []).map(f =>
        f.id === fid ? { ...f, collapsed: !f.collapsed } : f
      );
      await saveSettings({ sourceFolders: next });
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const fid = btn.dataset.folderCtx;
      const folder = (state.settings.sourceFolders || []).find(f => f.id === fid);
      if (!folder) return;
      showSidebarCtxMenu(e.clientX, e.clientY, [
        { label: folder.collapsed ? '展开分类' : '收起分类', onClick: async () => {
          const next = (state.settings.sourceFolders || []).map(f => f.id === fid ? { ...f, collapsed: !f.collapsed } : f);
          await saveSettings({ sourceFolders: next });
        }},
        { label: '编辑名称与图标', onClick: () => openFolderManagerModal(fid) },
        { label: '管理全部分类', onClick: () => openFolderManagerModal() },
        { label: '解散分类（保留内容源）', danger: true, onClick: async () => {
          if (!await showConfirmDialog({ title: '解散分类', message: `确定解散分类「${folder.name}」？（内容源不会被删除）`, confirmText: '解散', danger: true })) return;
          const next = (state.settings.sourceFolders || []).filter(f => f.id !== fid);
          await saveSettings({ sourceFolders: next });
          showToast(`已解散分类「${folder.name}」`);
        }}
      ]);
    });
  });

  host.querySelectorAll('[data-sb-src]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await saveSettings({ homeSourceId: btn.dataset.sbSrc });
      state.tab = 'discover';
      state.route = null;
      notify();
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const sid = btn.dataset.sbSrc;
      const curFolders = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
      const inFolder = curFolders.find(f => (f.sourceIds || []).includes(sid));
      const items = [
        {
          label: isSourcePinned(sid) ? '取消固定置顶' : '📌 固定置顶（全局优先）',
          onClick: async () => {
            const nowPinned = await togglePinSource(sid);
            showToast(nowPinned ? '已固定置顶' : '已取消置顶');
          }
        },
        ...curFolders.map(f => ({
          label: `${inFolder?.id === f.id ? '✓ ' : ''}移至「${f.name}」`,
          onClick: async () => {
            const next = curFolders.map(x => {
              const cleaned = (x.sourceIds || []).filter(id => id !== sid);
              return x.id === f.id ? { ...x, collapsed: false, sourceIds: [...cleaned, sid] } : { ...x, sourceIds: cleaned };
            });
            await saveSettings({ sourceFolders: next });
            showToast(`已移至「${f.name}」`);
          }
        }))
      ];
      if (inFolder) {
        const curIdx = (inFolder.sourceIds || []).indexOf(sid);
        if (curIdx > 0) {
          items.unshift({
            label: `在「${inFolder.name}」中置顶`,
            onClick: async () => {
              const next = curFolders.map(x => x.id === inFolder.id
                ? { ...x, sourceIds: [sid, ...(x.sourceIds || []).filter(id => id !== sid)] }
                : x);
              await saveSettings({ sourceFolders: next });
              showToast('已置顶到分类首位');
            }
          });
        }
        items.push({
          label: '移出分类（放回未分类）',
          onClick: async () => {
            const next = curFolders.map(x => ({ ...x, sourceIds: (x.sourceIds || []).filter(id => id !== sid) }));
            await saveSettings({ sourceFolders: next });
            showToast('已移出分类');
          }
        });
      }
      items.push({ label: '+ 新建分类并移入...', onClick: () => openFolderManagerModal('__new__', sid) });
      items.push({ label: '管理分类收纳', onClick: () => openFolderManagerModal() });
      showSidebarCtxMenu(e.clientX, e.clientY, items);
    });
  });
  host.querySelectorAll('[data-sb-nav]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.sbNav;
    if (id === 'search') {
      pushRoute({ name: 'search' });
    } else if (id === 'history' || id === 'downloads') {
      setFavSegment(id);
      state.tab = 'favorites';
      clearRoutes();
    } else if (id === 'favorites') {
      setFavSegment('favorites');
      state.tab = 'favorites';
      clearRoutes();
    } else {
      state.tab = id;
      clearRoutes();
    }
  }));
}

let lastScrollY = 0;
export function attachNavScrollAutoHide(scroller) {
  if (!scroller) return;
  lastScrollY = scroller.scrollTop;
  scroller.addEventListener('scroll', () => {
    const wrap = document.getElementById('bottom-nav-wrap');
    if (!wrap) return;
    const cur = scroller.scrollTop;
    if (cur > lastScrollY + 18 && cur > 90) wrap.classList.add('is-hidden');
    else if (cur < lastScrollY - 12 || cur < 40) wrap.classList.remove('is-hidden');
    lastScrollY = cur;
  }, { passive: true });
}

function showSidebarCtxMenu(x, y, items) {
  document.getElementById('pc-sb-ctx-menu')?.remove();
  const menu = document.createElement('div');
  menu.id = 'pc-sb-ctx-menu';
  menu.className = 'pc-sb-ctx-menu';
  menu.innerHTML = items.map((it, idx) => `
    <button class="pc-sb-ctx-item ${it.danger ? 'is-danger' : ''}" data-ctx-idx="${idx}">${escapeHtml(it.label)}</button>
  `).join('');
  document.body.appendChild(menu);

  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 10);
  const top = Math.min(y, window.innerHeight - rect.height - 10);
  menu.style.left = Math.max(8, left) + 'px';
  menu.style.top = Math.max(8, top) + 'px';

  const close = () => {
    menu.remove();
    document.removeEventListener('mousedown', onDown);
    document.removeEventListener('keydown', onKey);
  };
  const onDown = (ev) => { if (!menu.contains(ev.target)) close(); };
  const onKey = (ev) => { if (ev.key === 'Escape') close(); };
  setTimeout(() => {
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
  }, 0);

  menu.querySelectorAll('[data-ctx-idx]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const it = items[Number(btn.dataset.ctxIdx)];
      close();
      if (it?.onClick) await it.onClick();
    });
  });
}

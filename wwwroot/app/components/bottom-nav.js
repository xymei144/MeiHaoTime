import { state, clearRoutes, popRoute, pushRoute, navigateTab, saveSettings, saveSources, notify, switchSpace, togglePinSource, isSourcePinned, isSourceAbnormal, sortSourcesList, getThemeNativeNavLayout, applyThemeSettings, applyThemeWithTransition } from '../core/state.js';
import { refreshLiquidGlass, updateLiquidGlassTone } from './liquid-glass.js';
import { getAllHomeSources, resolveSourceBaseUrlAsync } from '../core/source-runtime.js';
import { openSourceSheet, openFolderManagerModal, renderSourceIconHtml, renderFolderIconHtml } from '../views/source-sheet.js';
import { setFavSegment } from '../views/favorites.js';
import { invalidateDiscoverCache } from '../views/discover.js';
import { callHost, showToast, showConfirmDialog } from '../core/bridge.js';
import { installDownloadedUpdate } from '../core/updater.js';
import { setActiveSettingsSection } from '../views/settings.js';
import { escapeHtml } from './poster-card.js';
import { svgIcon } from './icons.js';

let sidebarCollapsed = window.innerWidth < 900;
let savedSourcesScrollTop = 0;
let topbarScrollCleanup = null;
let drawerOpen = false;
let drawerFilter = '';
let shortcutBound = false;
let lastPillSlider = null; // { x, w }

function openRenameSourceModal(bucket, sid, curName) {
  const list = state.sources?.[bucket];
  if (!Array.isArray(list)) return;
  const target = list.find(s => s.id === sid);
  if (!target) return;

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-card" style="width:min(420px,calc(100vw - 32px));padding:22px;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
        <h3 style="font-size:16px;font-weight:700;margin:0;">重命名内容源</h3>
        <button class="circle-icon-btn" id="rs-close" aria-label="关闭" style="width:30px;height:30px;">✕</button>
      </div>
      <input id="rs-input" class="set-input" type="text" maxlength="40" value="${escapeAttr(target.customName || target.name || curName)}" placeholder="输入新的内容源名称" style="width:100%;height:40px;margin-bottom:16px;" />
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        ${target.customName ? `<button type="button" class="btn-tonal-pill" id="rs-reset" style="height:36px;padding:0 14px;">恢复默认</button>` : ''}
        <button type="button" class="btn-tonal-pill" id="rs-cancel" style="height:36px;padding:0 16px;">取消</button>
        <button type="button" class="btn-primary-pill" id="rs-save" style="height:36px;padding:0 18px;">保存</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  const inp = overlay.querySelector('#rs-input');
  setTimeout(() => { inp?.focus(); inp?.select(); }, 30);
  const close = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelector('#rs-close')?.addEventListener('click', close);
  overlay.querySelector('#rs-cancel')?.addEventListener('click', close);
  overlay.querySelector('#rs-reset')?.addEventListener('click', async () => {
    delete target.customName;
    await saveSources();
    invalidateDiscoverCache(sid);
    close();
    showToast('已恢复默认名称');
    notify();
  });
  const doSave = async () => {
    const val = (inp?.value || '').trim();
    if (!val) { showToast('名称不能为空'); return; }
    target.customName = val;
    await saveSources();
    invalidateDiscoverCache(sid);
    close();
    showToast(`已重命名为「${val}」`);
    notify();
  };
  overlay.querySelector('#rs-save')?.addEventListener('click', doSave);
  inp?.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSave(); else if (e.key === 'Escape') close(); });
}

function openWebCinemaModal() {
  const existing = document.getElementById('mht-web-cinema-modal');
  if (existing) existing.remove();

  const bd = document.createElement('div');
  bd.id = 'mht-web-cinema-modal';
  bd.className = 'app-dialog-backdrop';

  const renderModal = () => {
    const webSources = Array.isArray(state.sources.web) ? state.sources.web : [];
    bd.innerHTML = `
      <div class="app-dialog-card" role="dialog" aria-modal="true" style="max-width:540px;padding:24px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px;">
          <div class="app-dialog-title" style="margin:0;">添加网页影视站（原生适配）</div>
          <button type="button" class="circle-icon-btn" id="wc-modal-close" aria-label="关闭" style="width:30px;height:30px;">✕</button>
        </div>
        <div class="app-dialog-message" style="margin-bottom:14px;">输入任意影视网站网址即可直接作为软件内容源，自动适配发现页、搜索、详情、收藏与原生播放器；需登录的站点可点「登录」同步 Cookie。</div>
        <div style="margin-bottom:10px;">
          <input id="wc-url-input" class="set-input" style="width:100%;min-width:0;height:40px;" placeholder="https://example.com（输入影视网站网址）" autocomplete="off" />
        </div>
        <div style="display:flex;gap:10px;align-items:center;margin-bottom:14px;">
          <input id="wc-name-input" class="set-input" style="flex:1;min-width:0;height:40px;" placeholder="名称（可选，如：奈飞工厂）" autocomplete="off" />
          <button type="button" class="btn-primary-pill" id="wc-open-btn" style="height:40px;padding:0 20px;flex:0 0 auto;white-space:nowrap;">导入并预览</button>
        </div>
        <div style="font-size:12px;font-weight:600;color:var(--text-secondary);margin-bottom:8px;">已导入网页影视源（${webSources.length}）</div>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto;">
          ${webSources.length === 0
            ? `<div style="padding:14px;text-align:center;font-size:12px;color:var(--text-muted);border-radius:10px;background:var(--bg-input);">暂无网页影视源，在上方输入网址点击「导入并预览」即可加入内容源列表</div>`
            : webSources.map((w, i) => `
              <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;background:var(--bg-input);">
                <button type="button" data-wc-open-idx="${i}" style="flex:1;min-width:0;text-align:left;background:none;border:none;color:var(--text-primary);cursor:pointer;display:flex;flex-direction:column;gap:2px;">
                  <span style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(w.customName || w.name || w.url)}</span>
                  <span style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(w.url)}</span>
                </button>
                <button type="button" class="btn-tonal-pill" data-wc-login-idx="${i}" style="height:28px;padding:0 10px;font-size:11.5px;">登录</button>
                <button type="button" data-wc-del-idx="${i}" title="删除" style="background:none;border:none;color:var(--text-muted);cursor:pointer;padding:4px 6px;">✕</button>
              </div>
            `).join('')}
        </div>
      </div>
    `;
    bd.querySelector('#wc-modal-close')?.addEventListener('click', () => bd.remove());
    const importAndOpen = async () => {
      let url = String(bd.querySelector('#wc-url-input')?.value || '').trim();
      if (!url) { showToast('请输入影视网站网址'); return; }
      if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
      let hostTitle = url;
      try { hostTitle = new URL(url).hostname.replace(/^www\./, ''); } catch { }
      const customName = String(bd.querySelector('#wc-name-input')?.value || '').trim();
      const list = Array.isArray(state.sources.web) ? [...state.sources.web] : [];
      let item = list.find(w => w.url === url);
      if (!item) {
        item = { id: `web_${Date.now().toString(36)}`, name: customName || hostTitle, url, enabled: true, addedAt: Date.now() };
        list.unshift(item);
        state.sources.web = list;
        await saveSources();
      }
      bd.remove();
      await saveSettings({ homeSourceId: item.id }, true);
      state.tab = 'discover';
      clearRoutes();
      notify();
      showToast(`已切换至网页源：${item.customName || item.name}`);
    };
    bd.querySelector('#wc-open-btn')?.addEventListener('click', importAndOpen);
    bd.querySelector('#wc-url-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') importAndOpen();
    });
    bd.querySelectorAll('[data-wc-open-idx]').forEach(btn => btn.addEventListener('click', async () => {
      const w = webSources[Number(btn.dataset.wcOpenIdx)];
      if (!w) return;
      bd.remove();
      await saveSettings({ homeSourceId: w.id }, true);
      state.tab = 'discover';
      clearRoutes();
      notify();
    }));
    bd.querySelectorAll('[data-wc-login-idx]').forEach(btn => btn.addEventListener('click', async () => {
      const w = webSources[Number(btn.dataset.wcLoginIdx)];
      if (!w) return;
      try {
        const res = await callHost('browser.loginWeb', { url: w.url, title: w.name });
        if (res?.ok) showToast(`已同步「${w.name}」登录状态（${res.cookieCount || 0} 条 Cookie）`);
      } catch (err) {
        showToast(`登录失败：${err?.message || err}`);
      }
    }));
    bd.querySelectorAll('[data-wc-del-idx]').forEach(btn => btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.wcDelIdx);
      const removed = webSources[idx];
      state.sources.web = webSources.filter((_, i) => i !== idx);
      await saveSources();
      if (removed && state.settings.homeSourceId === removed.id) {
        await saveSettings({ homeSourceId: 'tmdb' }, true);
      }
      renderModal();
      notify();
    }));
  };

  bd.addEventListener('click', (e) => { if (e.target === bd) bd.remove(); });
  renderModal();
  document.body.appendChild(bd);
  setTimeout(() => bd.querySelector('#wc-url-input')?.focus(), 50);
}

function isTopCinemaNavActive() {
  const isPlayer = state.route?.name === 'player' || state.route?.name === 'audio';
  if (isPlayer) return false;
  const cinemaTheme = state.settings.cinemaTheme || 'appletv';
  return getThemeNativeNavLayout(cinemaTheme) === 'topbar';
}

function ensureGlobalDrawerShortcut() {
  if (shortcutBound) return;
  shortcutBound = true;
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
      if (!isTopCinemaNavActive()) return;
      e.preventDefault();
      drawerOpen = !drawerOpen;
      syncDrawerDomState();
    } else if (e.key === 'Escape' && drawerOpen) {
      drawerOpen = false;
      syncDrawerDomState();
    }
  });
}

function syncDrawerDomState() {
  const drawer = document.getElementById('cinema-source-drawer');
  const backdrop = document.getElementById('cinema-drawer-backdrop');
  if (drawer) drawer.classList.toggle('is-open', drawerOpen);
  if (backdrop) backdrop.classList.toggle('is-open', drawerOpen);
  if (drawerOpen) {
    callHost('webView.hide', { stopMedia: false }).catch(() => {});
    setTimeout(() => document.getElementById('cn-drawer-filter')?.focus(), 40);
  } else {
    setTimeout(() => window.__mhtWebSlotResize?.(), 80);
  }
}

function buildSourcesTreeHtml(allSources, activeNav, filterText = '') {
  const byId = new Map(allSources.map(s => [s.id, s]));
  const folders = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
  const assignedIds = new Set();
  const q = String(filterText || '').trim().toLowerCase();

  const renderSrcBtn = (s, folderId = '') => {
    const pinned = isSourcePinned(s.id);
    const abnormal = isSourceAbnormal(s);
    return `
      <button class="pc-sb-item ${state.settings.homeSourceId === s.id && activeNav === 'discover' ? 'is-active' : ''}" draggable="true" data-sb-src="${escapeHtml(s.id)}" data-sb-folder="${escapeHtml(folderId)}" title="${escapeHtml(s.name)}" style="${abnormal ? 'opacity:0.55;' : ''}">
        ${renderSourceIconHtml(s, 18)}
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.name)}</span>
        ${pinned ? `<span style="display:inline-flex;align-items:center;opacity:0.85;flex:0 0 auto;color:var(--accent-primary);" title="固定置顶">${svgIcon('pin', 12)}</span>` : ''}
      </button>
    `;
  };

  const foldersHtml = folders.map(f => {
    const rawItems = (f.sourceIds || []).map(id => {
      const s = byId.get(id);
      if (s) assignedIds.add(id);
      return s;
    }).filter(Boolean);
    const sorted = sortSourcesList(rawItems, `fld:${f.id}`, f.sourceIds);
    const items = q ? sorted.filter(s => (s.name || '').toLowerCase().includes(q)) : sorted;
    if (q && items.length === 0) return '';
    const isCollapsed = q ? false : f.collapsed;
    return `
      <div class="pc-sb-folder" data-drop-folder="${escapeHtml(f.id)}">
        <button class="pc-sb-folder-head ${isCollapsed ? 'is-collapsed' : ''}" data-folder-toggle="${escapeHtml(f.id)}" data-folder-ctx="${escapeHtml(f.id)}" title="${escapeHtml(f.name)} (${items.length})">
          ${renderFolderIconHtml(f.icon, 18)}
          <span class="pc-sb-folder-name">${escapeHtml(f.name)}</span>
          <span class="pc-sb-folder-count">${items.length}</span>
          <svg class="pc-sb-folder-arrow" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
        ${!isCollapsed && items.length > 0 ? `<div class="pc-sb-folder-items">${items.map(s => renderSrcBtn(s, f.id)).join('')}</div>` : ''}
      </div>
    `;
  }).join('');

  const allUnassigned = sortSourcesList(allSources.filter(s => !assignedIds.has(s.id)), 'all', state.settings.allSourceOrder);
  const unassignedSources = q ? allUnassigned.filter(s => (s.name || '').toLowerCase().includes(q)) : allUnassigned;
  const unassignedHtml = unassignedSources.map(s => renderSrcBtn(s, '')).join('');

  return { folders, foldersHtml, unassignedSources, unassignedHtml };
}

function bindSourcesTreeEvents(host, containerSelector, { onSourcePicked, onTreeMutated } = {}) {
  const containerEl = host.querySelector(containerSelector);

  host.querySelectorAll('[data-folder-toggle]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fid = btn.dataset.folderToggle;
      const next = (state.settings.sourceFolders || []).map(f =>
        f.id === fid ? { ...f, collapsed: !f.collapsed } : f
      );
      if (onTreeMutated) {
        await saveSettings({ sourceFolders: next }, true);
        onTreeMutated();
      } else {
        await saveSettings({ sourceFolders: next });
      }
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const fid = btn.dataset.folderCtx;
      const folder = (state.settings.sourceFolders || []).find(f => f.id === fid);
      if (!folder) return;
      showSidebarCtxMenu(e.clientX, e.clientY, [
        { label: folder.collapsed ? '展开分类' : '收起分类', onClick: async () => {
          const next = (state.settings.sourceFolders || []).map(f => f.id === fid ? { ...f, collapsed: !f.collapsed } : f);
          if (onTreeMutated) {
            await saveSettings({ sourceFolders: next }, true);
            onTreeMutated();
          } else {
            await saveSettings({ sourceFolders: next });
          }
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
      onSourcePicked?.();
      notify();
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const sid = btn.dataset.sbSrc;
      const curFolders = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
      const inFolder = curFolders.find(f => (f.sourceIds || []).includes(sid));
      const allSources = getAllHomeSources();
      const targetSrc = allSources.find(x => x.id === sid);
      const customBucket = ['js', 'vod', 'live', 'web'].find(t => (state.sources[t] || []).some(s => s.id === sid));

      const items = [
        {
          label: isSourcePinned(sid) ? '取消固定置顶' : '固定置顶（全局优先）',
          onClick: async () => {
            const nowPinned = await togglePinSource(sid);
            showToast(nowPinned ? '已固定置顶' : '已取消置顶');
          }
        }
      ];
      if (customBucket) {
        items.push({
          label: '重命名',
          onClick: () => openRenameSourceModal(customBucket, sid, targetSrc?.name || '')
        });
      }
      if (inFolder) {
        const curIdx = (inFolder.sourceIds || []).indexOf(sid);
        if (curIdx > 0) {
          items.unshift({
            label: `在「${inFolder.name}」中置顶`,
            onClick: async () => {
              const next = curFolders.map(x => x.id === inFolder.id
                ? { ...x, sourceIds: [sid, ...(x.sourceIds || []).filter(id => id !== sid)] }
                : x);
              await saveSettings({ sourceFolders: next }, true);
              if (onTreeMutated) onTreeMutated(); else renderBottomNav();
              showToast('已置顶到分类首位');
            }
          });
        }
      }

      const folderChildren = curFolders.map(f => ({
        label: `${inFolder?.id === f.id ? '✓ ' : ''}移至「${f.name}」`,
        onClick: async () => {
          const next = curFolders.map(x => {
            const cleaned = (x.sourceIds || []).filter(id => id !== sid);
            return x.id === f.id ? { ...x, sourceIds: [...cleaned, sid] } : { ...x, sourceIds: cleaned };
          });
          await saveSettings({ sourceFolders: next }, true);
          if (onTreeMutated) onTreeMutated(); else renderBottomNav();
          showToast(`已移至「${f.name}」`);
        }
      }));
      if (inFolder) {
        if (folderChildren.length > 0) folderChildren.push({ divider: true });
        folderChildren.push({
          label: '移出分类（放回未分类）',
          onClick: async () => {
            const next = curFolders.map(x => ({ ...x, sourceIds: (x.sourceIds || []).filter(id => id !== sid) }));
            await saveSettings({ sourceFolders: next }, true);
            if (onTreeMutated) onTreeMutated(); else renderBottomNav();
            showToast('已移出分类');
          }
        });
      }
      if (folderChildren.length > 0) folderChildren.push({ divider: true });
      folderChildren.push({ label: '+ 新建分类并移入...', onClick: () => openFolderManagerModal('__new__', sid) });

      items.push({ label: '移至分类', children: folderChildren });

      if (targetSrc?.group === 'JS' || targetSrc?.group === '网页') {
        items.push({
          label: '安全校验 / 登录（同步 Cookie）',
          onClick: async () => {
            const loginUrl = targetSrc.group === '网页'
              ? targetSrc.data?.url
              : await resolveSourceBaseUrlAsync(targetSrc.data);
            if (!loginUrl) {
              showToast('未解析到该内容源站点地址');
              return;
            }
            const res = await callHost('browser.loginWeb', {
              url: loginUrl,
              title: targetSrc?.name || '安全校验 / 登录',
              proxyUrl: state.settings.httpProxy || undefined
            });
            if (res?.ok) {
              try {
                for (let i = localStorage.length - 1; i >= 0; i--) {
                  const k = localStorage.key(i);
                  if (k && k.startsWith(`mht_ss_${sid}_sess_`)) localStorage.removeItem(k);
                }
              } catch { }
              showToast(`已完成校验并同步 ${res.cookieCount || 0} 条 Cookie`);
              invalidateDiscoverCache(sid);
              notify();
            }
          }
        });
      }

      items.push({ label: '管理分类收纳', onClick: () => openFolderManagerModal() });

      if (customBucket) {
        items.push({ divider: true });
        items.push({
          label: '删除源',
          danger: true,
          onClick: async () => {
            const name = targetSrc?.name || sid;
            const ok = await showConfirmDialog({
              title: '删除内容源',
              message: `确定彻底删除「${name}」？此操作不可恢复。`,
              confirmText: '删除',
              danger: true
            });
            if (!ok) return;
            state.sources[customBucket] = (state.sources[customBucket] || []).filter(s => s.id !== sid);
            const nextFolders = curFolders.map(x => ({ ...x, sourceIds: (x.sourceIds || []).filter(id => id !== sid) }));
            const nextPinned = (state.settings.pinnedSourceIds || []).filter(id => id !== sid);
            const nextOrder = (state.settings.allSourceOrder || []).filter(id => id !== sid);
            const patch = { sourceFolders: nextFolders, pinnedSourceIds: nextPinned, allSourceOrder: nextOrder };
            if (state.settings.homeSourceId === sid) patch.homeSourceId = 'tmdb';
            await saveSources();
            await saveSettings(patch);
            showToast(`已删除「${name}」`);
          }
        });
      }

      showSidebarCtxMenu(e.clientX, e.clientY, items);
    });
  });

  // Drag & drop between folders, unassigned area, and source items
  let dragSrcId = '';
  let dragSrcFolder = '';
  const clearDragMarks = () => {
    host.querySelectorAll('.is-drag-over, .is-dragging').forEach(el => {
      el.classList.remove('is-drag-over', 'is-dragging');
    });
    containerEl?.classList.remove('is-src-dragging');
  };

  async function applySidebarDrop(targetFolderId, beforeSrcId = '') {
    if (!dragSrcId) return;
    const sid = dragSrcId;
    const curFolders = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
    const targetFolder = targetFolderId ? curFolders.find(f => f.id === targetFolderId) : null;

    if (targetFolder) {
      const next = curFolders.map(f => {
        const cleaned = (f.sourceIds || []).filter(id => id !== sid);
        if (f.id !== targetFolder.id) return { ...f, sourceIds: cleaned };
        if (beforeSrcId && beforeSrcId !== sid) {
          const idx = cleaned.indexOf(beforeSrcId);
          if (idx >= 0) {
            cleaned.splice(idx, 0, sid);
            return { ...f, sourceIds: cleaned };
          }
        }
        cleaned.push(sid);
        return { ...f, sourceIds: cleaned };
      });
      await saveSettings({ sourceFolders: next }, true);
      if (onTreeMutated) onTreeMutated(); else renderBottomNav();
      showToast(dragSrcFolder === targetFolder.id ? '已调整分类内排序' : `已移至「${targetFolder.name}」`);
    } else {
      const hadFolder = curFolders.some(f => (f.sourceIds || []).includes(sid));
      const nextFolders = curFolders.map(f => ({ ...f, sourceIds: (f.sourceIds || []).filter(id => id !== sid) }));
      const baseOrder = Array.isArray(state.settings.allSourceOrder) && state.settings.allSourceOrder.length > 0
        ? [...state.settings.allSourceOrder]
        : getAllHomeSources().map(x => x.id);
      const cleanedOrder = baseOrder.filter(id => id !== sid);
      if (beforeSrcId && beforeSrcId !== sid) {
        const idx = cleanedOrder.indexOf(beforeSrcId);
        if (idx >= 0) cleanedOrder.splice(idx, 0, sid);
        else cleanedOrder.push(sid);
      } else {
        cleanedOrder.push(sid);
      }
      await saveSettings({ sourceFolders: nextFolders, allSourceOrder: cleanedOrder }, true);
      if (onTreeMutated) onTreeMutated(); else renderBottomNav();
      showToast(hadFolder ? '已移出分类' : '已更新排序');
    }
  }

  host.querySelectorAll('[data-sb-src]').forEach(btn => {
    btn.addEventListener('dragstart', (e) => {
      dragSrcId = btn.dataset.sbSrc || '';
      dragSrcFolder = btn.dataset.sbFolder || '';
      btn.classList.add('is-dragging');
      if (dragSrcFolder) containerEl?.classList.add('is-src-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', dragSrcId);
      }
    });
    btn.addEventListener('dragend', () => {
      dragSrcId = '';
      dragSrcFolder = '';
      clearDragMarks();
    });
    btn.addEventListener('dragover', (e) => {
      if (!dragSrcId || btn.dataset.sbSrc === dragSrcId) return;
      e.preventDefault();
      e.stopPropagation();
      btn.classList.add('is-drag-over');
    });
    btn.addEventListener('dragleave', () => {
      btn.classList.remove('is-drag-over');
    });
    btn.addEventListener('drop', async (e) => {
      if (!dragSrcId || btn.dataset.sbSrc === dragSrcId) return;
      e.preventDefault();
      e.stopPropagation();
      const tFolder = btn.dataset.sbFolder || '';
      const beforeId = btn.dataset.sbSrc || '';
      clearDragMarks();
      await applySidebarDrop(tFolder, beforeId);
    });
  });

  host.querySelectorAll('[data-drop-folder]').forEach(fldEl => {
    fldEl.addEventListener('dragover', (e) => {
      if (!dragSrcId) return;
      e.preventDefault();
      fldEl.classList.add('is-drag-over');
    });
    fldEl.addEventListener('dragleave', (e) => {
      if (!fldEl.contains(e.relatedTarget)) fldEl.classList.remove('is-drag-over');
    });
    fldEl.addEventListener('drop', async (e) => {
      if (!dragSrcId) return;
      e.preventDefault();
      e.stopPropagation();
      const fid = fldEl.dataset.dropFolder || '';
      clearDragMarks();
      await applySidebarDrop(fid, '');
    });
  });

  const dropZones = [host.querySelector('[data-drop-unassigned]'), containerEl].filter(Boolean);
  for (const zone of dropZones) {
    zone.addEventListener('dragover', (e) => {
      if (!dragSrcId) return;
      if (zone === containerEl && !dragSrcFolder) return;
      if (zone === containerEl && e.target.closest?.('[data-drop-folder], [data-sb-src]')) return;
      e.preventDefault();
      zone.classList.add('is-drag-over');
    });
    zone.addEventListener('dragleave', (e) => {
      if (!zone.contains(e.relatedTarget)) zone.classList.remove('is-drag-over');
    });
    zone.addEventListener('drop', async (e) => {
      if (!dragSrcId) return;
      if (zone === containerEl && !dragSrcFolder) return;
      if (zone === containerEl && e.target.closest?.('[data-drop-folder], [data-sb-src]')) return;
      e.preventDefault();
      e.stopPropagation();
      clearDragMarks();
      await applySidebarDrop('', '');
    });
  }
}

export function renderBottomNav() {
  ensureGlobalDrawerShortcut();
  const host = document.getElementById('bottom-nav-host');
  const appShell = document.getElementById('app');
  if (!host) return;

  if (topbarScrollCleanup) {
    topbarScrollCleanup();
    topbarScrollCleanup = null;
  }

  const prevScroll = host.querySelector('.pc-sb-sources-scroll');
  if (prevScroll) savedSourcesScrollTop = prevScroll.scrollTop;

  const isPlayer = state.route?.name === 'player' || state.route?.name === 'audio';
  const cinemaTheme = state.settings.cinemaTheme || 'appletv';
  const navLayout = getThemeNativeNavLayout(cinemaTheme);
  const useTopCinemaNav = !isPlayer && navLayout === 'topbar';
  const useSidebar = !isPlayer && !useTopCinemaNav;

  const isPlexRail = cinemaTheme === 'plex';
  const effectiveCollapsed = isPlexRail ? true : sidebarCollapsed;

  if (appShell) {
    appShell.classList.toggle('has-sidebar', useSidebar);
    appShell.classList.toggle('is-sidebar-collapsed', useSidebar && effectiveCollapsed);
    appShell.classList.toggle('has-cinema-topbar', useTopCinemaNav);
  }

  if (isPlayer) {
    drawerOpen = false;
    host.innerHTML = '';
    refreshLiquidGlass();
    return;
  }

  if (useTopCinemaNav) {
    const allSources = getAllHomeSources();
    const curSource = allSources.find(s => s.id === state.settings.homeSourceId) || allSources[0];
    const isDetail = state.route?.name === 'detail';
    const isSearch = state.route?.name === 'search';
    const activeNav = isSearch
      ? 'search'
      : (state.tab === 'favorites' ? (state.favSegment || 'favorites') : state.tab);
    const isDiscover = !state.route && state.tab === 'discover';
    const hasUpdateDot = Boolean(state.updateInfo?.readyToInstall || state.updateInfo?.hasUpdate);

    const navSig = `${cinemaTheme}:${isDetail ? 'detail' : 'main'}:${curSource?.id || ''}:${state.space}:${hasUpdateDot ? 1 : 0}:${isDiscover ? 1 : 0}:${isSearch ? 1 : 0}`;
    const computeDrawerSig = () => {
      const curList = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
      return JSON.stringify({
        f: curList.map(f => [f.id, f.name, f.icon || '', f.collapsed ? 1 : 0, (f.sourceIds || []).join(',')]),
        s: allSources.map(s => `${s.id}:${s.name}:${s.abnormal ? 1 : 0}`),
        c: curSource?.id || '',
        a: activeNav,
        q: drawerFilter
      });
    };
    const drawerSig = computeDrawerSig();
    let renderDrawerSourcesList = null;
    const mutateDrawerTree = () => {
      renderDrawerSourcesList?.(drawerFilter);
      const d = host.querySelector('#cinema-source-drawer');
      if (d) d.dataset.drawerSig = computeDrawerSig();
    };
    renderDrawerSourcesList = (filterText = drawerFilter) => {
      const listEl = host.querySelector('#cn-drawer-sources-list');
      if (!listEl) return;
      const prevTop = listEl.scrollTop;
      const nextTree = buildSourcesTreeHtml(allSources, activeNav, filterText);
      listEl.innerHTML = `
        ${nextTree.foldersHtml}
        ${nextTree.foldersHtml && nextTree.unassignedHtml ? `<div class="pc-sb-divider" style="margin:4px 10px;"></div>` : ''}
        <div class="pc-sb-unassigned-zone" data-drop-unassigned="1">
          ${nextTree.unassignedHtml}
          ${nextTree.folders.length > 0 && !filterText ? `<div class="pc-sb-drop-out-hint">拖到此处移出分类</div>` : ''}
        </div>
        ${!nextTree.foldersHtml && !nextTree.unassignedHtml ? `<div style="padding:20px 12px;text-align:center;font-size:12px;color:var(--text-muted);">未找到匹配的内容源</div>` : ''}
      `;
      listEl.scrollTop = prevTop;
      savedSourcesScrollTop = prevTop;
      bindSourcesTreeEvents(listEl, '#cn-drawer-sources-list', {
        onSourcePicked: () => {
          drawerOpen = false;
          syncDrawerDomState();
        },
        onTreeMutated: mutateDrawerTree
      });
      const countEl = host.querySelector('.cinema-drawer-count');
      if (countEl) countEl.textContent = String(allSources.length);
      const allSpan = host.querySelector('#cn-drawer-all-sources span');
      if (allSpan) allSpan.textContent = `全部内容源 (${allSources.length})`;
      const toggleAllBtn = host.querySelector('#cn-drawer-toggle-folders');
      if (toggleAllBtn) {
        const nowAllCollapsed = nextTree.folders.length > 0 && nextTree.folders.every(f => f.collapsed);
        const tip = nowAllCollapsed ? '展开全部分类' : '收起全部分类';
        toggleAllBtn.title = tip;
        toggleAllBtn.setAttribute('aria-label', tip);
        toggleAllBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">${
          nowAllCollapsed
            ? '<polyline points="7 9 12 4 17 9"/><polyline points="7 15 12 20 17 15"/>'
            : '<polyline points="7 4 12 9 17 4"/><polyline points="7 20 12 15 17 20"/>'
        }</svg>`;
      }
    };
    const existingTopbar = host.querySelector('#cinema-topbar');
    const viewRoot = document.getElementById('view-root');
    const scrolledNow = Boolean(viewRoot && viewRoot.scrollTop > 24);
    if (existingTopbar && !isDetail && existingTopbar.dataset.navSig === navSig) {
      existingTopbar.classList.toggle('is-scrolled', scrolledNow);
      if (viewRoot) {
        const onScroll = () => {
          const next = viewRoot.scrollTop > 24;
          if (existingTopbar.classList.contains('is-scrolled') !== next) {
            existingTopbar.classList.toggle('is-scrolled', next);
            updateLiquidGlassTone();
          }
        };
        viewRoot.addEventListener('scroll', onScroll, { passive: true });
        topbarScrollCleanup = () => viewRoot.removeEventListener('scroll', onScroll);
      }
      host.querySelectorAll('[data-cn-nav]').forEach(b => b.classList.toggle('is-active', b.dataset.cnNav === activeNav));
      host.querySelector('#cn-search-btn')?.classList.toggle('is-active', isSearch);
      host.querySelector('#cn-settings-btn')?.classList.toggle('is-active', activeNav === 'settings');
      const sliderEl = host.querySelector('#cn-pill-slider');
      const activeTabEl = host.querySelector('.cinema-apple-pill .cinema-nav-tab.is-active');
      if (sliderEl) {
        if (activeTabEl) {
          sliderEl.style.opacity = '1';
          sliderEl.style.width = `${activeTabEl.offsetWidth}px`;
          sliderEl.style.transform = `translateX(${activeTabEl.offsetLeft}px)`;
          lastPillSlider = { x: activeTabEl.offsetLeft, w: activeTabEl.offsetWidth };
        } else {
          sliderEl.style.opacity = '0';
          lastPillSlider = null;
        }
      }
      const drawerEl = host.querySelector('#cinema-source-drawer');
      if (drawerEl && drawerEl.dataset.drawerSig !== drawerSig) {
        renderDrawerSourcesList(drawerFilter);
        drawerEl.dataset.drawerSig = drawerSig;
      }
      return;
    }

    const navDefs = [
      { id: 'discover', label: cinemaTheme === 'netflix' ? '首页' : '发现' },
      { id: 'favorites', label: '收藏' },
      { id: 'history', label: '历史' },
      { id: 'downloads', label: '下载' }
    ];

    const centerNavHtml = cinemaTheme === 'netflix'
      ? `<nav class="cinema-nf-nav" aria-label="主导航">
           ${navDefs.map(n => `<button class="cinema-nf-tab ${activeNav === n.id ? 'is-active' : ''}" data-cn-nav="${n.id}">${n.label}</button>`).join('')}
         </nav>`
      : `<nav class="cinema-apple-pill" data-lg="topbar-pill" data-lg-radius="999" data-lg-bezel="16" data-lg-scale="28" data-lg-blur="2" data-lg-sat="1.35" aria-label="主导航">
           <span class="cinema-pill-slider" id="cn-pill-slider" aria-hidden="true"></span>
           ${navDefs.map(n => `<button class="cinema-nav-tab ${activeNav === n.id ? 'is-active' : ''}" data-cn-nav="${n.id}">${n.label}</button>`).join('')}
         </nav>`;

    const { folders, foldersHtml, unassignedSources, unassignedHtml } = buildSourcesTreeHtml(allSources, activeNav, drawerFilter);
    const allCollapsed = folders.length > 0 && folders.every(f => f.collapsed);

    const detailTitle = state.route?.params?.item?.title || '影片详情';

    host.innerHTML = `
      ${cinemaTheme === 'appletv' ? `
      <div class="ap-progressive-header" aria-hidden="true">
        <div class="ap-pb-layer ap-pb-1"></div>
        <div class="ap-pb-layer ap-pb-2"></div>
        <div class="ap-pb-layer ap-pb-3"></div>
        <div class="ap-pb-layer ap-pb-4"></div>
      </div>` : ''}
      <header class="cinema-topbar ${scrolledNow ? 'is-scrolled' : ''} ${cinemaTheme === 'netflix' ? 'is-netflix' : 'is-appletv'} ${isDetail ? 'is-detail-mode' : ''}" id="cinema-topbar" data-nav-sig="${navSig}">
        <div class="cinema-topbar-left">
          ${isDetail ? `
            <button class="glass-icon-btn" id="cn-detail-back" data-lg="detail-back" data-lg-radius="999" data-lg-bezel="12" data-lg-scale="22" data-lg-blur="2" title="返回" aria-label="返回">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <span class="cinema-detail-crumb" title="${escapeHtml(detailTitle)}">${escapeHtml(detailTitle)}</span>
          ` : `
            <button class="cinema-brand-btn" id="cn-brand-home" data-lg="brand-pill" data-lg-radius="999" data-lg-bezel="14" data-lg-scale="24" data-lg-blur="2" title="回到发现首页">
              ${cinemaTheme === 'netflix'
                ? `<span class="cinema-nf-wordmark">莓好时光</span>`
                : `<img class="cinema-brand-ico" src="/app-icon.ico" alt="" /><span class="cinema-brand-name">莓好时光</span>`}
            </button>
            ${curSource ? `
              <button class="cinema-source-pill" id="cn-source-drawer-btn" data-lg="source-pill" data-lg-radius="999" data-lg-bezel="14" data-lg-scale="24" data-lg-blur="2" title="展开多源抽屉 (Ctrl+E) · 共 ${allSources.length} 个内容源">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" style="opacity:0.78;flex-shrink:0;"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
                <span class="source-badge-icon">${renderSourceIconHtml(curSource, 16)}</span>
                <span class="cinema-source-name">${escapeHtml(curSource.name)}</span>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="opacity:0.72;flex-shrink:0;"><polyline points="6 9 12 15 18 9"/></svg>
              </button>
            ` : ''}
            ${state.space === 'second' ? `
              <button class="cinema-space-pill" id="cn-exit-second" title="点击返回第一空间">第二空间 · 返回</button>
            ` : ''}
            ${cinemaTheme === 'netflix' ? centerNavHtml : ''}
          `}
        </div>
        ${!isDetail && cinemaTheme !== 'netflix' ? `<div class="cinema-topbar-center">${centerNavHtml}</div>` : ''}
        <div class="cinema-topbar-right">
          ${isDetail ? `
            <button class="glass-icon-btn" id="cn-detail-more" data-lg="detail-more" data-lg-radius="999" data-lg-bezel="12" data-lg-scale="22" data-lg-blur="2" title="更多操作" aria-label="更多操作">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>
            </button>
          ` : `
            <button class="glass-icon-btn ${isSearch ? 'is-active' : ''}" id="cn-search-btn" data-lg="btn-search" data-lg-radius="999" data-lg-bezel="12" data-lg-scale="22" data-lg-blur="2" title="聚合搜索" aria-label="聚合搜索">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </button>
            ${isDiscover ? `
              <button class="glass-icon-btn" id="cn-refresh-btn" data-lg="btn-refresh" data-lg-radius="999" data-lg-bezel="12" data-lg-scale="22" data-lg-blur="2" title="刷新当前内容源" aria-label="刷新">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
              </button>
            ` : ''}
          `}
          <button class="glass-icon-btn theme-toggle theme-toggle--expand ${document.documentElement.dataset.theme === 'light' ? 'theme-toggle--toggled' : ''}" id="cn-theme-toggle-btn" data-lg="btn-theme" data-lg-radius="999" data-lg-bezel="12" data-lg-scale="22" data-lg-blur="2" title="切换深浅色模式" aria-label="切换深浅色模式">
            <svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" width="16" height="16" fill="currentColor" class="theme-toggle__expand" viewBox="0 0 32 32">
              <clipPath id="cn-theme-toggle-cutout"><path d="M0-11h25a1 1 0 0017 13v30H0Z" /></clipPath>
              <g clip-path="url(#cn-theme-toggle-cutout)">
                <circle cx="16" cy="16" r="8.4" />
                <path d="M18.3 3.2c0 1.3-1 2.3-2.3 2.3s-2.3-1-2.3-2.3S14.7.9 16 .9s2.3 1 2.3 2.3zm-4.6 25.6c0-1.3 1-2.3 2.3-2.3s2.3 1 2.3 2.3-1 2.3-2.3 2.3-2.3-1-2.3-2.3zm15.1-10.5c-1.3 0-2.3-1-2.3-2.3s1-2.3 2.3-2.3 2.3 1 2.3 2.3-1 2.3-2.3 2.3zM3.2 13.7c1.3 0 2.3 1 2.3 2.3s-1 2.3-2.3 2.3S.9 17.3.9 16s1-2.3 2.3-2.3zm5.8-7C9 7.9 7.9 9 6.7 9S4.4 8 4.4 6.7s1-2.3 2.3-2.3S9 5.4 9 6.7zm16.3 21c-1.3 0-2.3-1-2.3-2.3s1-2.3 2.3-2.3 2.3 1 2.3 2.3-1 2.3-2.3 2.3zm2.4-21c0 1.3-1 2.3-2.3 2.3S23 7.9 23 6.7s1-2.3 2.3-2.3 2.4 1 2.4 2.3zM6.7 23C8 23 9 24 9 25.3s-1 2.3-2.3 2.3-2.3-1-2.3-2.3 1-2.3 2.3-2.3z" />
              </g>
            </svg>
          </button>
          <button class="glass-icon-btn ${activeNav === 'settings' ? 'is-active' : ''}" id="cn-settings-btn" data-lg="btn-settings" data-lg-radius="999" data-lg-bezel="12" data-lg-scale="22" data-lg-blur="2" title="设置" aria-label="设置" style="position:relative;">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            ${hasUpdateDot ? `<span class="cinema-update-dot"></span>` : ''}
          </button>
        </div>
      </header>

      <div class="cinema-drawer-backdrop ${drawerOpen ? 'is-open' : ''}" id="cinema-drawer-backdrop"></div>
      <aside class="cinema-source-drawer ${drawerOpen ? 'is-open' : ''}" id="cinema-source-drawer" data-drawer-sig="${escapeHtml(drawerSig)}" aria-label="多内容源抽屉">
        <div class="cinema-drawer-head">
          <div class="cinema-drawer-title">
            <span>内容源</span>
            <span class="cinema-drawer-count">${allSources.length}</span>
          </div>
          <div class="cinema-drawer-tools">
            ${folders.length > 0 ? `
              <button class="pc-sb-section-add" id="cn-drawer-toggle-folders" title="${allCollapsed ? '展开全部分类' : '收起全部分类'}" aria-label="${allCollapsed ? '展开全部分类' : '收起全部分类'}">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                  ${allCollapsed
                    ? '<polyline points="7 9 12 4 17 9"/><polyline points="7 15 12 20 17 15"/>'
                    : '<polyline points="7 4 12 9 17 4"/><polyline points="7 20 12 15 17 20"/>'}
                </svg>
              </button>
            ` : ''}
            <button class="pc-sb-section-add" id="cn-drawer-add-source" title="添加 / 导入内容源" aria-label="添加 / 导入内容源">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            </button>
            <button class="pc-sb-section-add" id="cn-drawer-close" title="收起抽屉 (Esc)" aria-label="关闭抽屉">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </div>
        <div class="cinema-drawer-search">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="cn-drawer-filter" type="text" placeholder="筛选内容源..." value="${escapeHtml(drawerFilter)}" />
        </div>
        <div class="pc-sb-sources-scroll cinema-drawer-scroll" id="cn-drawer-sources-list">
          ${foldersHtml}
          ${foldersHtml && unassignedHtml ? `<div class="pc-sb-divider" style="margin:4px 10px;"></div>` : ''}
          <div class="pc-sb-unassigned-zone" data-drop-unassigned="1">
            ${unassignedHtml}
            ${folders.length > 0 && !drawerFilter ? `<div class="pc-sb-drop-out-hint">拖到此处移出分类</div>` : ''}
          </div>
          ${!foldersHtml && !unassignedHtml ? `<div style="padding:20px 12px;text-align:center;font-size:12px;color:var(--text-muted);">未找到匹配的内容源</div>` : ''}
        </div>
        <div class="cinema-drawer-foot">
          <button class="pc-sb-item" id="cn-drawer-web-cinema">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
            <span>网页直接观影</span>
          </button>
          <button class="pc-sb-item" id="cn-drawer-all-sources">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
            <span>全部内容源 (${allSources.length})</span>
          </button>
          <button class="pc-sb-item" id="cn-drawer-folders-mgr">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
            <span>分类收纳管理</span>
          </button>
        </div>
      </aside>
    `;

    const barEl = host.querySelector('#cinema-topbar');
    if (viewRoot && barEl) {
      const onScroll = () => {
        const next = viewRoot.scrollTop > 24;
        if (barEl.classList.contains('is-scrolled') !== next) {
          barEl.classList.toggle('is-scrolled', next);
          updateLiquidGlassTone();
        }
      };
      viewRoot.addEventListener('scroll', onScroll, { passive: true });
      topbarScrollCleanup = () => viewRoot.removeEventListener('scroll', onScroll);
    }

    const sliderEl = host.querySelector('#cn-pill-slider');
    const activeTabEl = host.querySelector('.cinema-apple-pill .cinema-nav-tab.is-active');
    if (sliderEl && activeTabEl) {
      const targetX = activeTabEl.offsetLeft;
      const targetW = activeTabEl.offsetWidth;
      if (lastPillSlider) {
        sliderEl.style.transition = 'none';
        sliderEl.style.width = `${lastPillSlider.w}px`;
        sliderEl.style.transform = `translateX(${lastPillSlider.x}px)`;
        void sliderEl.offsetWidth;
        sliderEl.style.transition = '';
      }
      requestAnimationFrame(() => {
        sliderEl.style.width = `${targetW}px`;
        sliderEl.style.transform = `translateX(${targetX}px)`;
        lastPillSlider = { x: targetX, w: targetW };
      });
    } else if (sliderEl) {
      sliderEl.style.opacity = '0';
      lastPillSlider = null;
    }

    host.querySelector('#cn-detail-back')?.addEventListener('click', () => {
      const innerBack = document.getElementById('detail-back');
      if (innerBack) innerBack.click();
      else popRoute();
    });
    host.querySelector('#cn-detail-more')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const innerMore = document.getElementById('detail-more');
      if (innerMore) innerMore.click();
    });
    host.querySelector('#cn-brand-home')?.addEventListener('click', () => {
      drawerOpen = false;
      navigateTab('discover');
    });
    host.querySelector('#cn-exit-second')?.addEventListener('click', async () => {
      drawerOpen = false;
      invalidateDiscoverCache();
      await switchSpace('primary');
      showToast('已返回第一空间');
    });
    host.querySelector('#cn-source-drawer-btn')?.addEventListener('click', () => {
      drawerOpen = !drawerOpen;
      syncDrawerDomState();
    });
    host.querySelector('#cinema-drawer-backdrop')?.addEventListener('click', () => {
      drawerOpen = false;
      syncDrawerDomState();
    });
    host.querySelector('#cn-drawer-close')?.addEventListener('click', () => {
      drawerOpen = false;
      syncDrawerDomState();
    });
    host.querySelector('#cn-search-btn')?.addEventListener('click', () => {
      drawerOpen = false;
      const curSid = state.settings.homeSourceId;
      pushRoute({ name: 'search', params: curSid ? { sourceId: curSid } : {} });
    });
    host.querySelector('#cn-refresh-btn')?.addEventListener('click', () => {
      if (document.getElementById('web-canvas-slot')) {
        callHost('webView.reload').catch(() => {});
        return;
      }
      const btn = document.getElementById('btn-refresh-discover');
      if (btn) btn.click();
      else {
        invalidateDiscoverCache(state.settings.homeSourceId);
        notify();
      }
    });
    host.querySelector('#cn-theme-toggle-btn')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const nextMode = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      btn.classList.toggle('theme-toggle--toggled', nextMode === 'light');
      applyThemeWithTransition(() => {
        saveSettings({ themeMode: nextMode }, true).catch(() => {});
        refreshLiquidGlass();
        updateLiquidGlassTone();
      }, e).catch(() => {});
    });
    host.querySelector('#cn-settings-btn')?.addEventListener('click', () => {
      drawerOpen = false;
      navigateTab('settings');
    });
    host.querySelectorAll('[data-cn-nav]').forEach(btn => {
      btn.addEventListener('click', () => {
        drawerOpen = false;
        const nav = btn.dataset.cnNav;
        if (nav === 'favorites' || nav === 'history' || nav === 'downloads') {
          if (state.tab !== 'favorites' || state.favSegment !== nav) {
            navigateTab('favorites', nav);
            setFavSegment(nav);
          } else {
            navigateTab('favorites', nav);
          }
          return;
        }
        navigateTab(nav);
      });
    });

    host.querySelector('#cn-drawer-web-cinema')?.addEventListener('click', () => {
      drawerOpen = false;
      syncDrawerDomState();
      openWebCinemaModal();
    });
    host.querySelector('#cn-drawer-all-sources')?.addEventListener('click', () => {
      drawerOpen = false;
      syncDrawerDomState();
      openSourceSheet({ allowManage: true });
    });
    host.querySelector('#cn-drawer-folders-mgr')?.addEventListener('click', () => {
      drawerOpen = false;
      syncDrawerDomState();
      openFolderManagerModal();
    });
    host.querySelector('#cn-drawer-add-source')?.addEventListener('click', () => {
      drawerOpen = false;
      setActiveSettingsSection('sources', 'import');
      state.tab = 'settings';
      clearRoutes();
      notify();
    });
    host.querySelector('#cn-drawer-toggle-folders')?.addEventListener('click', async () => {
      const curList = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
      if (curList.length === 0) return;
      const allNowCollapsed = curList.every(f => f.collapsed);
      const next = curList.map(f => ({ ...f, collapsed: !allNowCollapsed }));
      await saveSettings({ sourceFolders: next }, true);
      mutateDrawerTree();
      showToast(allNowCollapsed ? '已展开全部分类' : '已收起全部分类');
    });

    const filterInput = host.querySelector('#cn-drawer-filter');
    filterInput?.addEventListener('input', (e) => {
      drawerFilter = e.target.value;
      renderDrawerSourcesList(drawerFilter);
    });

    const drawerScrollEl = host.querySelector('#cn-drawer-sources-list');
    if (drawerScrollEl) {
      drawerScrollEl.scrollTop = savedSourcesScrollTop;
      drawerScrollEl.addEventListener('scroll', () => {
        savedSourcesScrollTop = drawerScrollEl.scrollTop;
      }, { passive: true });
    }

    bindSourcesTreeEvents(host, '#cinema-source-drawer', {
      onSourcePicked: () => {
        drawerOpen = false;
        syncDrawerDomState();
      },
      onTreeMutated: mutateDrawerTree
    });

    window.dispatchEvent(new Event('mht:sidebar-rendered'));
    refreshLiquidGlass();
    return;
  }

  drawerOpen = false;
  const allSources = getAllHomeSources();
  const activeNav = state.route?.name === 'search'
    ? 'search'
    : (state.tab === 'favorites' ? (state.favSegment || 'favorites') : state.tab);

  const { folders, foldersHtml, unassignedSources, unassignedHtml } = buildSourcesTreeHtml(allSources, activeNav);

  const navItems = [
    { id: 'discover', label: '发现', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>` },
    { id: 'search', label: '聚合搜索', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>` },
    { id: 'favorites', label: '收藏', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>` },
    { id: 'history', label: '历史记录', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>` },
    { id: 'downloads', label: '离线下载', icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>` }
  ];

  host.innerHTML = `
    <aside class="pc-sidebar ${effectiveCollapsed ? 'is-collapsed' : ''} ${isPlexRail ? 'is-plex-rail' : ''}" aria-label="PC 侧边栏">
      <div class="pc-sb-brand">
        ${effectiveCollapsed
          ? `<button class="pc-sb-collapsed-brand" id="sb-expand-drawer" title="${isPlexRail ? '切换内容源' : '展开侧边栏'}" aria-label="${isPlexRail ? '切换内容源' : '展开侧边栏'}">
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

      ${state.space === 'second' && !effectiveCollapsed ? `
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
          <button class="pc-sb-section-add" id="sb-quick-add-source" title="添加 / 导入内容源" aria-label="添加 / 导入内容源">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
        </div>
      </div>
      <div class="pc-sb-sources-scroll">
        ${foldersHtml}
        ${folders.length > 0 && unassignedSources.length > 0 ? `<div class="pc-sb-divider" style="margin:4px 10px;"></div>` : ''}
        <div class="pc-sb-unassigned-zone" data-drop-unassigned="1">
          ${unassignedHtml}
          ${folders.length > 0 ? `<div class="pc-sb-drop-out-hint">拖到此处移出分类</div>` : ''}
        </div>
      </div>

      <div id="sb-audio-dock" class="sb-audio-dock"></div>
      <div class="pc-sb-footer">
        <button class="pc-sb-item" id="sb-web-cinema" title="输入任意网址直接观影">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
          <span>网页直接观影</span>
        </button>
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
    if (isPlexRail) {
      openSourceSheet();
      return;
    }
    sidebarCollapsed = false;
    renderBottomNav();
  });
  host.querySelector('#sb-logo-expand')?.addEventListener('click', () => {
    sidebarCollapsed = false;
    renderBottomNav();
  });
  host.querySelector('#sb-web-cinema')?.addEventListener('click', openWebCinemaModal);
  host.querySelector('#sb-all-sources')?.addEventListener('click', openSourceSheet);
  host.querySelector('#sb-quick-add-source')?.addEventListener('click', () => {
    setActiveSettingsSection('sources', 'import');
    state.tab = 'settings';
    clearRoutes();
    notify();
  });
  host.querySelector('#sb-toggle-all-folders')?.addEventListener('click', async () => {
    const curFolders = Array.isArray(state.settings.sourceFolders) ? state.settings.sourceFolders : [];
    if (curFolders.length === 0) return;
    const allCollapsed = curFolders.every(f => f.collapsed);
    const next = curFolders.map(f => ({ ...f, collapsed: !allCollapsed }));
    await saveSettings({ sourceFolders: next });
    showToast(allCollapsed ? '已展开全部分类' : '已收起全部分类');
  });

  bindSourcesTreeEvents(host, '.pc-sidebar');

  host.querySelectorAll('[data-sb-nav]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.sbNav;
    if (id === 'search') {
      const curSid = state.settings.homeSourceId;
      pushRoute({ name: 'search', params: curSid ? { sourceId: curSid } : {} });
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
  window.dispatchEvent(new Event('mht:sidebar-rendered'));
  refreshLiquidGlass();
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
  document.getElementById('pc-sb-ctx-submenu')?.remove();

  const renderMenuList = (list) => list.map((it, idx) => {
    if (it.divider) return `<div class="pc-sb-ctx-divider"></div>`;
    const hasSub = Array.isArray(it.children) && it.children.length > 0;
    return `<button class="pc-sb-ctx-item ${it.danger ? 'is-danger' : ''} ${hasSub ? 'has-sub' : ''}" data-ctx-idx="${idx}"><span>${escapeHtml(it.label)}</span>${hasSub ? '<span class="pc-sb-ctx-arrow">▸</span>' : ''}</button>`;
  }).join('');

  const menu = document.createElement('div');
  menu.id = 'pc-sb-ctx-menu';
  menu.className = 'pc-sb-ctx-menu';
  menu.innerHTML = renderMenuList(items);
  document.body.appendChild(menu);

  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 10);
  const top = Math.min(y, window.innerHeight - rect.height - 10);
  menu.style.left = Math.max(8, left) + 'px';
  menu.style.top = Math.max(8, top) + 'px';

  let submenu = null;
  let closeSubTimer = null;
  const closeSub = () => {
    clearTimeout(closeSubTimer);
    if (submenu) { submenu.remove(); submenu = null; }
  };
  const close = () => {
    closeSub();
    menu.remove();
    document.removeEventListener('mousedown', onDown);
    document.removeEventListener('keydown', onKey);
  };
  const onDown = (ev) => {
    if (!menu.contains(ev.target) && (!submenu || !submenu.contains(ev.target))) close();
  };
  const onKey = (ev) => { if (ev.key === 'Escape') close(); };
  setTimeout(() => {
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
  }, 0);

  const openSubmenu = (anchorBtn, children) => {
    closeSub();
    submenu = document.createElement('div');
    submenu.id = 'pc-sb-ctx-submenu';
    submenu.className = 'pc-sb-ctx-menu pc-sb-ctx-submenu';
    submenu.innerHTML = renderMenuList(children);
    document.body.appendChild(submenu);
    const aRect = anchorBtn.getBoundingClientRect();
    const sRect = submenu.getBoundingClientRect();
    const subLeft = (aRect.right + sRect.width + 10 <= window.innerWidth)
      ? aRect.right + 4
      : Math.max(8, aRect.left - sRect.width - 4);
    const subTop = Math.min(aRect.top, window.innerHeight - sRect.height - 10);
    submenu.style.left = subLeft + 'px';
    submenu.style.top = Math.max(8, subTop) + 'px';
    submenu.addEventListener('mouseenter', () => clearTimeout(closeSubTimer));
    submenu.addEventListener('mouseleave', () => { closeSubTimer = setTimeout(closeSub, 180); });
    submenu.querySelectorAll('[data-ctx-idx]').forEach(sbtn => {
      sbtn.addEventListener('click', async () => {
        const subIt = children[Number(sbtn.dataset.ctxIdx)];
        close();
        if (subIt?.onClick) await subIt.onClick();
      });
    });
  };

  menu.querySelectorAll('[data-ctx-idx]').forEach(btn => {
    const it = items[Number(btn.dataset.ctxIdx)];
    if (Array.isArray(it?.children) && it.children.length > 0) {
      btn.addEventListener('mouseenter', () => {
        clearTimeout(closeSubTimer);
        openSubmenu(btn, it.children);
      });
      btn.addEventListener('mouseleave', () => {
        closeSubTimer = setTimeout(closeSub, 180);
      });
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openSubmenu(btn, it.children);
      });
    } else {
      btn.addEventListener('mouseenter', () => closeSub());
      btn.addEventListener('click', async () => {
        close();
        if (it?.onClick) await it.onClick();
      });
    }
  });
}

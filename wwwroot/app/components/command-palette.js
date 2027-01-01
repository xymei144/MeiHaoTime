import { state, clearRoutes, pushRoute, saveSettings, applyThemeWithTransition, notify, switchSpace } from '../core/state.js';
import { getAllHomeSources } from '../core/source-runtime.js';
import { invalidateDiscoverCache } from '../views/discover.js';
import { setActiveSettingsSection } from '../views/settings.js';
import { renderSourceIconHtml } from '../views/source-sheet.js';
import { escapeHtml } from './poster-card.js';
import { svgIcon } from './icons.js';
import { callHost, showToast } from '../core/bridge.js';

let paletteBound = false;
let overlayEl = null;
let selectedIdx = 0;

function closePalette() {
  if (!overlayEl) return;
  overlayEl.remove();
  overlayEl = null;
  setTimeout(() => window.__mhtWebSlotResize?.(), 80);
}

function buildCommands(query) {
  const q = String(query || '').trim().toLowerCase();
  const items = [];

  if (q) {
    items.push({
      id: 'search-all',
      group: '搜索',
      iconHtml: `<span class="cmdk-ico">${svgIcon('search', 16)}</span>`,
      title: `全网聚合搜索「${query.trim()}」`,
      hint: 'Enter',
      run: () => pushRoute({ name: 'search', params: { initialQuery: query.trim() } })
    });
  }

  const actions = [
    { id: 'theme-appletv', group: '主题风格', icon: 'sparkles', title: '切换主题：液态玻璃（沉浸通透）', hint: '主题', run: () => applyThemeWithTransition(() => saveSettings({ cinemaTheme: 'appletv', navLayout: 'topbar' })) },
    { id: 'theme-netflix', group: '主题风格', icon: 'film', title: '切换主题：暗夜影院（硬核方角）', hint: '主题', run: () => applyThemeWithTransition(() => saveSettings({ cinemaTheme: 'netflix', navLayout: 'topbar' })) },
    { id: 'toggle-mode', group: '外观', icon: 'appearance', title: `切换深浅外观（当前：${state.settings.themeMode === 'light' ? '浅色' : '深色'}）`, hint: '外观', run: () => applyThemeWithTransition(() => saveSettings({ themeMode: state.settings.themeMode === 'light' ? 'dark' : 'light' })) },
    { id: 'go-settings', group: '导航', icon: 'settings', title: '打开设置', hint: '页面', run: () => { setActiveSettingsSection('appearance'); state.tab = 'settings'; clearRoutes(); } },
    { id: 'switch-space', group: '隐私', icon: 'lock', title: state.space === 'second' ? '返回第一空间' : '进入第二空间', hint: '空间', run: async () => { invalidateDiscoverCache(); await switchSpace(state.space === 'second' ? 'primary' : 'second'); } }
  ];

  actions.forEach(a => {
    if (!q || a.title.toLowerCase().includes(q) || a.group.toLowerCase().includes(q)) {
      items.push({
        ...a,
        iconHtml: `<span class="cmdk-ico">${svgIcon(a.icon, 16)}</span>`
      });
    }
  });

  const sources = getAllHomeSources();
  const matchedSources = sources.filter(s => !q || (s.name || '').toLowerCase().includes(q) || (s.group || '').toLowerCase().includes(q));
  matchedSources.slice(0, q ? 12 : 6).forEach(s => {
    items.push({
      id: `src:${s.id}`,
      group: '切换内容源',
      iconHtml: `<span class="cmdk-ico">${renderSourceIconHtml(s, 18)}</span>`,
      title: s.name,
      hint: s.group || '内置',
      run: async () => {
        await saveSettings({ homeSourceId: s.id });
        state.tab = 'discover';
        clearRoutes();
        showToast(`已切换到「${s.name}」`);
      }
    });
  });

  return items;
}

export function openCommandPalette() {
  if (overlayEl) {
    closePalette();
    return;
  }
  callHost('webView.hide', { stopMedia: false }).catch(() => {});
  selectedIdx = 0;

  overlayEl = document.createElement('div');
  overlayEl.id = 'mht-cmdk-backdrop';
  overlayEl.className = 'cmdk-backdrop';
  overlayEl.innerHTML = `
    <div class="cmdk-dialog" role="dialog" aria-label="快捷命令面板">
      <div class="cmdk-input-row">
        <span class="cmdk-search-ico">${svgIcon('search', 16)}</span>
        <input id="cmdk-input" type="text" placeholder="搜索片名、切换内容源、或输入命令（主题/深浅/设置）..." autocomplete="off" />
        <kbd class="cmdk-kbd">Esc</kbd>
      </div>
      <div class="cmdk-list" id="cmdk-list"></div>
    </div>
  `;
  document.body.appendChild(overlayEl);

  const input = overlayEl.querySelector('#cmdk-input');
  const listEl = overlayEl.querySelector('#cmdk-list');
  let curItems = [];

  const renderList = () => {
    curItems = buildCommands(input.value);
    if (selectedIdx >= curItems.length) selectedIdx = Math.max(0, curItems.length - 1);
    if (curItems.length === 0) {
      listEl.innerHTML = `<div class="cmdk-empty">没有匹配的命令或内容源</div>`;
      return;
    }
    let lastGroup = '';
    listEl.innerHTML = curItems.map((it, idx) => {
      const grp = it.group !== lastGroup ? `<div class="cmdk-group">${escapeHtml(it.group)}</div>` : '';
      lastGroup = it.group;
      return `${grp}<button type="button" class="cmdk-item ${idx === selectedIdx ? 'is-active' : ''}" data-cmdk-idx="${idx}">
        ${it.iconHtml}
        <span class="cmdk-item-title">${escapeHtml(it.title)}</span>
        <span class="cmdk-item-hint">${escapeHtml(it.hint)}</span>
      </button>`;
    }).join('');

    listEl.querySelectorAll('[data-cmdk-idx]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const item = curItems[Number(btn.dataset.cmdkIdx)];
        closePalette();
        if (item?.run) await item.run();
        notify();
      });
    });
  };

  overlayEl.addEventListener('mousedown', (e) => {
    if (e.target === overlayEl) closePalette();
  });
  input.addEventListener('input', () => {
    selectedIdx = 0;
    renderList();
  });
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closePalette();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (curItems.length > 0) {
        selectedIdx = (selectedIdx + 1) % curItems.length;
        renderList();
        listEl.querySelector('.cmdk-item.is-active')?.scrollIntoView({ block: 'nearest' });
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (curItems.length > 0) {
        selectedIdx = (selectedIdx - 1 + curItems.length) % curItems.length;
        renderList();
        listEl.querySelector('.cmdk-item.is-active')?.scrollIntoView({ block: 'nearest' });
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const item = curItems[selectedIdx] || curItems[0];
      closePalette();
      if (item?.run) await item.run();
      notify();
    }
  });

  renderList();
  input.focus();
}

export function initCommandPalette() {
  if (paletteBound) return;
  paletteBound = true;
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
    }
  });
}

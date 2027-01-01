import { state, BUILD_INFO, THEME_COLORS, normalizeThemeColor, getThemeNativeNavLayout, saveSettings, saveSources, applyThemeWithTransition, switchSpace, syncSettingsFromPrimarySpace, getSourceSortPref, setSourceSortPref, togglePinSource, isSourcePinned, isSourceAbnormal, sortSourcesList } from '../core/state.js';
import { getAllHomeSources, findSourceById, getJsSourceMeta, updateJsSourceSettings, detectImportType, checkSourceHealth, updateRemoteSource, inspectAndNormalizeJsSource, invokeJsLogin } from '../core/source-runtime.js';
import { invalidateDiscoverCache } from './discover.js';
import { parseXtreamUrl } from '../core/m3u.js';
import { getDiagLogs, clearDiagLogs, exportDiagText, logDiag } from '../core/diagnostics.js';
import { openSourceSheet, openFolderManagerModal, renderSourceIconHtml } from './source-sheet.js';
import { callHost, showToast, showPromptDialog, showConfirmDialog } from '../core/bridge.js';
import { checkForAppUpdate, startBackgroundDownload, cancelBackgroundDownload, installDownloadedUpdate } from '../core/updater.js';
import { showUpdateAnnouncementModal } from '../core/changelog.js';
import { loadArtworkCache, clearArtworkCache, getArtworkCacheCount } from '../core/tmdb.js';
import { detectProxyInputFormat, parseProxyContent, parseSubscriptionUserinfo, extractSubscriptionTitle, isPriorityNodeDegraded, buildSingBoxConfig, normalizeSidecarProxyState, getAllSidecarNodes } from '../core/proxy-parser.js';
import { escapeHtml, escapeAttr } from '../components/poster-card.js';
import { badgeBox } from '../components/icons.js';
import { refreshLiquidGlass } from '../components/liquid-glass.js';
import { renderThemeToggleBtn, initSegmentedSliders } from '../components/micro-motion.js';

let activeSection = 'appearance'; // appearance | playback | enhance | danmaku | sources | data
let activeSourceTab = 'import';   // import | js | vod | live | builtin
let settingsFilter = '';
let cachedUsage = null;
let sidecarStatus = null;
let diagFilter = 'all';           // all | import | health | play | error
let pendingScrollTargetId = '';
let lastImportLogs = [];
let lastHealthLogs = [];
let importOnlyFail = false;
let healthOnlyFail = false;

const SECTION_KEYWORDS = {
  appearance: '外观 窗口 大小 尺寸 主题 颜色 深浅 海报 密度 布局 导航 风格 毛玻璃 密码 第二空间',
  playback: '播放 引擎 mpv webview2 画面 比例 广告 跳过 片头 片尾 连播 进度 并发',
  enhance: '画质 超分 补帧 小黄鸭 lossless scaling rtx hdr deband 去色带 显卡 独显 gpu-next 自动切换',
  danmaku: '弹幕 字幕 字号 密度 屏蔽 透明 弹弹play',
  sources: '内容源 导入 js vod 直播 体检 更新 停用 追新 播客 电台 分类 收纳',
  data: '更新 升级 软件 版本 tmdb 网关 代理 镜像 epg 缓存 记录 备份 恢复 下载 目录 诊断 日志 关于'
};

export function setActiveSettingsSection(sec, sourceTab) {
  activeSection = sec || 'appearance';
  if (sourceTab) activeSourceTab = sourceTab;
}

export function renderSettings(root) {
  if (root.querySelector('.settings-desk')) {
    root.querySelectorAll('[data-set-nav]').forEach(x => x.classList.toggle('is-active', x.dataset.setNav === activeSection));
    const spSpan = root.querySelector('#set-switch-space span');
    if (spSpan) spSpan.textContent = state.space === 'second' ? '返回第一空间' : '进入第二空间';
    renderActivePane(root, true);
    return;
  }

  const navItems = [
    { id: 'appearance', label: '外观与窗口', icon: badgeBox('appearance', 'var(--accent-tint)', 'var(--accent-primary)') },
    { id: 'playback', label: '播放控制', icon: badgeBox('play', 'var(--bg-pill)', 'var(--text-primary)') },
    { id: 'enhance', label: '画质与补帧', icon: badgeBox('gauge', 'var(--bg-pill)', 'var(--text-primary)') },
    { id: 'danmaku', label: '弹幕与字幕', icon: badgeBox('danmaku', 'var(--bg-pill)', 'var(--text-primary)') },
    { id: 'sources', label: '内容源管理', icon: badgeBox('layers', 'var(--bg-pill)', 'var(--text-primary)') },
    { id: 'data', label: '网络与数据', icon: badgeBox('database', 'var(--bg-pill)', 'var(--text-primary)') }
  ];

  root.innerHTML = `
    <div class="settings-desk">
      <aside class="settings-nav">
        <div class="settings-nav-title">
          <span>设置</span>
        </div>
        <div class="settings-nav-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="settings-search" type="text" placeholder="搜索设置项..." value="${escapeAttr(settingsFilter)}" />
        </div>
        ${navItems.map(n => `
          <button class="settings-nav-item ${activeSection === n.id ? 'is-active' : ''}" data-set-nav="${n.id}">
            ${n.icon}
            <span style="flex:1;text-align:left;">${n.label}</span>
            ${n.id === 'data' && state.updateInfo?.hasUpdate ? `<span style="width:7px;height:7px;border-radius:50%;background:var(--accent-primary);flex:0 0 auto;" title="有新版本"></span>` : ''}
          </button>
        `).join('')}

        <div class="settings-nav-foot">
          <button class="settings-nav-item" id="set-open-sources">
            ${badgeBox('home', 'var(--bg-pill)', 'var(--text-secondary)')}
            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">全部内容源</span>
          </button>
          <button class="settings-nav-item" id="set-open-folders">
            ${badgeBox('grid', 'var(--bg-pill)', 'var(--text-secondary)')}
            <span>分类收纳管理</span>
          </button>
          <button class="settings-nav-item" id="set-switch-space">
            ${badgeBox('lock', 'rgba(244,63,94,0.14)', '#fb7185')}
            <span>${state.space === 'second' ? '返回第一空间' : '进入第二空间'}</span>
          </button>
        </div>
      </aside>

      <main class="settings-pane" id="settings-pane">
        <div class="settings-pane-inner" id="settings-pane-inner"></div>
      </main>
    </div>
  `;

  root.querySelectorAll('[data-set-nav]').forEach(btn => btn.addEventListener('click', () => {
    activeSection = btn.dataset.setNav;
    root.querySelectorAll('[data-set-nav]').forEach(x => x.classList.toggle('is-active', x.dataset.setNav === activeSection));
    renderActivePane(root, false);
  }));

  root.querySelector('#set-open-sources')?.addEventListener('click', openSourceSheet);
  root.querySelector('#set-open-folders')?.addEventListener('click', () => openFolderManagerModal());
  root.querySelector('#set-switch-space')?.addEventListener('click', async () => {
    const target = state.space === 'second' ? 'primary' : 'second';
    if (target === 'second' && state.settings.secondSpacePass) {
      const ok = await promptSecondSpacePass(state.settings.secondSpacePass);
      if (!ok) return;
    }
    invalidateDiscoverCache();
    await switchSpace(target);
    showToast(target === 'second' ? '已进入第二空间' : '已返回第一空间');
  });

  const searchInput = root.querySelector('#settings-search');
  searchInput?.addEventListener('input', (e) => {
    settingsFilter = e.target.value;
    const q = settingsFilter.trim().toLowerCase();
    if (q) {
      const curMatch = SECTION_KEYWORDS[activeSection]?.includes(q);
      if (!curMatch) {
        const hit = Object.entries(SECTION_KEYWORDS).find(([, kw]) => kw.includes(q));
        if (hit && hit[0] !== activeSection) {
          activeSection = hit[0];
          root.querySelectorAll('[data-set-nav]').forEach(x => x.classList.toggle('is-active', x.dataset.setNav === activeSection));
        }
      }
    }
    renderActivePane(root);
  });

  renderActivePane(root, false);
}

export async function renderSettingsSub(root, params) {
  const subId = params?.subId || 'appearance';
  if (subId === 'appearance') activeSection = 'appearance';
  else if (subId === 'player') activeSection = 'playback';
  else if (subId === 'enhance') activeSection = 'enhance';
  else if (subId === 'danmaku') activeSection = 'danmaku';
  else if (['import', 'js', 'vod', 'live', 'builtin'].includes(subId)) {
    activeSection = 'sources';
    activeSourceTab = subId;
  } else {
    activeSection = 'data';
  }
  renderSettings(root);
}

function renderActivePane(root, preserveScroll = true) {
  const inner = root.querySelector('#settings-pane-inner');
  if (!inner) return;
  const pane = root.querySelector('#settings-pane');
  const prevScrollTop = preserveScroll && pane ? pane.scrollTop : 0;
  const prevRootScrollTop = preserveScroll ? root.scrollTop : 0;

  if (activeSection === 'appearance') {
    inner.innerHTML = renderAppearanceHtml();
    bindAppearanceEvents(root, inner);
  } else if (activeSection === 'playback') {
    inner.innerHTML = renderPlaybackHtml();
    bindPlaybackEvents(root, inner);
  } else if (activeSection === 'enhance') {
    inner.innerHTML = renderEnhanceHtml();
    bindEnhanceEvents(root, inner);
  } else if (activeSection === 'danmaku') {
    inner.innerHTML = renderDanmakuHtml();
    bindDanmakuEvents(root, inner);
  } else if (activeSection === 'sources') {
    inner.innerHTML = renderSourcesHtml();
    bindSourcesEvents(root, inner);
  } else {
    inner.innerHTML = renderDataHtml();
    bindDataEvents(root, inner);
    callHost('cache.getUsage').then(res => {
      if (!res) return;
      cachedUsage = res;
      const totEl = inner.querySelector('#cache-total-usage');
      if (totEl) totEl.textContent = `共占用 ${res.totalMb ?? 0} MB`;
      const apiEl = inner.querySelector('#api-cache-usage');
      if (apiEl) apiEl.textContent = `内存 ${state.apiCache.size} 条 · 磁盘 ${res.apiDiskKb ?? 0} KB（时效 ${state.settings.apiCacheMinutes} 分钟）`;
      const imgEl = inner.querySelector('#img-cache-usage');
      const rawLimit = Number(state.settings.imageCacheMb || 100);
      const effectiveLimit = [50, 100, 200].reduce((best, v) => Math.abs(v - rawLimit) < Math.abs(best - rawLimit) ? v : best, 100);
      if (imgEl) imgEl.textContent = `主缓存 ${res.webMainMb ?? 0} MB + 辅助 ${res.webAuxMb ?? 0} MB（上限 ${effectiveLimit} MB，修改后重启生效）`;
      const artEl = inner.querySelector('#artwork-cache-usage');
      if (artEl) artEl.textContent = `已缓存 ${getArtworkCacheCount()} 部 · 占用 ${res.artworkKb ?? 0} KB（长期有效）`;
    }).catch(() => {});
    loadArtworkCache().then(() => {
      const artEl = inner.querySelector('#artwork-cache-usage');
      if (artEl) artEl.textContent = `已缓存 ${getArtworkCacheCount()} 部 · 占用 ${cachedUsage?.artworkKb ?? 0} KB（长期有效）`;
    }).catch(() => {});
  }

  applyPaneSearchFilter(inner);
  if (pendingScrollTargetId) {
    const targetId = pendingScrollTargetId;
    pendingScrollTargetId = '';
    requestAnimationFrame(() => {
      const el = inner.querySelector(`#${targetId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const prevBorder = el.style.borderColor;
        el.style.transition = 'border-color 240ms ease, box-shadow 240ms ease';
        el.style.borderColor = 'var(--accent-primary)';
        el.style.boxShadow = '0 0 0 2px var(--accent-tint)';
        setTimeout(() => {
          el.style.borderColor = prevBorder;
          el.style.boxShadow = '';
        }, 1400);
      }
    });
  } else if (preserveScroll) {
    if (pane) pane.scrollTop = prevScrollTop;
    root.scrollTop = prevRootScrollTop;
  } else {
    if (pane) pane.scrollTop = 0;
    root.scrollTop = 0;
    inner.classList.remove('is-pane-entering');
    void inner.offsetWidth;
    inner.classList.add('is-pane-entering');
    clearTimeout(inner._paneEnterTimer);
    inner._paneEnterTimer = setTimeout(() => inner.classList.remove('is-pane-entering'), 260);
  }
  initSegmentedSliders(inner);
}

function applyPaneSearchFilter(inner) {
  const q = settingsFilter.trim().toLowerCase();
  if (!q) return;
  inner.querySelectorAll('.set-card').forEach(card => {
    const rows = [...card.querySelectorAll('.set-row, .set-src-row')];
    if (rows.length === 0) return;
    let visibleCount = 0;
    rows.forEach(r => {
      const hit = r.textContent.toLowerCase().includes(q);
      r.style.display = hit ? '' : 'none';
      if (hit) visibleCount++;
    });
    card.style.display = visibleCount > 0 ? '' : 'none';
  });
}

// =========================================================
// Section 1: 外观与窗口
// =========================================================
function renderAppearanceHtml() {
  const winMode = state.settings.windowSizeMode || 'auto';
  const curW = Number(state.settings.windowCustomWidth || 1440);
  const curH = Number(state.settings.windowCustomHeight || 860);

  return `
    <div class="set-pane-head">
      <h1 class="set-pane-title">外观与窗口</h1>
      <span class="set-pane-sub">桌面布局、主题配色与启动窗口大小</span>
    </div>

    <div class="set-card">
      <div class="set-card-head">界面与排版</div>
      <div class="set-row is-stack">
        <div class="set-row-info">
          <div class="row-title">影院主题风格</div>
          <div class="row-sub">2 套独立旗舰设计语言：圆角、材质、顶栏排布、窗口按钮与播放器控制坞同步切换</div>
        </div>
        <div class="theme-preview-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));">
          ${[
            ['appletv', '液态玻璃', '清透水晶折射 · 16:9 悬浮画册', 'is-appletv'],
            ['netflix', '暗夜影院', '纯黑巨幕美学 · 悬停扩卡预览', 'is-netflix']
          ].map(([v, title, desc, cls]) => {
            const active = (state.settings.cinemaTheme || 'appletv') === v;
            const mockHtml = v === 'appletv'
              ? `<div class="theme-mini-mock is-ap" aria-hidden="true">
                   <div class="tm-ap-top"><span class="tm-ap-l"></span><span class="tm-ap-c"></span><span class="tm-ap-r"></span></div>
                   <div class="tm-ap-hero"></div>
                   <div class="tm-ap-rails"><span></span><span></span></div>
                 </div>`
              : `<div class="theme-mini-mock is-nf" aria-hidden="true">
                   <div class="tm-nf-top"><span class="tm-nf-logo"></span><span class="tm-nf-nav"></span></div>
                   <div class="tm-nf-hero"></div>
                   <div class="tm-nf-rails"><span></span><span></span><span></span><span></span></div>
                 </div>`;
            return `
              <button type="button" class="theme-preview-card ${cls} ${active ? 'is-active' : ''}" data-cinema-theme="${v}">
                ${mockHtml}
                <div class="theme-preview-meta">
                  <div class="theme-preview-title">${title}</div>
                  <div class="theme-preview-desc">${desc}</div>
                </div>
              </button>
            `;
          }).join('')}
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">外观模式</div>
          <div class="row-sub">支持深色、浅色与跟随 Windows 系统自动切换</div>
        </div>
        <div class="set-row-ctrl" style="display:flex;align-items:center;gap:10px;">
          ${renderThemeToggleBtn(document.documentElement.dataset.theme === 'light')}
          <div class="seg-control">
            ${[['dark', '深色'], ['light', '浅色'], ['system', '跟随系统']].map(([v, l]) =>
              `<button class="seg-btn ${state.settings.themeMode === v ? 'is-active' : ''}" data-theme-mode="${v}">${l}</button>`
            ).join('')}
          </div>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">海报尺寸密度</div>
          <div class="row-sub">全局联动发现页横向轨道与所有网格页的卡片大小</div>
        </div>
        <div class="set-row-ctrl">
          <div class="seg-control">
            ${[[3, '宽松'], [4, '标准'], [5, '紧凑']].map(([v, l]) =>
              `<button class="seg-btn ${Number(state.settings.posterDensity) === v ? 'is-active' : ''}" data-density="${v}">${l}</button>`
            ).join('')}
          </div>
        </div>
      </div>
      ${(state.settings.cinemaTheme || 'appletv') === 'appletv' ? `
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">减弱透明与模糊（流畅模式）</div>
          <div class="row-sub">关闭液态折射、毛玻璃、渐进羽化与 Q 弹 / 3D 视差动效，降低 GPU 与 CPU 占用</div>
        </div>
        <div class="set-row-ctrl">
          <button class="m3-switch ${(state.settings.uiStyle || 'glass') === 'pure' ? 'is-on' : ''}" id="sw-reduce-blur" aria-label="减弱透明与模糊"></button>
        </div>
      </div>
      ` : ''}
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">一镜到底转场动画</div>
          <div class="row-sub">点击海报进详情页时使用原生共享元素形变过渡</div>
        </div>
        <div class="set-row-ctrl">
          <button class="m3-switch ${state.settings.viewTransitions !== false ? 'is-on' : ''}" id="sw-view-transitions" aria-label="一镜到底转场动画"></button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">关闭窗口行为</div>
          <div class="row-sub">点击右上角关闭按钮时最小化到托盘或直接退出</div>
        </div>
        <div class="set-row-ctrl">
          <select id="set-close-action" class="set-select" style="width:170px;">
            <option value="ask" ${(state.settings.closeAction || 'ask') === 'ask' ? 'selected' : ''}>每次询问</option>
            <option value="tray" ${state.settings.closeAction === 'tray' ? 'selected' : ''}>最小化到托盘</option>
            <option value="exit" ${state.settings.closeAction === 'exit' ? 'selected' : ''}>直接退出软件</option>
          </select>
        </div>
      </div>
    </div>

    <div class="set-card">
      <div class="set-card-head">默认打开窗口大小</div>
      <div class="set-row is-stack">
        <div class="set-row-info">
          <div class="row-title">预设启动尺寸</div>
          <div class="row-sub">点击立即调整窗口，并在下次启动时生效</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${[
            ['auto', '自适应大屏 (92%)'],
            ['remember', '记住上次大小'],
            ['maximized', '启动最大化'],
            ['1280x760', '1280 × 760'],
            ['1440x860', '1440 × 860'],
            ['1600x960', '1600 × 960'],
            ['1920x1080', '1920 × 1080']
          ].map(([k, l]) => {
            const active = k.includes('x') ? (winMode === 'custom' && `${curW}x${curH}` === k) : winMode === k;
            return `<button class="chip-btn ${active ? 'is-active' : ''}" data-win-preset="${k}">${l}</button>`;
          }).join('')}
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">自定义宽高（px）</div>
          <div class="row-sub">最小 760 × 520，超出屏幕工作区时自动适配</div>
        </div>
        <div class="set-row-ctrl">
          <input id="win-custom-w" type="number" min="760" max="3840" value="${curW}" class="set-input" style="width:92px;" placeholder="宽" />
          <span style="color:var(--text-secondary);">×</span>
          <input id="win-custom-h" type="number" min="520" max="2160" value="${curH}" class="set-input" style="width:92px;" placeholder="高" />
          <button class="btn-tonal-pill" id="btn-win-custom-apply" style="height:34px;font-size:12px;">应用并保存</button>
          <button class="chip-btn" id="btn-win-use-cur" style="height:34px;">使用当前窗口</button>
        </div>
      </div>
    </div>

    <div class="set-card">
      <div class="set-card-head">隐私空间</div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">第二空间访问密码</div>
          <div class="row-sub">${state.settings.secondSpacePass ? '已开启密码保护' : '未设置密码，点击即可直接进入'}</div>
        </div>
        <div class="set-row-ctrl">
          <button class="btn-tonal-pill" id="btn-set-space-pass" style="height:32px;font-size:12px;">${state.settings.secondSpacePass ? '修改密码' : '设置密码'}</button>
          ${state.settings.secondSpacePass ? `<button class="btn-tonal-pill" id="btn-clr-space-pass" style="height:32px;font-size:12px;color:var(--accent-danger);">关闭</button>` : ''}
        </div>
      </div>
      ${state.space === 'second' ? `
        <div class="set-row">
          <div class="set-row-info">
            <div class="row-title">从第一空间同步软件配置</div>
            <div class="row-sub">仅同步外观、画质、音效、弹幕、代理与缓存上限（不同步源、排序、收藏、历史与下载目录）</div>
          </div>
          <button class="btn-tonal-pill" id="btn-sync-primary-cfg" style="height:32px;font-size:12px;">一键同步配置</button>
        </div>
      ` : ''}
    </div>
  `;
}

function bindAppearanceEvents(root, inner) {
  inner.querySelectorAll('[data-cinema-theme]').forEach(b => b.addEventListener('click', (e) => {
    const ct = b.dataset.cinemaTheme;
    applyThemeWithTransition(() => {
      saveSettings({ cinemaTheme: ct, navLayout: getThemeNativeNavLayout(ct) }).catch(() => {});
      renderActivePane(root);
    }, e).catch(() => {});
  }));
  inner.querySelector('#sw-reduce-blur')?.addEventListener('click', async (e) => {
    const isPure = (state.settings.uiStyle || 'glass') === 'pure';
    const nextPure = !isPure;
    e.currentTarget.classList.toggle('is-on', nextPure);
    document.documentElement.dataset.uiStyle = nextPure ? 'pure' : 'glass';
    await saveSettings({ uiStyle: nextPure ? 'pure' : 'glass' }, true);
    refreshLiquidGlass();
  });
  inner.querySelector('#sw-view-transitions')?.addEventListener('click', async (e) => {
    const nextVal = state.settings.viewTransitions === false;
    e.currentTarget.classList.toggle('is-on', nextVal);
    await saveSettings({ viewTransitions: nextVal }, true);
  });
  inner.querySelector('#set-close-action')?.addEventListener('change', async (e) => {
    await saveSettings({ closeAction: e.target.value || 'ask' }, true);
  });
  inner.querySelector('#btn-quick-theme-svg')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const nextMode = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    btn.classList.toggle('theme-toggle--toggled', nextMode === 'light');
    inner.querySelectorAll('[data-theme-mode]').forEach(x => x.classList.toggle('is-active', x.dataset.themeMode === nextMode));
    applyThemeWithTransition(() => {
      saveSettings({ themeMode: nextMode }, true).catch(() => {});
      refreshLiquidGlass();
    }, e).catch(() => {});
  });
  inner.querySelectorAll('[data-theme-mode]').forEach(b => b.addEventListener('click', (e) => {
    const mode = b.dataset.themeMode;
    inner.querySelectorAll('[data-theme-mode]').forEach(x => x.classList.toggle('is-active', x === b));
    applyThemeWithTransition(() => {
      saveSettings({ themeMode: mode }, true).catch(() => {});
      const qb = inner.querySelector('#btn-quick-theme-svg');
      if (qb) qb.classList.toggle('theme-toggle--toggled', document.documentElement.dataset.theme === 'light');
      refreshLiquidGlass();
    }, e).catch(() => {});
  }));
  inner.querySelectorAll('[data-theme-color]').forEach(b => b.addEventListener('click', async () => {
    const clr = b.dataset.themeColor;
    inner.querySelectorAll('[data-theme-color]').forEach(x => x.classList.toggle('is-active', x === b));
    await saveSettings({ themeColor: clr }, true);
  }));
  inner.querySelectorAll('[data-density]').forEach(b => b.addEventListener('click', async () => {
    const den = Number(b.dataset.density);
    inner.querySelectorAll('[data-density]').forEach(x => x.classList.toggle('is-active', x === b));
    await saveSettings({ posterDensity: den }, true);
  }));

  inner.querySelectorAll('[data-win-preset]').forEach(b => b.addEventListener('click', async () => {
    const key = b.dataset.winPreset;
    let mode = key;
    let width = Number(state.settings.windowCustomWidth || 1440);
    let height = Number(state.settings.windowCustomHeight || 860);
    if (key.includes('x')) {
      const [w, h] = key.split('x').map(Number);
      mode = 'custom';
      width = w;
      height = h;
      const wInp = inner.querySelector('#win-custom-w');
      const hInp = inner.querySelector('#win-custom-h');
      if (wInp) wInp.value = String(w);
      if (hInp) hInp.value = String(h);
    }
    inner.querySelectorAll('[data-win-preset]').forEach(x => x.classList.toggle('is-active', x === b));
    await saveSettings({ windowSizeMode: mode, windowCustomWidth: width, windowCustomHeight: height }, true);
    await callHost('window.setDefaultSize', { mode, width, height, applyNow: true }).catch(() => {});
    showToast(`默认窗口大小已设为：${b.textContent}`);
  }));

  inner.querySelector('#btn-win-custom-apply')?.addEventListener('click', async () => {
    const w = Math.max(760, Math.min(3840, Math.round(Number(inner.querySelector('#win-custom-w')?.value || 1440))));
    const h = Math.max(520, Math.min(2160, Math.round(Number(inner.querySelector('#win-custom-h')?.value || 860))));
    await saveSettings({ windowSizeMode: 'custom', windowCustomWidth: w, windowCustomHeight: h });
    await callHost('window.setDefaultSize', { mode: 'custom', width: w, height: h, applyNow: true }).catch(() => {});
    showToast(`已应用自定义默认窗口：${w} × ${h}`);
    renderActivePane(root);
  });

  inner.querySelector('#btn-win-use-cur')?.addEventListener('click', async () => {
    try {
      const st = await callHost('window.getState');
      const w = Math.max(760, Number(st?.width || 1440));
      const h = Math.max(520, Number(st?.height || 860));
      await saveSettings({ windowSizeMode: 'custom', windowCustomWidth: w, windowCustomHeight: h });
      await callHost('window.setDefaultSize', { mode: 'custom', width: w, height: h, applyNow: false }).catch(() => {});
      showToast(`已将当前窗口尺寸 (${w} × ${h}) 设为默认`);
      renderActivePane(root);
    } catch { }
  });

  inner.querySelector('#btn-set-space-pass')?.addEventListener('click', async () => {
    const p1 = await showPromptDialog({ title: '设置第二空间密码', message: '请输入新密码（留空取消）', placeholder: '请输入密码', inputType: 'password' });
    if (!p1) return;
    const p2 = await showPromptDialog({ title: '确认新密码', message: '请再次输入新密码确认', placeholder: '再次输入密码', inputType: 'password' });
    if (p1 !== p2) return showToast('两次密码不一致');
    await saveSettings({ secondSpacePass: p1 });
    showToast('已设置第二空间密码');
    renderActivePane(root);
  });
  inner.querySelector('#btn-clr-space-pass')?.addEventListener('click', async () => {
    await saveSettings({ secondSpacePass: '' });
    showToast('已关闭第二空间密码');
    renderActivePane(root);
  });
  inner.querySelector('#btn-sync-primary-cfg')?.addEventListener('click', async () => {
    const ok = await showConfirmDialog({
      title: '同步第一空间软件配置',
      message: '将第一空间的外观、画质、音效、弹幕、代理与缓存上限覆盖到当前第二空间（不会影响当前空间的内容源、排序、收藏、历史与密码）。是否继续？',
      confirmText: '立即同步'
    });
    if (!ok) return;
    const res = await syncSettingsFromPrimarySpace();
    if (res.ok) {
      showToast('已同步第一空间软件配置');
      renderActivePane(root);
    } else {
      showToast(res.message || '同步失败');
    }
  });
}

// =========================================================
// Section 2: 播放控制
// =========================================================
function renderPlaybackHtml() {
  return `
    <div class="set-pane-head">
      <h1 class="set-pane-title">播放控制</h1>
      <span class="set-pane-sub">播放内核、默认画面比例与跳过片头片尾</span>
    </div>

    <div class="set-card">
      <div class="set-card-head">播放器内核与行为</div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">默认播放引擎</div>
          <div class="row-sub">4K / HEVC 推荐使用 MPV 零拷贝硬解</div>
        </div>
        <div class="set-row-ctrl">
          <select id="pl-eng" class="set-select" style="width:230px;">
            <option value="web" ${state.settings.playerEngine === 'web' ? 'selected' : ''}>WebView2（内置 HLS）</option>
            <option value="mpv" ${state.settings.playerEngine === 'mpv' ? 'selected' : ''}>MPV（libmpv-2.dll）</option>
            <option value="mpv_hw" ${state.settings.playerEngine === 'mpv_hw' ? 'selected' : ''}>MPV 零拷贝硬解（推荐）</option>
          </select>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">默认画面比例</div>
          <div class="row-sub">进入播放页时的初始填充方式</div>
        </div>
        <div class="set-row-ctrl">
          <select id="pl-aspect" class="set-select" style="width:150px;">
            <option value="fit" ${state.settings.aspectMode === 'fit' ? 'selected' : ''}>适应</option>
            <option value="crop" ${state.settings.aspectMode === 'crop' ? 'selected' : ''}>裁切</option>
            <option value="stretch" ${state.settings.aspectMode === 'stretch' ? 'selected' : ''}>拉伸</option>
            <option value="pan" ${state.settings.aspectMode === 'pan' ? 'selected' : ''}>全景</option>
          </select>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">去插播广告（HLS 过滤）</div>
          <div class="row-sub">自动过滤 m3u8 中的插播广告分片</div>
        </div>
        <div class="set-row-ctrl">
          <select id="pl-adfilter" class="set-select" style="width:200px;">
            <option value="off" ${state.settings.adFilterScope === 'off' ? 'selected' : ''}>已关闭</option>
            <option value="vod" ${state.settings.adFilterScope === 'vod' ? 'selected' : ''}>仅 VOD 源</option>
            <option value="all" ${state.settings.adFilterScope === 'all' ? 'selected' : ''}>全部点播源（VOD + JS）</option>
          </select>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">自动播放下一集</div>
          <div class="row-sub">临近结尾或播完自动切换</div>
        </div>
        <button class="m3-switch ${state.settings.autoNext ? 'is-on' : ''}" id="sw-autonext"></button>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">自动连播方式</div>
          <div class="row-sub">智能：≤10分钟短剧播完无感秒切，长剧/动漫智能倒计时（电影自动防误连播）</div>
        </div>
        <div class="set-row-ctrl" style="display:flex;gap:6px;flex-wrap:wrap;">
          ${[
            ['smart', '智能模式'],
            ['seamless', '全部无感秒切'],
            ['countdown', '全部5秒倒计时']
          ].map(([k, lbl]) => `<button class="chip-btn ${(state.settings.autoNextMode || 'smart') === k ? 'is-active' : ''}" data-autonext-mode="${k}" style="height:30px;font-size:12px;">${lbl}</button>`).join('')}
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">记住播放进度</div>
          <div class="row-sub">自动续播上次观看位置</div>
        </div>
        <button class="m3-switch ${state.settings.rememberProgress ? 'is-on' : ''}" id="sw-remprog"></button>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">全局默认跳过片头 / 片尾（秒）</div>
          <div class="row-sub">单部剧未单独设定时使用此处默认值</div>
        </div>
        <div class="set-row-ctrl">
          <span class="row-sub">片头</span>
          <input id="pl-skip-intro" type="number" min="0" max="1800" class="set-input" style="width:84px;" value="${state.settings.skipIntroSec || 0}" />
          <span class="row-sub">片尾</span>
          <input id="pl-skip-outro" type="number" min="0" max="1800" class="set-input" style="width:84px;" value="${state.settings.skipOutroSec || 0}" />
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">离线下载并发线程数</div>
          <div class="row-sub">线程越多下载越快，视网络稳定性调整</div>
        </div>
        <div class="set-row-ctrl">
          <select id="dl-conc" class="set-select" style="width:160px;">
            <option value="2" ${Number(state.settings.downloadConcurrency) === 2 ? 'selected' : ''}>2 路（稳定）</option>
            <option value="4" ${Number(state.settings.downloadConcurrency || 4) === 4 ? 'selected' : ''}>4 路（推荐）</option>
            <option value="6" ${Number(state.settings.downloadConcurrency) === 6 ? 'selected' : ''}>6 路（高速）</option>
          </select>
          <button class="btn-primary-pill" id="save-player-btn">保存播放设置</button>
        </div>
      </div>
    </div>
  `;
}

// =========================================================
// Section 3: 画质与补帧
// =========================================================
function renderEnhanceHtml() {
  return `
    <div class="set-pane-head">
      <h1 class="set-pane-title">画质与补帧</h1>
      <span class="set-pane-sub">显卡硬件超分、着色器增强与 Lossless Scaling 联动</span>
    </div>
    <div class="set-card">
      <div class="set-card-head">
        <div class="set-card-title">画质增强与外挂补帧（MPV 引擎）</div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">显卡与硬件能力</div>
          <div class="row-sub" id="gpu-detect-summary">${escapeHtml(state.gpuInfo?.summary || '正在检测本机显卡能力...')}</div>
        </div>
        <div class="set-row-ctrl">
          <button class="btn-tonal-pill" id="btn-refresh-gpu">重新检测</button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">默认画质预设</div>
          <div class="row-sub">支持动漫超分、影视清晰化与 NVIDIA RTX 硬件超分（非 RTX 显卡自动回退通用模式）</div>
        </div>
        <div class="set-row-ctrl">
          <select id="en-preset" class="set-select">
            <option value="raw" ${state.settings.enhancePreset === 'raw' ? 'selected' : ''}>原画直出（默认）</option>
            <option value="anime_balanced" ${state.settings.enhancePreset === 'anime_balanced' ? 'selected' : ''}>动漫 · 均衡（Anime4K 轻量）</option>
            <option value="anime_ultra" ${state.settings.enhancePreset === 'anime_ultra' ? 'selected' : ''}>动漫 · 极致（线条重构）</option>
            <option value="cinema_clear" ${state.settings.enhancePreset === 'cinema_clear' ? 'selected' : ''}>影视 · 清晰（CAS 锐化）</option>
            <option value="rtx_vsr" ${state.settings.enhancePreset === 'rtx_vsr' ? 'selected' : ''}>NVIDIA RTX 超分（RTX 20/30/40/50）</option>
          </select>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">按内容类型自动切换画质</div>
          <div class="row-sub">开启后，看动漫自动切动漫超分、看影视自动切清晰/RTX、看直播自动开去色带</div>
        </div>
        <div class="set-row-ctrl">
          <button class="m3-switch ${state.settings.autoEnhanceByCategory ? 'is-on' : ''}" id="sw-auto-enhance"></button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">MPV 渲染后端</div>
          <div class="row-sub">推荐自动（优先 gpu-next，老旧显卡自动降级 gpu，绝不黑屏）</div>
        </div>
        <div class="set-row-ctrl">
          <select id="en-vo" class="set-select">
            <option value="auto" ${(state.settings.mpvVoMode || 'auto') === 'auto' ? 'selected' : ''}>自动推荐（gpu-next）</option>
            <option value="gpu" ${state.settings.mpvVoMode === 'gpu' ? 'selected' : ''}>兼容模式（gpu）</option>
          </select>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">双显卡优先使用 NVIDIA 独显</div>
          <div class="row-sub">笔记本双显卡自动绑定 d3d11-adapter，避免核显拖慢超分</div>
        </div>
        <div class="set-row-ctrl">
          <button class="m3-switch ${state.settings.preferDedicatedGpu !== false ? 'is-on' : ''}" id="sw-dgpu"></button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">默认开启去色带（Deband）</div>
          <div class="row-sub">减少低码率流媒体暗场马赛克与渐变断层</div>
        </div>
        <div class="set-row-ctrl">
          <button class="m3-switch ${state.settings.enhanceDeband ? 'is-on' : ''}" id="sw-deband"></button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">默认开启 MPV 平滑补帧</div>
          <div class="row-sub">内置免外挂，对齐高刷屏幕减少 24fps 电影抖动</div>
        </div>
        <div class="set-row-ctrl">
          <button class="m3-switch ${state.settings.enhanceInterpolation ? 'is-on' : ''}" id="sw-interp"></button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">RTX 视频 HDR</div>
          <div class="row-sub">将 SDR 影视实时转为 HDR（仅 RTX 显卡 + HDR 屏幕有效）</div>
        </div>
        <div class="set-row-ctrl">
          <button class="m3-switch ${state.settings.enhanceRtxHdr ? 'is-on' : ''}" id="sw-rtxhdr"></button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">Lossless Scaling（小黄鸭）路径</div>
          <div class="row-sub" id="ls-detect-sub">${state.lsStatus?.found ? `已就绪：${escapeHtml(state.lsStatus.path)}` : '未指定时将自动扫描 Steam / D:\\Games 等常见安装目录'}</div>
        </div>
        <div class="set-row-ctrl" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <input id="ls-path" class="set-input" style="width:260px;" value="${escapeAttr(state.settings.lsPath || state.lsStatus?.path || '')}" placeholder="自动检测或选择 LosslessScaling.exe" />
          <button class="btn-tonal-pill" id="btn-ls-detect">自动检测</button>
          <button class="btn-tonal-pill" id="btn-ls-pick">浏览选择</button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">小黄鸭联动触发热键</div>
          <div class="row-sub">需与 Lossless Scaling 设置中的缩放热键一致（默认 Ctrl+Alt+S）</div>
        </div>
        <div class="set-row-ctrl" style="display:flex;gap:8px;align-items:center;">
          <input id="ls-hotkey" class="set-input" style="width:150px;" value="${escapeAttr(state.settings.lsHotkey || 'Ctrl+Alt+S')}" placeholder="Ctrl+Alt+S" />
          <button class="btn-primary-pill" id="save-enhance-btn">保存画质配置</button>
        </div>
      </div>
    </div>
  `;
}

// =========================================================
// Section 4: 弹幕与字幕
// =========================================================
function renderDanmakuHtml() {
  return `
    <div class="set-pane-head">
      <h1 class="set-pane-title">弹幕与字幕</h1>
      <span class="set-pane-sub">弹弹play 接口、弹幕显示样式与外挂字幕偏好</span>
    </div>
    <div class="set-card">
      <div class="set-card-head">弹幕设置</div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">默认弹幕开关</div>
          <div class="row-sub">与播放器同步，记住最后一次状态</div>
        </div>
        <button class="m3-switch ${state.settings.danmakuEnabled ? 'is-on' : ''}" id="sw-danmaku"></button>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">弹弹play 兼容服务地址</div>
          <div class="row-sub">留空自动使用内置 B 站公开弹幕；如需使用自定义弹幕服务可在此填写</div>
        </div>
        <div class="set-row-ctrl" style="width:360px;">
          <input id="dm-api" class="set-input" style="width:100%;" value="${escapeAttr(state.settings.danmakuApi || '')}" placeholder="留空使用内置 B 站公开弹幕，或粘贴兼容服务地址" />
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">关键词屏蔽</div>
          <div class="row-sub">多个关键词用英文逗号分隔</div>
        </div>
        <div class="set-row-ctrl" style="width:360px;">
          <input id="dm-block" class="set-input" style="width:100%;" value="${escapeAttr(state.settings.danmakuBlockKeywords || '')}" placeholder="剧透,广告" />
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">字号</div></div>
        <div class="set-row-ctrl">
          <div class="seg-control">
            ${[[16, '小 · 16'], [20, '中 · 20'], [24, '大 · 24']].map(([v, l]) =>
              `<button class="seg-btn ${Number(state.settings.danmakuFontSize || 20) === v ? 'is-active' : ''}" data-dm-size="${v}">${l}</button>`
            ).join('')}
          </div>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">密度</div></div>
        <div class="set-row-ctrl">
          <div class="seg-control">
            ${[[3, '稀疏 · 3行'], [6, '适中 · 6行'], [10, '密集 · 10行']].map(([v, l]) =>
              `<button class="seg-btn ${Number(state.settings.danmakuDensity || 6) === v ? 'is-active' : ''}" data-dm-dens="${v}">${l}</button>`
            ).join('')}
          </div>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">显示区域</div></div>
        <div class="set-row-ctrl">
          <div class="seg-control">
            ${[[25, '1/4屏'], [50, '半屏'], [75, '3/4屏'], [100, '全屏']].map(([v, l]) =>
              `<button class="seg-btn ${Number(state.settings.danmakuArea || 50) === v ? 'is-active' : ''}" data-dm-area="${v}">${l}</button>`
            ).join('')}
          </div>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">弹幕透明度：<span id="dm-op-val">${state.settings.danmakuOpacity || 85}%</span></div>
        </div>
        <div class="set-row-ctrl">
          <input id="dm-opacity" type="range" min="20" max="100" value="${state.settings.danmakuOpacity || 85}" style="width:160px;accent-color:var(--accent-primary);" />
          <button class="btn-primary-pill" id="save-dm-btn">保存弹幕配置</button>
        </div>
      </div>
    </div>
  `;
}

function bindPlaybackEvents(root, inner) {
  inner.querySelector('#sw-autonext')?.addEventListener('click', async (e) => {
    const nextVal = !state.settings.autoNext;
    e.currentTarget.classList.toggle('is-on', nextVal);
    await saveSettings({ autoNext: nextVal }, true);
  });
  inner.querySelectorAll('[data-autonext-mode]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.autonextMode;
      inner.querySelectorAll('[data-autonext-mode]').forEach(b => b.classList.toggle('is-active', b === btn));
      await saveSettings({ autoNextMode: mode }, true);
    });
  });
  inner.querySelector('#sw-remprog')?.addEventListener('click', async (e) => {
    const nextVal = !state.settings.rememberProgress;
    e.currentTarget.classList.toggle('is-on', nextVal);
    await saveSettings({ rememberProgress: nextVal }, true);
  });
  inner.querySelector('#save-player-btn')?.addEventListener('click', async () => {
    await saveSettings({
      playerEngine: inner.querySelector('#pl-eng').value,
      aspectMode: inner.querySelector('#pl-aspect').value,
      adFilterScope: inner.querySelector('#pl-adfilter').value,
      skipIntroSec: Number(inner.querySelector('#pl-skip-intro').value || 0),
      skipOutroSec: Number(inner.querySelector('#pl-skip-outro').value || 0),
      downloadConcurrency: Number(inner.querySelector('#dl-conc').value || 4)
    });
    showToast('已保存播放设置');
  });
}

function bindDanmakuEvents(root, inner) {
  inner.querySelector('#sw-danmaku')?.addEventListener('click', async (e) => {
    const nextVal = !state.settings.danmakuEnabled;
    e.currentTarget.classList.toggle('is-on', nextVal);
    await saveSettings({ danmakuEnabled: nextVal }, true);
  });
  inner.querySelectorAll('[data-dm-size]').forEach(b => b.addEventListener('click', async () => {
    inner.querySelectorAll('[data-dm-size]').forEach(x => x.classList.toggle('is-active', x === b));
    await saveSettings({ danmakuFontSize: Number(b.dataset.dmSize) }, true);
  }));
  inner.querySelectorAll('[data-dm-dens]').forEach(b => b.addEventListener('click', async () => {
    inner.querySelectorAll('[data-dm-dens]').forEach(x => x.classList.toggle('is-active', x === b));
    await saveSettings({ danmakuDensity: Number(b.dataset.dmDens) }, true);
  }));
  inner.querySelectorAll('[data-dm-area]').forEach(b => b.addEventListener('click', async () => {
    inner.querySelectorAll('[data-dm-area]').forEach(x => x.classList.toggle('is-active', x === b));
    await saveSettings({ danmakuArea: Number(b.dataset.dmArea) }, true);
  }));
  inner.querySelector('#dm-opacity')?.addEventListener('input', (e) => {
    const valEl = inner.querySelector('#dm-op-val');
    if (valEl) valEl.textContent = `${e.target.value}%`;
  });
  inner.querySelector('#save-dm-btn')?.addEventListener('click', async () => {
    await saveSettings({
      danmakuApi: inner.querySelector('#dm-api').value.trim(),
      danmakuBlockKeywords: inner.querySelector('#dm-block').value.trim(),
      danmakuOpacity: Number(inner.querySelector('#dm-opacity').value)
    });
    showToast('已保存弹幕配置');
  });
}

function bindEnhanceEvents(root, inner) {
  inner.querySelector('#sw-auto-enhance')?.addEventListener('click', async (e) => {
    const nextVal = !state.settings.autoEnhanceByCategory;
    e.currentTarget.classList.toggle('is-on', nextVal);
    await saveSettings({ autoEnhanceByCategory: nextVal }, true);
  });

  const refreshHardwareInfo = async () => {
    try {
      const [gpu, ls] = await Promise.all([
        callHost('mpv.getGpuInfo'),
        callHost('ls.detect', { path: state.settings.lsPath || '' })
      ]);
      if (gpu) {
        state.gpuInfo = gpu;
        const el = inner.querySelector('#gpu-detect-summary');
        if (el) el.textContent = gpu.summary || '通用显卡渲染已就绪';
      }
      if (ls) {
        state.lsStatus = ls;
        const subEl = inner.querySelector('#ls-detect-sub');
        const inpEl = inner.querySelector('#ls-path');
        if (subEl) subEl.textContent = ls.found ? `已就绪：${ls.path}` : '未检测到 LosslessScaling.exe，可手动浏览选择';
        if (inpEl && !inpEl.value && ls.path) inpEl.value = ls.path;
      }
    } catch { }
  };
  if (!state.gpuInfo || !state.lsStatus?.path) refreshHardwareInfo();

  inner.querySelector('#btn-refresh-gpu')?.addEventListener('click', async () => {
    await refreshHardwareInfo();
    showToast('已刷新硬件与小黄鸭状态');
  });
  inner.querySelector('#sw-dgpu')?.addEventListener('click', async (e) => {
    const nextVal = state.settings.preferDedicatedGpu === false;
    e.currentTarget.classList.toggle('is-on', nextVal);
    await saveSettings({ preferDedicatedGpu: nextVal }, true);
  });
  inner.querySelector('#sw-deband')?.addEventListener('click', async (e) => {
    const nextVal = !state.settings.enhanceDeband;
    e.currentTarget.classList.toggle('is-on', nextVal);
    await saveSettings({ enhanceDeband: nextVal }, true);
  });
  inner.querySelector('#sw-interp')?.addEventListener('click', async (e) => {
    const nextVal = !state.settings.enhanceInterpolation;
    e.currentTarget.classList.toggle('is-on', nextVal);
    await saveSettings({ enhanceInterpolation: nextVal }, true);
  });
  inner.querySelector('#sw-rtxhdr')?.addEventListener('click', async (e) => {
    const nextVal = !state.settings.enhanceRtxHdr;
    e.currentTarget.classList.toggle('is-on', nextVal);
    await saveSettings({ enhanceRtxHdr: nextVal }, true);
  });
  inner.querySelector('#btn-ls-detect')?.addEventListener('click', async () => {
    const ls = await callHost('ls.detect', { path: inner.querySelector('#ls-path')?.value?.trim() || '' });
    if (ls?.found) {
      state.lsStatus = ls;
      const inp = inner.querySelector('#ls-path');
      if (inp) inp.value = ls.path;
      await saveSettings({ lsPath: ls.path });
      showToast('已自动识别 Lossless Scaling');
      renderActivePane(root);
    } else {
      showToast('未自动找到 LosslessScaling.exe，请手动选择');
    }
  });
  inner.querySelector('#btn-ls-pick')?.addEventListener('click', async () => {
    const picked = await callHost('ls.pickPath');
    if (picked) {
      const inp = inner.querySelector('#ls-path');
      if (inp) inp.value = picked;
      state.lsStatus = { found: true, path: picked, active: false };
      await saveSettings({ lsPath: picked });
      showToast('已关联 Lossless Scaling');
      renderActivePane(root);
    }
  });
  inner.querySelector('#save-enhance-btn')?.addEventListener('click', async () => {
    await saveSettings({
      enhancePreset: inner.querySelector('#en-preset')?.value || 'raw',
      mpvVoMode: inner.querySelector('#en-vo')?.value || 'auto',
      lsPath: inner.querySelector('#ls-path')?.value?.trim() || '',
      lsHotkey: inner.querySelector('#ls-hotkey')?.value?.trim() || 'Ctrl+Alt+S'
    });
    showToast('已保存画质与小黄鸭配置');
  });
}

// =========================================================
// Section 3: 内容源与导入
// =========================================================
function renderSourcesHtml() {
  const jsCount = (state.sources.js || []).filter(s => s.category !== 'live').length;
  const vodCount = (state.sources.vod || []).length;
  const liveCount = (state.sources.live || []).length + (state.sources.js || []).filter(s => s.category === 'live').length;
  const webCount = (state.sources.web || []).length;
  const allCount = jsCount + vodCount + liveCount + webCount;

  const tabs = [
    { id: 'import', label: '快捷导入' },
    { id: 'all', label: `全部源 (${allCount})` },
    { id: 'js', label: `JS 源 (${jsCount})` },
    { id: 'vod', label: `VOD 源 (${vodCount})` },
    { id: 'web', label: `网页源 (${webCount})` },
    { id: 'live', label: `直播源 (${liveCount})` },
    { id: 'builtin', label: '内置内容' }
  ];

  let body = '';
  if (activeSourceTab === 'import') {
    body = `
      <div class="set-card">
        <div class="set-card-head">自动识别导入 · JS / 加密脚本 / VOD / M3U / TXT / Xtream</div>
        <div class="set-row">
          <div class="set-row-info"><div class="row-title">自定义名称</div><div class="row-sub">可选，留空自动从脚本或文件名识别</div></div>
          <div class="set-row-ctrl" style="width:380px;">
            <input id="imp-name" class="set-input" style="width:100%;" placeholder="名称（可选）" />
          </div>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="row-title">订阅 / 脚本链接</div><div class="row-sub">支持单源链接、来源合集 JSON 与 Xtream 链接</div></div>
          <div class="set-row-ctrl" style="width:380px;">
            <input id="imp-url" class="set-input" style="width:100%;" placeholder="https://..." />
          </div>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="row-title">开始导入</div></div>
          <div class="set-row-ctrl">
            <button class="btn-primary-pill" id="imp-url-btn">连接并导入</button>
            <button class="btn-tonal-pill" id="imp-file-btn">从电脑导入文件...</button>
          </div>
        </div>
      </div>
      ${lastImportLogs.length > 0 ? (() => {
        const okCount = lastImportLogs.filter(x => x.ok).length;
        const failCount = lastImportLogs.length - okCount;
        const shown = importOnlyFail ? lastImportLogs.filter(x => !x.ok) : lastImportLogs;
        return `
          <div class="set-card">
            <div class="set-card-head" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span>最近导入日志（成功 ${okCount} · 失败 ${failCount}）</span>
              <div style="display:flex;gap:6px;align-items:center;">
                <button class="sort-pill-btn ${importOnlyFail ? 'is-active' : ''}" id="imp-log-fail-toggle">仅看失败</button>
                <button class="sort-pill-btn" id="imp-log-goto-diag">诊断中心</button>
                <button class="sort-pill-btn" id="imp-log-clear">收起</button>
              </div>
            </div>
            <div class="inline-log-box">
              ${shown.length === 0 ? '<div style="font-size:12px;color:var(--text-muted);padding:4px 0;">全部导入成功，无失败记录</div>' : shown.map(l => `
                <div class="inline-log-row ${l.ok ? '' : 'is-fail'}">
                  <div style="display:flex;align-items:baseline;gap:8px;min-width:0;flex:1;">
                    <span class="inline-log-badge ${l.ok ? 'is-ok' : 'is-fail'}">${l.ok ? '成功' : '失败'}</span>
                    <span style="font-weight:600;color:var(--text-primary);white-space:nowrap;">${escapeHtml(l.name)}</span>
                    <span style="color:var(--text-secondary);word-break:break-all;">${escapeHtml(l.detail)}</span>
                  </div>
                  <span style="font-size:11px;color:var(--text-muted);flex:0 0 auto;">${escapeHtml(l.ts)}</span>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      })() : ''}
    `;
  } else if (activeSourceTab === 'builtin') {
    const tmdbOn = state.sources.builtinEnabled?.tmdb !== false;
    const zxOn = state.sources.builtinEnabled?.zhuixin !== false;
    const podOn = state.sources.builtinEnabled?.podcasts !== false;
    const radOn = state.sources.builtinEnabled?.radio !== false;
    body = `
      <div class="set-card">
        <div class="set-card-head">内置内容模块</div>
        <div class="set-row">
          <div class="set-row-info"><div class="row-title">TMDB 影视资料库</div><div class="row-sub">全球热门电影、剧集、演员与片单海报库</div></div>
          <div class="set-row-ctrl">
            <button class="btn-tonal-pill" id="btn-cfg-tmdb" style="height:32px;padding:0 12px;">配置</button>
            <button class="m3-switch ${tmdbOn ? 'is-on' : ''}" id="sw-tmdb"></button>
          </div>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="row-title">追新日历</div><div class="row-sub">发现页显示影视与新番追新日历</div></div>
          <button class="m3-switch ${zxOn ? 'is-on' : ''}" id="sw-zx"></button>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="row-title">播客</div><div class="row-sub">开启后在发现页浏览并收听播客</div></div>
          <div class="set-row-ctrl">
            <button class="btn-tonal-pill" data-cfg-src="builtin_podcasts" style="height:32px;padding:0 12px;">配置</button>
            <button class="m3-switch ${podOn ? 'is-on' : ''}" id="sw-pod"></button>
          </div>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="row-title">电台</div><div class="row-sub">开启后在发现页浏览并收听全球电台</div></div>
          <div class="set-row-ctrl">
            <button class="btn-tonal-pill" data-cfg-src="builtin_radio" style="height:32px;padding:0 12px;">配置</button>
            <button class="m3-switch ${radOn ? 'is-on' : ''}" id="sw-rad"></button>
          </div>
        </div>
      </div>
    `;
  } else {
    const rawEntries = activeSourceTab === 'all'
      ? [
          ...(state.sources.js || []).filter(s => s.category !== 'live').map(s => ({ bucket: 'js', src: s })),
          ...(state.sources.vod || []).map(s => ({ bucket: 'vod', src: s })),
          ...(state.sources.web || []).map(s => ({ bucket: 'web', src: s })),
          ...(state.sources.js || []).filter(s => s.category === 'live').map(s => ({ bucket: 'js', src: s })),
          ...(state.sources.live || []).map(s => ({ bucket: 'live', src: s }))
        ]
      : activeSourceTab === 'js'
        ? (state.sources.js || []).filter(s => s.category !== 'live').map(s => ({ bucket: 'js', src: s }))
        : activeSourceTab === 'vod'
          ? (state.sources.vod || []).map(s => ({ bucket: 'vod', src: s }))
          : activeSourceTab === 'web'
            ? (state.sources.web || []).map(s => ({ bucket: 'web', src: s }))
            : [
                ...(state.sources.js || []).filter(s => s.category === 'live').map(s => ({ bucket: 'js', src: s })),
                ...(state.sources.live || []).map(s => ({ bucket: 'live', src: s }))
              ];
    const srcSortKey = `src:${activeSourceTab}`;
    const srcSortPref = getSourceSortPref(srcSortKey);
    const manualOrder = Array.isArray(srcSortPref.order)
      ? srcSortPref.order
      : (activeSourceTab === 'all' ? state.settings.allSourceOrder : []);
    const entries = sortSourcesList(
      rawEntries.map(e => ({ ...e, id: e.src.id, name: e.src.customName || e.src.name, data: e.src })),
      srcSortKey,
      manualOrder
    );
    const targetLabel = state.space === 'primary' ? '移至第二空间' : '移至第一空间';
    body = `
      ${entries.length > 0 ? `
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;">
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${(activeSourceTab === 'js' || activeSourceTab === 'all') ? `<button class="btn-tonal-pill" id="src-normalize-all">整理去重</button>` : ''}
            ${activeSourceTab !== 'live' ? `<button class="btn-tonal-pill" id="src-health-all">源健康体检</button>` : ''}
            <button class="btn-tonal-pill" id="src-update-all">一键更新远程源</button>
            ${activeSourceTab !== 'live' ? `<button class="btn-tonal-pill" id="src-disable-bad">一键停用异常源</button>` : ''}
            <button class="btn-tonal-pill" id="src-enable-all">一键开启全部</button>
            <button class="btn-tonal-pill" id="src-disable-all">一键关闭全部</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:2px 2px;">
          <div class="sort-toolbar-mini">
            <span style="font-size:12px;color:var(--text-muted);margin-right:2px;">排序：</span>
            ${[['latency', '按延迟'], ['name', '按名称'], ['imported', '按导入时间']].map(([m, l]) =>
              `<button class="sort-pill-btn ${srcSortPref.mode === m ? 'is-active' : ''}" data-set-sort="${m}">${l}</button>`
            ).join('')}
            <button class="sort-pill-btn ${srcSortPref.abnormalBottom ? 'is-active' : ''}" id="set-abnormal-bottom">异常源置底</button>
          </div>
          <span style="font-size:11.5px;color:var(--text-muted);">按住左侧 ⋮⋮ 可随时拖动排序</span>
        </div>
      ` : ''}
      ${lastHealthLogs.length > 0 && activeSourceTab !== 'live' ? (() => {
        const okCount = lastHealthLogs.filter(x => x.ok).length;
        const failCount = lastHealthLogs.length - okCount;
        const shown = healthOnlyFail ? lastHealthLogs.filter(x => !x.ok) : lastHealthLogs;
        return `
          <div class="set-card">
            <div class="set-card-head" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span>最近体检日志（可用 ${okCount} · 异常 ${failCount}）</span>
              <div style="display:flex;gap:6px;align-items:center;">
                <button class="sort-pill-btn ${healthOnlyFail ? 'is-active' : ''}" id="hlth-log-fail-toggle">仅看异常</button>
                <button class="sort-pill-btn" id="hlth-log-goto-diag">诊断中心</button>
                <button class="sort-pill-btn" id="hlth-log-clear">收起</button>
              </div>
            </div>
            <div class="inline-log-box">
              ${shown.length === 0 ? '<div style="font-size:12px;color:var(--text-muted);padding:4px 0;">全部检测通过，无异常源</div>' : shown.map(l => `
                <div class="inline-log-row ${l.ok ? '' : 'is-fail'}">
                  <div style="display:flex;align-items:baseline;gap:8px;min-width:0;flex:1;">
                    <span class="inline-log-badge ${l.ok ? 'is-ok' : 'is-fail'}">${l.ok ? '可用' : '异常'}</span>
                    <span style="font-weight:600;color:var(--text-primary);white-space:nowrap;">${escapeHtml(l.name)}</span>
                    <span style="color:var(--text-secondary);word-break:break-all;">${escapeHtml(l.ok ? `${l.ms}ms` : l.reason)}</span>
                  </div>
                  <span style="font-size:11px;color:var(--text-muted);flex:0 0 auto;">${escapeHtml(l.ts)}</span>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      })() : ''}
      ${entries.length > 0 ? `
        <div class="set-card" id="set-src-list" data-sort-key="${escapeAttr(srcSortKey)}">
          ${entries.map(({ bucket, src: s }) => {
            const on = s.enabled !== false;
            const pinned = isSourcePinned(s.id);
            const abnormal = isSourceAbnormal({ data: s });
            const isBlurred = Array.isArray(state.settings.blurSourceIds) && state.settings.blurSourceIds.includes(s.id);
            const hasLogin = bucket === 'web' || !!(bucket === 'js' && s.code && /\blogin\s*\(/i.test(s.code));
            const checkInfo = s.lastCheck ? (s.lastCheck.ok ? ` · 可用 ${s.lastCheck.ms}ms` : ` · 异常`) : '';
            const typeTag = activeSourceTab === 'all' ? (s.category === 'live' || bucket === 'live' ? '直播 · ' : `${bucket.toUpperCase()} · `) : '';
            const iconHtml = renderSourceIconHtml({ id: s.id, icon: s.customIcon || s.icon || '' }, 32);
            return `
              <div class="set-src-row" data-set-src-drag="${escapeAttr(s.id)}" draggable="true" style="${abnormal ? 'opacity:0.65;' : ''}">
                <span class="folder-drag-handle" title="按住拖动排序">⋮⋮</span>
                ${iconHtml}
                <div class="set-row-info">
                  <div class="row-title" style="display:flex;align-items:center;gap:6px;">
                    ${pinned ? `<span style="font-size:11px;color:var(--accent-primary);" title="固定置顶">📌</span>` : ''}
                    <span>${escapeHtml(s.customName || s.name)}</span>
                    ${abnormal ? `<span class="inline-log-badge is-fail">异常</span>` : (s.lastCheck?.ok ? `<span class="inline-log-badge is-ok">${s.lastCheck.ms}ms</span>` : '')}
                  </div>
                  <div class="row-sub" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(typeTag + (s.url || (bucket === 'js' && s.category === 'live' ? '直播脚本' : '本地导入')) + checkInfo)}</div>
                </div>
                <div class="set-src-actions">
                  <button class="btn-tonal-pill" data-set-src-pin="${escapeAttr(s.id)}" style="height:28px;padding:0 10px;font-size:11.5px;${pinned ? 'background:var(--accent-tint);color:var(--accent-primary);' : ''}">${pinned ? '已置顶' : '置顶'}</button>
                  ${hasLogin ? `<button class="btn-tonal-pill" data-login-src="${escapeAttr(s.id)}" data-login-bucket="${bucket}" style="height:28px;padding:0 10px;font-size:11.5px;">登录</button>` : ''}
                  ${bucket === 'js' ? `<button class="btn-tonal-pill" data-cfg-src="${escapeAttr(s.id)}" style="height:28px;padding:0 10px;font-size:11.5px;">配置</button>` : ''}
                  <button class="btn-tonal-pill ${isBlurred ? 'is-active' : ''}" data-blur-src="${escapeAttr(s.id)}" style="height:28px;padding:0 10px;font-size:11.5px;${isBlurred ? 'background:var(--accent-tint);color:var(--accent-primary);' : ''}">${isBlurred ? '已模糊' : '模糊'}</button>
                  ${bucket === 'js' ? `<button class="btn-tonal-pill" data-clrcache-src="${escapeAttr(s.id)}" style="height:28px;padding:0 10px;font-size:11.5px;">清数据</button>` : ''}
                  ${s.url ? `<button class="btn-tonal-pill" data-upd-bucket="${bucket}" data-upd-id="${escapeAttr(s.id)}" style="height:28px;padding:0 10px;font-size:11.5px;">更新</button>` : ''}
                  <button class="btn-tonal-pill" data-ren-bucket="${bucket}" data-ren-id="${escapeAttr(s.id)}" style="height:28px;padding:0 10px;font-size:11.5px;">改名</button>
                  <button class="btn-tonal-pill" data-move-bucket="${bucket}" data-move-id="${escapeAttr(s.id)}" style="height:28px;padding:0 10px;font-size:11.5px;">${targetLabel}</button>
                  <button class="m3-switch ${on ? 'is-on' : ''}" data-tog-bucket="${bucket}" data-tog-id="${escapeAttr(s.id)}" style="transform:scale(0.8);"></button>
                  <button class="btn-tonal-pill" data-del-bucket="${bucket}" data-del-id="${escapeAttr(s.id)}" style="height:28px;padding:0 10px;font-size:11.5px;color:var(--accent-danger);">删除</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      ` : `<div class="empty-state"><div class="empty-title">暂无此类内容源</div><div class="empty-sub">可在「快捷导入」中添加链接或本地文件</div></div>`}
    `;
  }

  return `
    <div class="set-pane-head">
      <h1 class="set-pane-title">内容源与导入</h1>
      <button class="btn-tonal-pill" id="src-open-folder-mgr" style="height:32px;font-size:12px;">管理分类收纳</button>
    </div>
    <div class="set-subtabs">
      ${tabs.map(t => `<button class="set-subtab ${activeSourceTab === t.id ? 'is-active' : ''}" data-src-tab="${t.id}">${t.label}</button>`).join('')}
    </div>
    ${body}
  `;
}

function bindSourcesEvents(root, inner) {
  inner.querySelector('#src-open-folder-mgr')?.addEventListener('click', () => openFolderManagerModal());
  inner.querySelectorAll('[data-src-tab]').forEach(btn => btn.addEventListener('click', () => {
    activeSourceTab = btn.dataset.srcTab;
    renderActivePane(root, false);
  }));

  inner.querySelector('#btn-cfg-tmdb')?.addEventListener('click', () => {
    activeSection = 'data';
    root.querySelectorAll('[data-set-nav]').forEach(x => x.classList.toggle('is-active', x.dataset.setNav === 'data'));
    renderActivePane(root, false);
  });
  inner.querySelector('#sw-tmdb')?.addEventListener('click', async () => {
    state.sources.builtinEnabled = state.sources.builtinEnabled || {};
    const nextOn = state.sources.builtinEnabled.tmdb === false;
    state.sources.builtinEnabled.tmdb = nextOn;
    if (!nextOn && state.settings.homeSourceId === 'tmdb') {
      const firstNext = getAllHomeSources()[0]?.id || 'zhuixin';
      await saveSettings({ homeSourceId: firstNext });
    }
    invalidateDiscoverCache();
    await saveSources();
    renderActivePane(root);
  });
  inner.querySelector('#sw-zx')?.addEventListener('click', async () => {
    state.sources.builtinEnabled = state.sources.builtinEnabled || {};
    state.sources.builtinEnabled.zhuixin = state.sources.builtinEnabled.zhuixin === false;
    await saveSources();
    renderActivePane(root);
  });
  inner.querySelector('#sw-pod')?.addEventListener('click', async () => {
    state.sources.builtinEnabled = state.sources.builtinEnabled || {};
    state.sources.builtinEnabled.podcasts = state.sources.builtinEnabled.podcasts === false;
    await saveSources();
    renderActivePane(root);
  });
  inner.querySelector('#sw-rad')?.addEventListener('click', async () => {
    state.sources.builtinEnabled = state.sources.builtinEnabled || {};
    state.sources.builtinEnabled.radio = state.sources.builtinEnabled.radio === false;
    await saveSources();
    renderActivePane(root);
  });

  const pushImportLog = (ok, name, detail) => {
    const ts = new Date().toTimeString().slice(0, 8);
    lastImportLogs.unshift({ ts, ok, name, detail });
    logDiag(ok ? 'info' : 'error', 'import', `${name} · ${ok ? '成功' : '失败'}：${detail}`);
  };

  inner.querySelector('#imp-log-fail-toggle')?.addEventListener('click', () => { importOnlyFail = !importOnlyFail; renderActivePane(root); });
  inner.querySelector('#imp-log-clear')?.addEventListener('click', () => { lastImportLogs = []; renderActivePane(root); });
  inner.querySelector('#imp-log-goto-diag')?.addEventListener('click', () => {
    diagFilter = 'import';
    activeSection = 'data';
    pendingScrollTargetId = 'diag-log-card';
    root.querySelectorAll('[data-set-nav]').forEach(x => x.classList.toggle('is-active', x.dataset.setNav === 'data'));
    renderActivePane(root, false);
  });
  inner.querySelector('#hlth-log-fail-toggle')?.addEventListener('click', () => { healthOnlyFail = !healthOnlyFail; renderActivePane(root); });
  inner.querySelector('#hlth-log-clear')?.addEventListener('click', () => { lastHealthLogs = []; renderActivePane(root); });
  inner.querySelector('#hlth-log-goto-diag')?.addEventListener('click', () => {
    diagFilter = 'health';
    activeSection = 'data';
    pendingScrollTargetId = 'diag-log-card';
    root.querySelectorAll('[data-set-nav]').forEach(x => x.classList.toggle('is-active', x.dataset.setNav === 'data'));
    renderActivePane(root, false);
  });

  inner.querySelector('#imp-url-btn')?.addEventListener('click', async () => {
    const url = inner.querySelector('#imp-url').value.trim();
    const customName = inner.querySelector('#imp-name').value.trim();
    if (!url) return showToast('请输入链接');
    const report = { added: [], updated: [], failed: [] };
    showImportProgressModal(1, 1, url);
    try {
      const detected = detectImportType('', url);
      if (detected === 'xtream') {
        const xtream = parseXtreamUrl(url);
        const name = customName || new URL(url).host;
        state.sources.live.push({ id: `live_${Date.now()}`, name, url, xtream, enabled: true, importedAt: Date.now() });
        report.added.push(`${name} (Xtream)`);
        pushImportLog(true, name, '新增 Xtream 直播源');
      } else {
        const res = await callHost('http.request', { url, method: 'GET', proxyUrl: state.settings.httpProxy || undefined });
        if (!res?.ok) throw new Error(`HTTP ${res?.status || 0}`);
        const collectionItems = tryParseCollection(res.body);
        if (collectionItems) {
          pushImportLog(true, customName || '订阅合集', `识别到 ${collectionItems.length} 个源，等待确认导入`);
          document.getElementById('modal-root').innerHTML = '';
          openCollectionImportModal(collectionItems, () => renderActivePane(root));
          return;
        }
        const type = detectImportType(res.body, url);
        const extRe = new RegExp('\\.(?:' + ['we', 'box'].join('') + '\\.)?(?:enc|js|m3u8?|txt)$', 'i');
        const fallbackName = customName || url.split('/').pop()?.split('?')[0]?.replace(extRe, '') || '未命名源';
        if (type === 'js') {
          const info = await inspectAndNormalizeJsSource(res.body, fallbackName, url);
          const r = upsertJsSource({ ...info, name: customName || info.name, importedAt: Date.now() });
          if (r.action === 'updated') {
            report.updated.push(`${r.name}（覆盖旧源：${r.replacedName}）`);
            pushImportLog(true, r.name, `更新覆盖旧源（${r.replacedName}）`);
          } else {
            report.added.push(`${r.name} (${info.category === 'live' ? '直播脚本' : 'JS'})`);
            pushImportLog(true, r.name, `新增 ${info.category === 'live' ? '直播脚本' : 'JS 源'}`);
          }
        } else {
          const existing = state.sources[type].find(s => s.url === url || s.name === fallbackName);
          if (existing) {
            existing.content = type === 'live' ? res.body : existing.content;
            existing.enabled = true;
            existing.importedAt = Date.now();
            report.updated.push(`${fallbackName} (${type.toUpperCase()})`);
            pushImportLog(true, fallbackName, `更新 ${type.toUpperCase()} 源`);
          } else {
            state.sources[type].push({ id: `${type}_${Date.now()}`, name: fallbackName, url, content: type === 'live' ? res.body : undefined, enabled: true, importedAt: Date.now() });
            report.added.push(`${fallbackName} (${type.toUpperCase()})`);
            pushImportLog(true, fallbackName, `新增 ${type.toUpperCase()} 源`);
          }
        }
      }
      invalidateDiscoverCache();
      await saveSources();
    } catch (e) {
      const reason = e.message || '请求或解析失败';
      report.failed.push({ file: url, reason });
      pushImportLog(false, customName || url, reason);
    }
    showImportReportModal(report, () => renderActivePane(root));
  });

  inner.querySelector('#imp-file-btn')?.addEventListener('click', async () => {
    const files = await callHost('dialog.openFile', { filter: '莓好源 / 脚本 / 直播|*.mht;*.js;*.m3u;*.m3u8;*.txt|All Files|*.*', multi: true });
    if (!files || files.length === 0) return;
    const report = { added: [], updated: [], failed: [] };
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      showImportProgressModal(i + 1, files.length, f.name);
      try {
        const type = detectImportType(f.content, f.name);
        const cleanName = f.name.replace(/\.(?:mht|js|m3u8?|txt)$/i, '');
        if (type === 'js') {
          const info = await inspectAndNormalizeJsSource(f.content, cleanName);
          const r = upsertJsSource({ ...info, importedAt: Date.now() });
          if (r.action === 'updated') {
            report.updated.push(`${r.name}（${f.name} 覆盖同 ID 源：${r.replacedName}）`);
            pushImportLog(true, r.name, `${f.name} 覆盖更新（原：${r.replacedName}）`);
          } else {
            report.added.push(`${r.name} (${info.category === 'live' ? '直播脚本' : 'JS'})`);
            pushImportLog(true, r.name, `从 ${f.name} 导入成功`);
          }
        } else {
          const existing = state.sources[type].find(s => s.name === cleanName);
          if (existing) {
            existing.content = f.content;
            existing.enabled = true;
            existing.importedAt = Date.now();
            report.updated.push(`${cleanName} (${f.name})`);
            pushImportLog(true, cleanName, `${f.name} 覆盖更新`);
          } else {
            state.sources[type].push({
              id: `${type}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              name: cleanName,
              content: f.content,
              enabled: true,
              importedAt: Date.now()
            });
            report.added.push(`${cleanName} (${type.toUpperCase()})`);
            pushImportLog(true, cleanName, `从 ${f.name} 导入 ${type.toUpperCase()} 成功`);
          }
        }
      } catch (e) {
        const reason = e.message || '格式错误或解密失败';
        report.failed.push({ file: f.name, reason });
        pushImportLog(false, f.name, reason);
      }
    }
    invalidateDiscoverCache();
    await saveSources();
    showImportReportModal(report, () => renderActivePane(root));
  });

  inner.querySelector('#src-normalize-all')?.addEventListener('click', async () => {
    showToast('正在整理加密源并去重...');
    const deduped = [];
    const seen = new Set();
    for (const s of state.sources.js) {
      let item = { ...s };
      if (item.code && (!item.scriptId || item.name.endsWith('.mht') || !item.icon)) {
        try {
          const info = await inspectAndNormalizeJsSource(item.code, item.name.replace(/\.(?:mht|js)$/i, ''), item.url);
          item = { ...item, ...info, customName: item.customName || info.name };
        } catch { }
      }
      const key = item.scriptId || item.name;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
    }
    state.sources.js = deduped;
    invalidateDiscoverCache();
    await saveSources();
    showToast(`整理完成，共 ${deduped.length} 个独立源`);
    renderActivePane(root);
  });

  const srcSortKey = `src:${activeSourceTab}`;
  const curSrcPref = getSourceSortPref(srcSortKey);
  inner.querySelectorAll('[data-set-sort]').forEach(btn => btn.addEventListener('click', async () => {
    const mode = btn.dataset.setSort;
    const nextMode = curSrcPref.mode === mode ? 'manual' : mode;
    await setSourceSortPref(srcSortKey, { mode: nextMode });
    renderActivePane(root);
  }));
  inner.querySelector('#set-abnormal-bottom')?.addEventListener('click', async () => {
    await setSourceSortPref(srcSortKey, { abnormalBottom: !curSrcPref.abnormalBottom });
    renderActivePane(root);
  });
  inner.querySelectorAll('[data-set-src-pin]').forEach(btn => btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const nowPinned = await togglePinSource(btn.dataset.setSrcPin);
    showToast(nowPinned ? '已固定置顶' : '已取消置顶');
    renderActivePane(root);
  }));

  let dragSetSrcId = null;
  inner.querySelectorAll('[data-set-src-drag]').forEach(row => {
    const sid = row.dataset.setSrcDrag;
    row.addEventListener('dragstart', () => { dragSetSrcId = sid; row.style.opacity = '0.45'; });
    row.addEventListener('dragend', () => { dragSetSrcId = null; row.style.opacity = ''; });
    row.addEventListener('dragover', (e) => { e.preventDefault(); });
    row.addEventListener('drop', async (e) => {
      e.preventDefault();
      if (!dragSetSrcId || dragSetSrcId === sid) return;
      const orderedIds = [...inner.querySelectorAll('[data-set-src-drag]')].map(el => el.dataset.setSrcDrag);
      const from = orderedIds.indexOf(dragSetSrcId);
      const to = orderedIds.indexOf(sid);
      if (from >= 0 && to >= 0) {
        orderedIds.splice(from, 1);
        orderedIds.splice(to, 0, dragSetSrcId);
        await setSourceSortPref(srcSortKey, { mode: 'manual', order: orderedIds });
        if (activeSourceTab === 'all') await saveSettings({ allSourceOrder: orderedIds });
        renderActivePane(root);
      }
    });
  });

  const getHealthCandidates = () => {
    if (activeSourceTab === 'all') {
      return [
        ...(state.sources.js || []).filter(s => s.category !== 'live').map(s => ({ bucket: 'js', src: s })),
        ...(state.sources.vod || []).map(s => ({ bucket: 'vod', src: s }))
      ];
    }
    const b = activeSourceTab === 'live' ? 'live' : activeSourceTab;
    return (state.sources[b] || []).map(s => ({ bucket: b, src: s }));
  };
  const getActionCandidates = () => {
    if (activeSourceTab === 'all') {
      return [
        ...(state.sources.js || []).map(s => ({ bucket: 'js', src: s })),
        ...(state.sources.vod || []).map(s => ({ bucket: 'vod', src: s })),
        ...(state.sources.web || []).map(s => ({ bucket: 'web', src: s })),
        ...(state.sources.live || []).map(s => ({ bucket: 'live', src: s }))
      ];
    }
    if (activeSourceTab === 'js') {
      return (state.sources.js || []).filter(s => s.category !== 'live').map(s => ({ bucket: 'js', src: s }));
    }
    if (activeSourceTab === 'vod') {
      return (state.sources.vod || []).map(s => ({ bucket: 'vod', src: s }));
    }
    if (activeSourceTab === 'web') {
      return (state.sources.web || []).map(s => ({ bucket: 'web', src: s }));
    }
    return [
      ...(state.sources.js || []).filter(s => s.category === 'live').map(s => ({ bucket: 'js', src: s })),
      ...(state.sources.live || []).map(s => ({ bucket: 'live', src: s }))
    ];
  };

  inner.querySelector('#src-health-all')?.addEventListener('click', async () => {
    const list = getHealthCandidates();
    showToast(`正在并发体检 ${list.length} 个源...`);
    lastHealthLogs = [];
    await Promise.all(list.map(async ({ bucket, src: s }) => {
      const res = await checkSourceHealth(bucket, s);
      const sName = s.customName || s.name || s.id;
      const ts = new Date().toTimeString().slice(0, 8);
      if (res?.ok) {
        lastHealthLogs.push({ ts, ok: true, name: sName, ms: res.ms || 0, reason: '' });
        logDiag('info', 'health', `${sName} · 可用 (${res.ms || 0}ms)`);
      } else {
        const reason = res?.error || s.lastCheck?.error || '连接或解析失败';
        lastHealthLogs.push({ ts, ok: false, name: sName, ms: 0, reason });
        logDiag('error', 'health', `${sName} · 异常：${reason}`);
      }
    }));
    lastHealthLogs.sort((a, b) => Number(a.ok) - Number(b.ok));
    await saveSources();
    const okN = lastHealthLogs.filter(x => x.ok).length;
    showToast(`体检完成：可用 ${okN}/${lastHealthLogs.length}`);
    renderActivePane(root);
  });
  inner.querySelector('#src-update-all')?.addEventListener('click', async () => {
    const remotes = getActionCandidates().filter(x => x.src.url);
    if (remotes.length === 0) return showToast('没有可更新的远程源');
    let ok = 0;
    for (const { bucket, src: s } of remotes) {
      try { await updateRemoteSource(bucket, s); ok++; } catch { }
    }
    await saveSources();
    showToast(`已更新 ${ok}/${remotes.length} 个源`);
    renderActivePane(root);
  });
  inner.querySelector('#src-disable-bad')?.addEventListener('click', async () => {
    let n = 0;
    for (const { src: s } of getHealthCandidates()) {
      if (s.lastCheck && !s.lastCheck.ok && s.enabled !== false) { s.enabled = false; n++; }
    }
    invalidateDiscoverCache();
    await saveSources();
    showToast(`已停用 ${n} 个异常源`);
    renderActivePane(root);
  });
  inner.querySelector('#src-enable-all')?.addEventListener('click', async () => {
    let n = 0;
    for (const { src: s } of getActionCandidates()) {
      if (s.enabled === false) { s.enabled = true; n++; }
    }
    if (n === 0) return showToast('当前列表所有源均已开启');
    invalidateDiscoverCache();
    await saveSources();
    showToast(`已开启 ${n} 个内容源`);
  });
  inner.querySelector('#src-disable-all')?.addEventListener('click', async () => {
    let n = 0;
    for (const { src: s } of getActionCandidates()) {
      if (s.enabled !== false) { s.enabled = false; n++; }
    }
    if (n === 0) return showToast('当前列表所有源均已关闭');
    invalidateDiscoverCache();
    await saveSources();
    showToast(`已关闭 ${n} 个内容源`);
  });

  const findSrc = (bucket, id) => (state.sources[bucket] || []).find(x => x.id === id);
  inner.querySelectorAll('[data-cfg-src]').forEach(b => b.addEventListener('click', () => openSourceConfigModal(b.dataset.cfgSrc)));
  inner.querySelectorAll('[data-login-src]').forEach(b => b.addEventListener('click', async () => {
    const bucket = b.dataset.loginBucket || 'js';
    const s = findSrc(bucket, b.dataset.loginSrc);
    if (!s) return;
    try {
      if (bucket === 'web') {
        const res = await callHost('browser.loginWeb', {
          url: s.url,
          title: `${s.customName || s.name || '网页源'} · 登录同步`,
          proxyUrl: state.settings.httpProxy || undefined
        });
        if (res?.ok) {
          invalidateDiscoverCache(s.id);
          showToast(`已完成登录并同步 ${res.cookieCount || 0} 条 Cookie`);
        }
        return;
      }
      showToast('正在打开登录...');
      const r = await invokeJsLogin(s);
      showToast(r?.account ? `已登录：${r.account}` : '登录完成');
    } catch (e) { showToast(`登录失败：${e.message}`); }
  }));
  inner.querySelectorAll('[data-blur-src]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.blurSrc;
    const cur = new Set(state.settings.blurSourceIds || []);
    if (cur.has(id)) cur.delete(id); else cur.add(id);
    await saveSettings({ blurSourceIds: [...cur] });
    renderActivePane(root);
  }));
  inner.querySelectorAll('[data-clrcache-src]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.clrcacheSrc;
    const prefix = `mht_ss_${id}_`;
    let n = 0;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) { localStorage.removeItem(k); n++; }
    }
    showToast(`已清理该源 ${n} 项本地会话/缓存数据`);
  }));
  inner.querySelectorAll('[data-tog-id]').forEach(b => b.addEventListener('click', async () => {
    const s = findSrc(b.dataset.togBucket, b.dataset.togId);
    if (s) { s.enabled = s.enabled === false; invalidateDiscoverCache(); await saveSources(); renderActivePane(root); }
  }));
  inner.querySelectorAll('[data-ren-id]').forEach(b => b.addEventListener('click', async () => {
    const s = findSrc(b.dataset.renBucket, b.dataset.renId);
    if (!s) return;
    const next = await showPromptDialog({ title: '修改内容源名称', defaultValue: s.customName || s.name, placeholder: '输入新名称' });
    if (next !== null && next.trim()) { s.customName = next.trim(); await saveSources(); renderActivePane(root); }
  }));
  inner.querySelectorAll('[data-upd-id]').forEach(b => b.addEventListener('click', async () => {
    const bucket = b.dataset.updBucket;
    const s = findSrc(bucket, b.dataset.updId);
    if (!s) return;
    try { await updateRemoteSource(bucket, s); await saveSources(); showToast('更新成功'); renderActivePane(root); }
    catch (e) { showToast(e.message); }
  }));
  inner.querySelectorAll('[data-move-id]').forEach(btn => btn.addEventListener('click', async () => {
    const bucket = btn.dataset.moveBucket;
    const list = state.sources[bucket] || [];
    const idx = list.findIndex(x => x.id === btn.dataset.moveId);
    if (idx < 0) return;
    const moved = list.splice(idx, 1)[0];
    await saveSources();
    const targetSpace = state.space === 'primary' ? 'second' : 'primary';
    const raw = await callHost('storage.get', { key: 'sources', space: targetSpace });
    const targetSources = raw ? JSON.parse(raw) : { js: [], vod: [], live: [] };
    targetSources[bucket] = targetSources[bucket] || [];
    targetSources[bucket].push(moved);
    await callHost('storage.set', { key: 'sources', value: JSON.stringify(targetSources), space: targetSpace });
    showToast(`已将「${moved.customName || moved.name}」移至${targetSpace === 'second' ? '第二空间' : '第一空间'}`);
    renderActivePane(root);
  }));
  inner.querySelectorAll('[data-del-id]').forEach(btn => btn.addEventListener('click', async () => {
    const bucket = btn.dataset.delBucket;
    const list = state.sources[bucket] || [];
    const idx = list.findIndex(x => x.id === btn.dataset.delId);
    if (idx < 0) return;
    list.splice(idx, 1);
    invalidateDiscoverCache();
    await saveSources();
    renderActivePane(root);
  }));
}

// =========================================================
// Section 4: 服务与数据
// =========================================================
function renderDataHtml() {
  const logs = getDiagLogs();
  const upd = state.updateInfo || {};
  const fmtMb = (b) => b > 0 ? `${(b / (1024 * 1024)).toFixed(1)} MB` : '';
  let updSub = '启动时自动检测，也可随时手动检查';
  if (upd.checking) updSub = '正在检查 GitHub 最新版本...';
  else if (upd.error) updSub = `检测或下载失败：${escapeHtml(upd.error)}`;
  else if (upd.downloading) {
    if (upd.stage === 'extracting') updSub = `正在解压校验 v${escapeHtml(upd.latestVersion)}，请稍候...`;
    else {
      const sz = upd.total ? ` (${fmtMb(upd.received)} / ${fmtMb(upd.total)})` : '';
      updSub = `正在后台下载 v${escapeHtml(upd.latestVersion)} · ${upd.progress || 0}%${sz}，可继续正常使用`;
    }
  } else if (upd.readyToInstall) {
    updSub = `v${escapeHtml(upd.latestVersion)} 已下载并校验就绪，点击「立即安装并重启」完成升级（个人数据完整保留）`;
  } else if (upd.hasUpdate) {
    updSub = `发现新版本 v${escapeHtml(upd.latestVersion)}${upd.releaseName && upd.releaseName !== upd.latestVersion ? ` · ${escapeHtml(upd.releaseName)}` : ''}`;
  } else if (upd.checked) {
    updSub = upd.noRelease ? '当前已是最新版本（暂无远程发布）' : `当前已是最新版本 v${escapeHtml(upd.currentVersion || BUILD_INFO.version)}`;
  }
  return `
    <div class="set-pane-head">
      <h1 class="set-pane-title">服务与数据</h1>
      <span class="set-pane-sub">软件更新、TMDB 代理网关、缓存清理、备份与诊断</span>
    </div>

    <div class="set-card">
      <div class="set-card-head">软件更新</div>
      <div class="set-row" style="flex-wrap:wrap;gap:12px;">
        <div class="set-row-info">
          <div class="row-title" style="display:flex;align-items:center;gap:8px;">
            <span>莓好时光 v${escapeHtml(state.updateInfo?.currentVersion || BUILD_INFO.version)}（便携版）</span>
            ${upd.readyToInstall
              ? `<span class="inline-log-badge is-ok">已就绪 v${escapeHtml(upd.latestVersion)}</span>`
              : (upd.hasUpdate ? `<span class="inline-log-badge is-ok">新版本 v${escapeHtml(upd.latestVersion)}</span>` : '')}
          </div>
          <div class="row-sub">${updSub}</div>
        </div>
        <div class="set-row-ctrl">
          <button type="button" class="btn-tonal-pill" id="btn-view-changelog">更新公告</button>
          ${upd.downloading
            ? `<button class="btn-tonal-pill" id="btn-cancel-update">取消下载</button>`
            : `<button class="btn-tonal-pill" id="btn-check-update" ${upd.checking ? 'disabled' : ''}>${upd.checking ? '检测中...' : '检查更新'}</button>`}
          ${upd.readyToInstall
            ? `<button class="btn-primary-pill" id="btn-install-update">立即安装并重启</button>`
            : (!upd.downloading && upd.hasUpdate ? `<button class="btn-primary-pill" id="btn-download-update">后台下载更新</button>` : '')}
        </div>
        ${upd.downloading ? `
          <div style="width:100%;padding-top:2px;">
            <div style="height:6px;border-radius:999px;background:var(--bg-input);overflow:hidden;border:1px solid var(--border-subtle);">
              <div style="height:100%;width:${upd.stage === 'extracting' ? 100 : (upd.progress || 0)}%;background:var(--accent-primary);border-radius:999px;transition:width 160ms ease;"></div>
            </div>
          </div>
        ` : ''}
      </div>
    </div>

    ${(() => {
      const sp = normalizeSidecarProxyState(state.settings.sidecarProxy);
      const groups = sp.groups;
      const allNodes = getAllSidecarNodes(sp);
      const st = sidecarStatus || {};
      const installed = Boolean(st.installed);
      const running = Boolean(st.running);
      const envLabel = st.isPortable === false ? '安装版目录' : '便携版目录';
      const fmtSize = (b) => b > 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.max(0, Math.round(b / 1048576))} MB`;
      const allHomeSources = getAllHomeSources();
      const ruleCount = Object.values(sp.sourceRules || {}).filter(r => r?.mode && r.mode !== 'inherit').length;
      return `
    <div class="set-card" id="sp-card">
      <div class="set-card-head" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <span style="display:inline-flex;align-items:center;gap:8px;">
          <span id="sp-status-dot" style="width:8px;height:8px;border-radius:50%;background:${running ? '#30d158' : 'var(--text-muted)'};box-shadow:${running ? '0 0 8px rgba(48,209,88,0.65)' : 'none'};"></span>
          <span>内置智能代理（Sidecar · sing-box）</span>
          <span id="sp-env-badge" class="inline-log-badge" style="font-size:11px;">${escapeHtml(envLabel)}</span>
        </span>
        <span id="sp-core-actions" style="display:inline-flex;align-items:center;gap:8px;">
          <span id="sp-core-state" style="font-size:12px;color:var(--text-secondary);">${running ? `运行中 · 127.0.0.1:${sp.port || 17890}` : (installed ? '内核已就绪' : '未安装内核')}</span>
          <button type="button" class="btn-tonal-pill" id="sp-download-core" style="height:28px;padding:0 12px;font-size:12px;">${installed ? '更新内核' : '一键下载内核'}</button>
          <button type="button" class="btn-tonal-pill" id="sp-import-core" style="height:28px;padding:0 12px;font-size:12px;">导入本地内核</button>
        </span>
      </div>

      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">启用软件内智能代理</div>
          <div class="row-sub">仅作用于本软件观影、TMDB 与更新，不修改 Windows 系统代理</div>
        </div>
        <button type="button" class="m3-switch ${sp.enabled ? 'is-on' : ''}" id="sp-sw-enabled"></button>
      </div>

      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">观影分流模式</div>
          <div class="row-sub">智能模式优先直连国内片源，自动将 TMDB / 海外源 / 失败域名切入代理</div>
        </div>
        <div class="seg-control">
          <button type="button" class="seg-btn ${sp.mode === 'smart' ? 'is-active' : ''}" data-sp-mode="smart">智能观影分流</button>
          <button type="button" class="seg-btn ${sp.mode === 'global' ? 'is-active' : ''}" data-sp-mode="global">软件内全局</button>
        </div>
      </div>

      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">节点调度策略</div>
          <div class="row-sub">自动选优通过 urltest 实时测试并切换最低延迟可用节点；优先节点可点亮 ★ 指定</div>
        </div>
        <div class="seg-control">
          <button type="button" class="seg-btn ${sp.selectPolicy === 'auto' ? 'is-active' : ''}" data-sp-policy="auto">自动选优</button>
          <button type="button" class="seg-btn ${sp.selectPolicy === 'priority' ? 'is-active' : ''}" data-sp-policy="priority">优先节点</button>
          <button type="button" class="seg-btn ${sp.selectPolicy === 'manual' ? 'is-active' : ''}" data-sp-policy="manual">手动固定</button>
        </div>
      </div>

      <div class="set-row is-stack">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;">
          <div class="row-title" style="font-size:13.5px;">多格式追加导入（不覆盖已有分组）</div>
          <span id="sp-format-badge" class="inline-log-badge" style="font-size:11px;">支持订阅链接 / 节点分享 / Base64 / Clash YAML / JSON</span>
        </div>
        <textarea id="sp-import-input" class="set-textarea" rows="3" style="width:100%;font-size:12px;line-height:1.5;resize:vertical;" placeholder="粘贴机场订阅链接 (https://...)、自建分享链接 (vmess/vless/trojan/ss/hy2/tuic)、Base64 文本、Clash YAML 或 JSON..."></textarea>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:8px;">
            <input type="file" id="sp-import-file" accept=".yaml,.yml,.json,.txt,.conf" style="display:none;" />
            <button type="button" class="btn-tonal-pill" id="sp-import-file-btn" style="height:32px;padding:0 14px;font-size:12px;">导入本地文件</button>
          </div>
          <button type="button" class="btn-primary-pill" id="sp-import-submit" style="height:32px;padding:0 18px;font-size:12.5px;">识别并追加导入</button>
        </div>
      </div>

      <div class="set-row is-stack">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;">
          <div class="row-title" style="font-size:13.5px;">代理源分组（${groups.length} 组 · 共 ${allNodes.length} 个节点）</div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn-tonal-pill" id="sp-test-tcp" style="height:28px;padding:0 12px;font-size:12px;" ${allNodes.length === 0 ? 'disabled' : ''}>全部测速</button>
            <button type="button" class="btn-tonal-pill" id="sp-clear-nodes" style="height:28px;padding:0 12px;font-size:12px;" ${allNodes.length === 0 ? 'disabled' : ''}>清空全部</button>
          </div>
        </div>
        ${groups.length === 0 ? `
          <div style="padding:14px 12px;border-radius:12px;background:var(--bg-input);color:var(--text-muted);font-size:12px;text-align:center;width:100%;">暂无代理分组，请在上方导入机场订阅或自建节点</div>
        ` : `
          <div style="display:flex;flex-direction:column;gap:10px;width:100%;">
            ${groups.map(g => {
              const gNodes = Array.isArray(g.nodes) ? g.nodes : [];
              const subMeta = g.type === 'subscription' && g.info?.totalBytes
                ? `剩余 ${fmtSize(g.info.remainBytes)} / ${fmtSize(g.info.totalBytes)}${g.info.expireTs ? ` · ${new Date(g.info.expireTs).toLocaleDateString()}` : ''}`
                : (g.type === 'subscription' ? '订阅分组' : '手动 / 自建');
              return `
                <div style="border:1px solid var(--border-subtle);border-radius:12px;padding:10px 12px;background:var(--bg-input);">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <button type="button" data-sp-grp-toggle="${escapeAttr(g.id)}" style="background:none;border:none;color:var(--text-primary);display:inline-flex;align-items:center;gap:8px;cursor:pointer;padding:0;text-align:left;">
                      <span style="font-size:12px;opacity:0.7;">${g.collapsed ? '▸' : '▾'}</span>
                      <span style="font-size:13px;font-weight:700;">${escapeHtml(g.name)}</span>
                      <span class="inline-log-badge" style="font-size:11px;">${gNodes.length} 节点</span>
                      <span style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(subMeta)}</span>
                    </button>
                    <div style="display:flex;align-items:center;gap:6px;">
                      <button type="button" class="btn-tonal-pill" data-sp-grp-rename="${escapeAttr(g.id)}" style="height:26px;padding:0 10px;font-size:11.5px;">重命名</button>
                      ${g.type === 'subscription' && g.url ? `<button type="button" class="btn-tonal-pill" data-sp-grp-refresh="${escapeAttr(g.id)}" style="height:26px;padding:0 10px;font-size:11.5px;">刷新</button>` : ''}
                      <button type="button" class="btn-tonal-pill" data-sp-grp-test="${escapeAttr(g.id)}" style="height:26px;padding:0 10px;font-size:11.5px;">测速</button>
                      <button type="button" class="btn-tonal-pill" data-sp-grp-del="${escapeAttr(g.id)}" style="height:26px;padding:0 10px;font-size:11.5px;">删除</button>
                    </div>
                  </div>
                  ${!g.collapsed ? `
                    <div style="display:flex;flex-direction:column;gap:5px;max-height:190px;overflow-y:auto;margin-top:8px;padding-right:2px;">
                      ${gNodes.map(n => {
                        const isManualActive = sp.selectPolicy === 'manual' && (sp.activeNodeId || allNodes[0]?.id) === n.id;
                        const isStar = sp.priorityNodeId === n.id;
                        const lat = typeof n.latencyMs === 'number' ? n.latencyMs : null;
                        const latText = lat === null ? '未测速' : (lat < 0 ? '超时' : `${lat} ms`);
                        const latColor = lat === null ? 'var(--text-muted)' : (lat < 0 ? 'var(--accent-danger)' : (lat < 220 ? '#30d158' : '#e5b15d'));
                        return `
                          <div style="display:flex;align-items:center;gap:6px;width:100%;">
                            <button type="button" data-sp-star="${escapeAttr(n.id)}" title="设为默认优先节点" style="flex:0 0 auto;width:28px;height:34px;border-radius:8px;border:1px solid var(--border-subtle);background:${isStar ? 'var(--accent-tint)' : 'transparent'};color:${isStar ? '#f5b841' : 'var(--text-muted)'};cursor:pointer;font-size:13px;">★</button>
                            <button type="button" class="chip-btn ${isManualActive ? 'is-active' : ''}" data-sp-node="${escapeAttr(n.id)}" style="flex:1;height:34px;padding:0 10px;border-radius:9px;display:flex;align-items:center;justify-content:space-between;gap:10px;text-align:left;">
                              <span style="display:inline-flex;align-items:center;gap:8px;min-width:0;flex:1;">
                                <span style="font-size:10px;font-weight:700;text-transform:uppercase;padding:2px 6px;border-radius:6px;background:rgba(128,128,128,0.18);flex:0 0 auto;">${escapeHtml(n.type || 'proxy')}</span>
                                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;">${escapeHtml(n.name)}</span>
                              </span>
                              <span style="font-size:11.5px;font-weight:600;color:${latColor};flex:0 0 auto;">${latText}</span>
                            </button>
                          </div>
                        `;
                      }).join('')}
                    </div>
                  ` : ''}
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

      <div class="set-row is-stack">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;">
          <div>
            <div class="row-title" style="font-size:13.5px;">内容源专属代理规则${ruleCount > 0 ? `（已自定义 ${ruleCount} 个）` : ''}</div>
            <div class="row-sub">可为单个内容源指定「强制直连」或固定走某个指定节点（如欧美源固定走美国节点）</div>
          </div>
          <button type="button" class="btn-tonal-pill" id="sp-src-rules-toggle" style="height:28px;padding:0 12px;font-size:12px;">${window.__mhtSpRulesOpen ? '收起规则' : '展开配置'}</button>
        </div>
        ${window.__mhtSpRulesOpen ? `
          <div style="display:flex;flex-direction:column;gap:8px;width:100%;max-height:240px;overflow-y:auto;padding-top:4px;">
            ${allHomeSources.map(s => {
              const rule = sp.sourceRules?.[s.id] || { mode: 'inherit', nodeId: '' };
              const curVal = rule.mode === 'node' && rule.nodeId ? `node:${rule.nodeId}` : (rule.mode || 'inherit');
              return `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 10px;border-radius:10px;background:var(--bg-input);">
                  <span style="font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.name)} <span style="font-size:11px;color:var(--text-muted);font-weight:400;">(${escapeHtml(s.group || '内置')})</span></span>
                  <select class="set-select" data-sp-src-rule="${escapeAttr(s.id)}" style="width:210px;">
                    <option value="inherit" ${curVal === 'inherit' ? 'selected' : ''}>跟随全局智能分流</option>
                    <option value="direct" ${curVal === 'direct' ? 'selected' : ''}>强制直连（不走代理）</option>
                    <option value="auto" ${curVal === 'auto' ? 'selected' : ''}>强制走主代理（智能/优先）</option>
                    ${allNodes.map(n => `<option value="node:${escapeAttr(n.id)}" ${curVal === `node:${n.id}` ? 'selected' : ''}>指定：${escapeHtml(n.name)}</option>`).join('')}
                  </select>
                </div>
              `;
            }).join('')}
          </div>
        ` : ''}
      </div>
    </div>`;
    })()}

    <div class="set-card">
      <div class="set-card-head" style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
        <span>TMDB 与 EPG 服务</span>
        <button class="btn-primary-pill" id="save-tmdb-btn" style="height:30px;padding:0 16px;font-size:12px;">保存服务配置</button>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">TMDB API Key</div><div class="row-sub">可选，留空默认走内置网关</div></div>
        <div class="set-row-ctrl" style="width:360px;"><input id="tmdb-key" class="set-input" style="width:100%;" value="${escapeAttr(state.settings.tmdbApiKey)}" placeholder="可选：个人 TMDB v3 Key" /></div>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">TMDB 服务地址</div></div>
        <div class="set-row-ctrl" style="width:360px;"><input id="tmdb-proxy" class="set-input" style="width:100%;" value="${escapeAttr(state.settings.tmdbProxy)}" placeholder="https://tmdb.quswer.com" /></div>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">海报镜像地址</div></div>
        <div class="set-row-ctrl" style="width:360px;"><input id="tmdb-mirror" class="set-input" style="width:100%;" value="${escapeAttr(state.settings.tmdbPosterMirror || '')}" placeholder="https://image.tmdb.org/t/p" /></div>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">全局默认 EPG</div><div class="row-sub">XMLTV 节目单地址</div></div>
        <div class="set-row-ctrl" style="width:360px;"><input id="global-epg" class="set-input" style="width:100%;" value="${escapeAttr(state.settings.globalEpgUrl || '')}" placeholder="https://.../epg.xml（留空关闭）" /></div>
      </div>
      ${state.settings.sidecarProxy?.enabled ? `
        <input id="http-proxy" type="hidden" value="${escapeAttr(state.settings.httpProxy)}" />
      ` : `
        <div class="set-row">
          <div class="set-row-info"><div class="row-title">外部 HTTP 代理兜底</div><div class="row-sub">未启用内置代理时生效，留空自动检测</div></div>
          <div class="set-row-ctrl" style="width:360px;"><input id="http-proxy" class="set-input" style="width:100%;" value="${escapeAttr(state.settings.httpProxy)}" placeholder="http://127.0.0.1:7890" /></div>
        </div>
      `}
    </div>

    <div class="set-card">
      <div class="set-card-head" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <span>记录与缓存</span>
        <span style="display:inline-flex;align-items:center;gap:10px;">
          <span id="cache-total-usage" style="font-size:12px;font-weight:500;color:var(--text-secondary);">共占用 ${cachedUsage?.totalMb ?? 0} MB</span>
          <button class="btn-tonal-pill" id="clr-all-cache" style="height:28px;padding:0 12px;font-size:12px;">清理全部缓存</button>
        </span>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">浏览与观看记录</div><div class="row-sub">关闭后不再记录新的观看历史</div></div>
        <button class="m3-switch ${state.settings.historyEnabled ? 'is-on' : ''}" id="sw-history-en"></button>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">接口缓存</div><div class="row-sub" id="api-cache-usage">内存 ${state.apiCache.size} 条 · 磁盘 ${cachedUsage?.apiDiskKb ?? 0} KB（时效 ${state.settings.apiCacheMinutes} 分钟）</div></div>
        <button class="btn-tonal-pill" id="clr-api-cache" style="height:32px;padding:0 14px;font-size:12px;">清理接口缓存</button>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">图片与网页磁盘缓存</div><div class="row-sub" id="img-cache-usage">主缓存 ${cachedUsage?.webMainMb ?? 0} MB + 辅助 ${cachedUsage?.webAuxMb ?? 0} MB（上限 ${[50, 100, 200].reduce((best, v) => Math.abs(v - Number(state.settings.imageCacheMb || 100)) < Math.abs(best - Number(state.settings.imageCacheMb || 100)) ? v : best, 100)} MB，修改后重启生效）</div></div>
        <div class="set-row-ctrl">
          <select id="img-cache-limit" class="set-select" style="width:98px;">
            ${(() => { const raw = Number(state.settings.imageCacheMb || 100); const eff = [50, 100, 200].reduce((best, v) => Math.abs(v - raw) < Math.abs(best - raw) ? v : best, 100); return [50, 100, 200].map(mb => `<option value="${mb}" ${eff === mb ? 'selected' : ''}>上限 ${mb} MB</option>`).join(''); })()}
          </select>
          <button class="btn-tonal-pill" id="clr-img-cache" style="height:32px;padding:0 14px;font-size:12px;">清理磁盘缓存</button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">海报与元数据缓存</div><div class="row-sub" id="artwork-cache-usage">已缓存 ${getArtworkCacheCount()} 部 · 占用 ${cachedUsage?.artworkKb ?? 0} KB（长期有效）</div></div>
        <button class="btn-tonal-pill" id="clr-artwork-cache" style="height:32px;padding:0 14px;font-size:12px;">清理海报缓存</button>
      </div>
    </div>

    <div class="set-card">
      <div class="set-card-head">备份与存储</div>
      <div class="set-row">
        <div class="set-row-info"><div class="row-title">备份导出与恢复</div><div class="row-sub">备份当前空间的设置、内容源、收藏与历史</div></div>
        <div class="set-row-ctrl">
          <button class="btn-tonal-pill" id="bk-export" style="height:32px;padding:0 12px;font-size:12px;">导出备份</button>
          <button class="btn-tonal-pill" id="bk-merge" style="height:32px;padding:0 12px;font-size:12px;">合并恢复</button>
          <button class="btn-tonal-pill" id="bk-import" style="height:32px;padding:0 12px;font-size:12px;color:var(--accent-danger);">覆盖恢复</button>
        </div>
      </div>
      <div class="set-row">
        <div class="set-row-info">
          <div class="row-title">离线下载目录</div>
          <div class="row-sub">${escapeHtml(state.hostPaths.downloadDir)}</div>
        </div>
        <button class="btn-tonal-pill" id="bk-dldir" style="height:32px;padding:0 14px;font-size:12px;">更改目录</button>
      </div>
    </div>

    <div class="set-card" id="diag-log-card">
      <div class="set-card-head" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <span>诊断日志 (${logs.length} 条)</span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          ${[['all', '全部'], ['import', '导入'], ['health', '体检'], ['play', '播放'], ['error', '仅失败']].map(([k, l]) =>
            `<button class="sort-pill-btn ${diagFilter === k ? 'is-active' : ''}" data-diag-flt="${k}">${l}</button>`
          ).join('')}
          <button class="btn-tonal-pill" id="diag-expand" style="height:26px;padding:0 10px;font-size:11.5px;">全屏查看</button>
          <button class="btn-tonal-pill" id="diag-export" style="height:26px;padding:0 10px;font-size:11.5px;">导出日志</button>
          <button class="btn-tonal-pill" id="diag-copy" style="height:26px;padding:0 10px;font-size:11.5px;">复制诊断</button>
          <button class="btn-tonal-pill" id="diag-clear" style="height:26px;padding:0 10px;font-size:11.5px;">清空日志</button>
        </div>
      </div>
      <div style="padding:12px 16px;max-height:280px;overflow-y:auto;font-family:monospace;font-size:12px;">
        ${(() => {
          const shown = logs.filter(l => {
            if (diagFilter === 'all') return true;
            if (diagFilter === 'error') return l.level === 'error' || l.level === 'warn';
            return l.tag === diagFilter;
          });
          if (shown.length === 0) return '<div style="color:var(--text-secondary);">暂无匹配的诊断记录</div>';
          return shown.map(l => {
            const lvlColor = l.level === 'error' ? 'var(--accent-danger)' : (l.level === 'warn' ? '#e5b15d' : 'var(--accent-primary)');
            return `<div style="padding:5px 0;border-bottom:1px solid var(--border-subtle);color:var(--text-primary);"><span style="color:var(--text-muted);">[${escapeHtml(l.ts)}]</span> <span style="color:${lvlColor};font-weight:700;">[${escapeHtml(l.level)}]</span> <span style="color:var(--text-secondary);">[${escapeHtml(l.tag)}]</span> ${escapeHtml(l.message)}</div>`;
          }).join('');
        })()}
      </div>
    </div>
  `;
}

function bindDataEvents(root, inner) {
  const getSp = () => normalizeSidecarProxyState(state.settings.sidecarProxy);

  const syncSidecarHeaderDom = (st) => {
    if (!st) return;
    sidecarStatus = st;
    const dot = inner.querySelector('#sp-status-dot');
    const stateEl = inner.querySelector('#sp-core-state');
    const envEl = inner.querySelector('#sp-env-badge');
    const dlBtn = inner.querySelector('#sp-download-core');
    if (dot) {
      dot.style.background = st.running ? '#30d158' : 'var(--text-muted)';
      dot.style.boxShadow = st.running ? '0 0 8px rgba(48,209,88,0.65)' : 'none';
    }
    if (stateEl) {
      stateEl.textContent = st.running
        ? `运行中 · 127.0.0.1:${st.port || 17890}`
        : (st.installed ? '内核已就绪' : '未安装内核');
    }
    if (envEl) envEl.textContent = st.isPortable === false ? '安装版目录' : '便携版目录';
    if (dlBtn) dlBtn.textContent = st.installed ? '更新内核' : '一键下载内核';
  };

  const applySidecarRunState = async (sp) => {
    const allNodes = getAllSidecarNodes(sp);
    if (sp.enabled && allNodes.length > 0) {
      const { configJson, nodePortMap } = buildSingBoxConfig(sp);
      sp.nodePortMap = nodePortMap;
      await saveSettings({ sidecarProxy: sp }, true);
      const st = await callHost('proxy.start', { configJson, port: sp.port || 17890, mode: sp.mode || 'smart' });
      syncSidecarHeaderDom(st);
      if (!st?.running && st?.lastError) throw new Error(st.lastError);
      return st;
    } else {
      const st = await callHost('proxy.stop');
      syncSidecarHeaderDom(st);
      return st;
    }
  };

  callHost('proxy.status').then(syncSidecarHeaderDom).catch(() => {});

  inner.querySelector('#sp-download-core')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const prevTxt = btn.textContent;
    btn.textContent = '下载中...';
    try {
      const st = await callHost('proxy.downloadCore', { proxyUrl: state.settings.httpProxy || undefined });
      syncSidecarHeaderDom(st);
      showToast('sing-box 内核安装成功');
    } catch (err) {
      showToast(`下载失败：${err?.message || err}`);
    } finally {
      btn.disabled = false;
      btn.textContent = sidecarStatus?.installed ? '更新内核' : prevTxt;
    }
  });

  inner.querySelector('#sp-import-core')?.addEventListener('click', async () => {
    try {
      const st = await callHost('proxy.importCore');
      if (st?.cancelled) return;
      syncSidecarHeaderDom(st);
      showToast('已导入本地 sing-box 内核');
    } catch (err) {
      showToast(`导入失败：${err?.message || err}`);
    }
  });

  inner.querySelector('#sp-sw-enabled')?.addEventListener('click', async (e) => {
    const sp = getSp();
    if (!sp.enabled && getAllSidecarNodes(sp).length === 0) {
      showToast('请先在下方导入至少一个代理节点');
      return;
    }
    const nextEnabled = !sp.enabled;
    sp.enabled = nextEnabled;
    e.currentTarget.classList.toggle('is-on', nextEnabled);
    await saveSettings({ sidecarProxy: sp }, true);
    try {
      await applySidecarRunState(sp);
      showToast(nextEnabled ? '内置智能代理已启动' : '内置智能代理已停止');
      renderActivePane(root);
    } catch (err) {
      sp.enabled = false;
      e.currentTarget.classList.remove('is-on');
      await saveSettings({ sidecarProxy: sp }, true);
      showToast(`启动失败：${err?.message || err}`);
    }
  });

  inner.querySelectorAll('[data-sp-mode]').forEach(btn => btn.addEventListener('click', async () => {
    const mode = btn.dataset.spMode;
    const sp = getSp();
    if (sp.mode === mode) return;
    sp.mode = mode;
    inner.querySelectorAll('[data-sp-mode]').forEach(b => b.classList.toggle('is-active', b.dataset.spMode === mode));
    initSegmentedSliders(inner);
    await saveSettings({ sidecarProxy: sp }, true);
    if (sp.enabled) await applySidecarRunState(sp).catch(err => showToast(`切换模式失败：${err?.message || err}`));
    showToast(mode === 'smart' ? '已切换为智能观影分流' : '已切换为软件内全局代理');
  }));

  inner.querySelectorAll('[data-sp-policy]').forEach(btn => btn.addEventListener('click', async () => {
    const policy = btn.dataset.spPolicy;
    const sp = getSp();
    if (sp.selectPolicy === policy) return;
    sp.selectPolicy = policy;
    inner.querySelectorAll('[data-sp-policy]').forEach(b => b.classList.toggle('is-active', b.dataset.spPolicy === policy));
    initSegmentedSliders(inner);
    await saveSettings({ sidecarProxy: sp }, true);
    if (sp.enabled) await applySidecarRunState(sp).catch(err => showToast(`切换策略失败：${err?.message || err}`));
    const labels = { auto: '自动选优 (urltest)', priority: '优先节点模式', manual: '手动固定节点' };
    showToast(`已切换为：${labels[policy] || policy}`);
    renderActivePane(root);
  }));

  const importInput = inner.querySelector('#sp-import-input');
  const formatBadge = inner.querySelector('#sp-format-badge');
  const updateFormatBadge = () => {
    if (!importInput || !formatBadge) return;
    const res = detectProxyInputFormat(importInput.value);
    formatBadge.textContent = res.format === 'empty'
      ? '支持订阅链接 / 节点分享 / Base64 / Clash YAML / JSON'
      : `自动识别：${res.label}`;
  };
  importInput?.addEventListener('input', updateFormatBadge);

  const fileInput = inner.querySelector('#sp-import-file');
  inner.querySelector('#sp-import-file-btn')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f || !importInput) return;
    importInput.value = await f.text();
    updateFormatBadge();
    fileInput.value = '';
  });

  const doImportText = async (rawText, subUrl = '', subInfo = null, subHeaders = null) => {
    const parsed = parseProxyContent(rawText);
    if (!parsed.nodes || parsed.nodes.length === 0) {
      throw new Error('未能识别到有效代理节点，请检查格式');
    }
    const sp = getSp();
    if (subUrl) {
      const resolvedTitle = extractSubscriptionTitle(subHeaders, subUrl);
      const idx = sp.groups.findIndex(g => g.url === subUrl);
      const existingName = idx >= 0 ? sp.groups[idx].name : '';
      const useName = (idx >= 0 && !sp.groups[idx].customNamed && resolvedTitle) ? resolvedTitle : (existingName || resolvedTitle);
      const grp = {
        id: idx >= 0 ? sp.groups[idx].id : `grp_${Date.now().toString(36)}`,
        name: useName,
        customNamed: idx >= 0 ? Boolean(sp.groups[idx].customNamed) : false,
        type: 'subscription',
        url: subUrl,
        updatedAt: Date.now(),
        info: subInfo,
        collapsed: idx >= 0 ? sp.groups[idx].collapsed : false,
        nodes: parsed.nodes
      };
      if (idx >= 0) sp.groups[idx] = grp;
      else sp.groups.push(grp);
    } else {
      let mIdx = sp.groups.findIndex(g => g.type === 'manual');
      if (mIdx < 0) {
        sp.groups.push({ id: 'grp_manual', name: '自建 / 手动导入', type: 'manual', url: '', updatedAt: Date.now(), info: null, collapsed: false, nodes: [] });
        mIdx = sp.groups.length - 1;
      }
      const existingMap = new Map((sp.groups[mIdx].nodes || []).map(n => [n.id, n]));
      for (const n of parsed.nodes) existingMap.set(n.id, n);
      sp.groups[mIdx].nodes = [...existingMap.values()];
      sp.groups[mIdx].updatedAt = Date.now();
    }
    if (!sp.activeNodeId) sp.activeNodeId = parsed.nodes[0].id;
    await saveSettings({ sidecarProxy: sp }, true);
    if (sp.enabled) await applySidecarRunState(sp).catch(() => {});
    return parsed.nodes.length;
  };

  inner.querySelector('#sp-import-submit')?.addEventListener('click', async (e) => {
    const raw = (importInput?.value || '').trim();
    if (!raw) { showToast('请先粘贴订阅链接或节点内容'); return; }
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '识别导入中...';
    try {
      const det = detectProxyInputFormat(raw);
      if (det.format === 'subscription-url') {
        const res = await callHost('http.request', {
          url: raw,
          method: 'GET',
          headers: { 'User-Agent': 'clash-verge/v1.7.7' },
          timeoutSec: 20,
          proxyUrl: state.settings.httpProxy || undefined
        });
        if (!res?.ok || !res?.body) throw new Error(`订阅拉取失败 (${res?.status || '网络错误'})`);
        const info = parseSubscriptionUserinfo(res.headers?.['subscription-userinfo']);
        const cnt = await doImportText(res.body, raw, info, res.headers);
        showToast(`订阅追加成功：共 ${cnt} 个节点`);
      } else {
        const cnt = await doImportText(raw);
        showToast(`已自动识别（${det.label}）：追加 ${cnt} 个节点`);
      }
      renderActivePane(root);
    } catch (err) {
      showToast(err?.message || '导入失败');
    } finally {
      btn.disabled = false;
      btn.textContent = '识别并追加导入';
    }
  });

  inner.querySelectorAll('[data-sp-grp-toggle]').forEach(btn => btn.addEventListener('click', async () => {
    const gid = btn.dataset.spGrpToggle;
    const sp = getSp();
    sp.groups = sp.groups.map(g => g.id === gid ? { ...g, collapsed: !g.collapsed } : g);
    await saveSettings({ sidecarProxy: sp }, true);
    renderActivePane(root);
  }));

  inner.querySelectorAll('[data-sp-grp-refresh]').forEach(btn => btn.addEventListener('click', async () => {
    const gid = btn.dataset.spGrpRefresh;
    const sp = getSp();
    const grp = sp.groups.find(g => g.id === gid);
    if (!grp?.url) return;
    try {
      showToast(`正在刷新「${grp.name}」...`);
      const res = await callHost('http.request', {
        url: grp.url,
        method: 'GET',
        headers: { 'User-Agent': 'clash-verge/v1.7.7' },
        timeoutSec: 20,
        proxyUrl: state.settings.httpProxy || undefined
      });
      if (!res?.ok || !res?.body) throw new Error(`刷新失败 (${res?.status || '网络错误'})`);
      const info = parseSubscriptionUserinfo(res.headers?.['subscription-userinfo']);
      const cnt = await doImportText(res.body, grp.url, info, res.headers);
      showToast(`「${grp.name}」已更新：${cnt} 个节点`);
      renderActivePane(root);
    } catch (err) {
      showToast(err?.message || '刷新订阅失败');
    }
  }));

  inner.querySelectorAll('[data-sp-grp-rename]').forEach(btn => btn.addEventListener('click', async () => {
    const gid = btn.dataset.spGrpRename;
    const sp = getSp();
    const grp = sp.groups.find(g => g.id === gid);
    if (!grp) return;
    const nextName = await showPromptDialog({
      title: '重命名代理分组',
      message: '为该代理分组设置便于识别的名称：',
      defaultValue: grp.name,
      placeholder: '输入分组名称',
      confirmText: '保存'
    });
    if (nextName === null) return;
    const trimmed = String(nextName).trim();
    if (!trimmed) { showToast('分组名称不能为空'); return; }
    sp.groups = sp.groups.map(g => g.id === gid ? { ...g, name: trimmed, customNamed: true } : g);
    await saveSettings({ sidecarProxy: sp }, true);
    renderActivePane(root);
    showToast(`已重命名为「${trimmed}」`);
  }));

  const runGroupSpeedTest = async (targetGid = '') => {
    const sp = getSp();
    const targets = targetGid
      ? (sp.groups.find(g => g.id === targetGid)?.nodes || [])
      : getAllSidecarNodes(sp);
    if (targets.length === 0) return;
    const latencies = await callHost('proxy.testTcp', {
      nodes: targets.map(n => ({ id: n.id, server: n.server, port: n.port }))
    });
    sp.groups = sp.groups.map(g => {
      if (targetGid && g.id !== targetGid) return g;
      return { ...g, nodes: (g.nodes || []).map(n => ({ ...n, latencyMs: latencies?.[n.id] ?? n.latencyMs ?? -1 })) };
    });
    await saveSettings({ sidecarProxy: sp }, true);
    const degraded = sp.enabled && sp.selectPolicy === 'priority' && isPriorityNodeDegraded(sp);
    if (sp.enabled && sp.selectPolicy === 'priority') {
      await applySidecarRunState(sp).catch(() => {});
    }
    renderActivePane(root);
    showToast(degraded ? '节点测速完成，优先节点延迟过高，已自动切换至最优节点' : '节点测速完成');
  };

  inner.querySelector('#sp-test-tcp')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '测速中...';
    try { await runGroupSpeedTest(''); }
    catch (err) { showToast(`测速失败：${err?.message || err}`); }
  });

  inner.querySelectorAll('[data-sp-grp-test]').forEach(btn => btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = '测速中';
    try { await runGroupSpeedTest(btn.dataset.spGrpTest); }
    catch (err) { showToast(`测速失败：${err?.message || err}`); }
  }));

  inner.querySelectorAll('[data-sp-grp-del]').forEach(btn => btn.addEventListener('click', async () => {
    const gid = btn.dataset.spGrpDel;
    const sp = getSp();
    sp.groups = sp.groups.filter(g => g.id !== gid);
    if (getAllSidecarNodes(sp).length === 0) {
      sp.enabled = false;
      await callHost('proxy.stop').catch(() => {});
    } else if (sp.enabled) {
      await applySidecarRunState(sp).catch(() => {});
    }
    await saveSettings({ sidecarProxy: sp }, true);
    renderActivePane(root);
    showToast('已删除代理分组');
  }));

  inner.querySelector('#sp-clear-nodes')?.addEventListener('click', async () => {
    const sp = getSp();
    sp.enabled = false;
    sp.groups = [];
    sp.activeNodeId = '';
    sp.priorityNodeId = '';
    sp.nodePortMap = {};
    await saveSettings({ sidecarProxy: sp }, true);
    await callHost('proxy.stop').catch(() => {});
    sidecarStatus = await callHost('proxy.status').catch(() => sidecarStatus);
    renderActivePane(root);
    showToast('已清空全部代理分组');
  });

  inner.querySelectorAll('[data-sp-star]').forEach(btn => btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const id = btn.dataset.spStar;
    const sp = getSp();
    sp.priorityNodeId = sp.priorityNodeId === id ? '' : id;
    if (sp.priorityNodeId && sp.selectPolicy === 'auto') sp.selectPolicy = 'priority';
    await saveSettings({ sidecarProxy: sp }, true);
    if (sp.enabled) await applySidecarRunState(sp).catch(() => {});
    renderActivePane(root);
    showToast(sp.priorityNodeId ? '已设为默认优先节点' : '已取消优先节点');
  }));

  inner.querySelectorAll('[data-sp-node]').forEach(btn => btn.addEventListener('click', async () => {
    const id = btn.dataset.spNode;
    const sp = getSp();
    sp.activeNodeId = id;
    sp.selectPolicy = 'manual';
    await saveSettings({ sidecarProxy: sp }, true);
    if (sp.enabled) await applySidecarRunState(sp).catch(err => showToast(`切换节点失败：${err?.message || err}`));
    const picked = getAllSidecarNodes(sp).find(n => n.id === id);
    showToast(`已固定节点：${picked?.name || id}`);
    renderActivePane(root);
  }));

  inner.querySelector('#sp-src-rules-toggle')?.addEventListener('click', () => {
    window.__mhtSpRulesOpen = !window.__mhtSpRulesOpen;
    renderActivePane(root);
  });

  inner.querySelectorAll('[data-sp-src-rule]').forEach(sel => sel.addEventListener('change', async () => {
    const sid = sel.dataset.spSrcRule;
    const val = sel.value || 'inherit';
    const sp = getSp();
    if (val === 'inherit') {
      delete sp.sourceRules[sid];
    } else if (val.startsWith('node:')) {
      sp.sourceRules[sid] = { mode: 'node', nodeId: val.slice(5) };
    } else {
      sp.sourceRules[sid] = { mode: val };
    }
    await saveSettings({ sidecarProxy: sp }, true);
    if (sp.enabled) await applySidecarRunState(sp).catch(() => {});
    showToast('已更新该内容源代理规则');
  }));

  inner.querySelector('#btn-view-changelog')?.addEventListener('click', () => showUpdateAnnouncementModal());
  inner.querySelector('#btn-check-update')?.addEventListener('click', () => checkForAppUpdate({ silent: false }));
  inner.querySelector('#btn-download-update')?.addEventListener('click', () => startBackgroundDownload());
  inner.querySelector('#btn-cancel-update')?.addEventListener('click', () => cancelBackgroundDownload());
  inner.querySelector('#btn-install-update')?.addEventListener('click', () => installDownloadedUpdate());

  inner.querySelector('#save-tmdb-btn')?.addEventListener('click', async () => {
    await saveSettings({
      tmdbApiKey: inner.querySelector('#tmdb-key').value.trim(),
      tmdbProxy: inner.querySelector('#tmdb-proxy').value.trim(),
      tmdbPosterMirror: inner.querySelector('#tmdb-mirror').value.trim(),
      globalEpgUrl: inner.querySelector('#global-epg').value.trim(),
      httpProxy: inner.querySelector('#http-proxy').value.trim()
    });
    showToast('已保存服务配置');
  });

  inner.querySelector('#sw-history-en')?.addEventListener('click', async (e) => {
    const nextVal = !state.settings.historyEnabled;
    e.currentTarget.classList.toggle('is-on', nextVal);
    await saveSettings({ historyEnabled: nextVal }, true);
    showToast(nextVal ? '已开启浏览记录' : '已关闭浏览记录');
  });
  inner.querySelector('#clr-api-cache')?.addEventListener('click', async () => {
    state.apiCache.clear();
    try { cachedUsage = await callHost('cache.clear', { scope: 'api' }); } catch { }
    showToast('接口缓存已清理');
    renderActivePane(root);
  });
  inner.querySelector('#clr-img-cache')?.addEventListener('click', async () => {
    try { cachedUsage = await callHost('cache.clear', { scope: 'disk' }); } catch { }
    showToast('磁盘缓存已清理');
    renderActivePane(root);
  });
  inner.querySelector('#clr-artwork-cache')?.addEventListener('click', async () => {
    await clearArtworkCache();
    try { cachedUsage = await callHost('cache.getUsage'); } catch { }
    showToast('海报与元数据缓存已清理');
    renderActivePane(root);
  });
  inner.querySelector('#clr-all-cache')?.addEventListener('click', async () => {
    state.apiCache.clear();
    await clearArtworkCache();
    try { cachedUsage = await callHost('cache.clear', { scope: 'all' }); } catch { }
    showToast('全部缓存已清理');
    renderActivePane(root);
  });
  inner.querySelector('#img-cache-limit')?.addEventListener('change', async (e) => {
    await saveSettings({ imageCacheMb: Number(e.target.value || 100) });
    showToast('磁盘缓存上限已更新，重启软件后生效');
    renderActivePane(root);
  });

  inner.querySelector('#bk-export')?.addEventListener('click', async () => {
    const json = await callHost('storage.exportBackup');
    if (await callHost('dialog.saveFile', { fileName: `meihao-backup-${state.space}.json`, content: json })) showToast('备份已导出');
  });
  inner.querySelector('#bk-merge')?.addEventListener('click', async () => {
    const files = await callHost('dialog.openFile', { filter: 'JSON|*.json' });
    if (!files || !files[0]) return;
    try {
      const parsed = JSON.parse(files[0].content);
      const srcFile = parsed.files && Object.entries(parsed.files).find(([k]) => k.startsWith('sources'));
      if (srcFile) {
        const incoming = JSON.parse(srcFile[1]);
        for (const t of ['js', 'vod', 'live']) {
          const curIds = new Set(state.sources[t].map(x => x.id));
          for (const item of incoming[t] || []) if (!curIds.has(item.id)) state.sources[t].push(item);
        }
        await saveSources();
      }
      showToast('合并恢复完成');
    } catch { showToast('备份格式无效'); }
  });
  inner.querySelector('#bk-import')?.addEventListener('click', async () => {
    const files = await callHost('dialog.openFile', { filter: 'JSON|*.json' });
    if (!files || !files[0]) return;
    await callHost('storage.importBackup', { json: files[0].content });
    showToast('恢复完成，正在刷新...');
    location.reload();
  });
  inner.querySelector('#bk-dldir')?.addEventListener('click', async () => {
    const dir = await callHost('dialog.selectFolder');
    if (!dir) return;
    const res = await callHost('storage.setDownloadDir', { dir });
    state.hostPaths.downloadDir = res.downloadDir;
    showToast('下载目录已更新');
    renderActivePane(root);
  });

  inner.querySelectorAll('[data-diag-flt]').forEach(b => b.addEventListener('click', () => {
    diagFilter = b.dataset.diagFlt;
    renderActivePane(root);
  }));
  inner.querySelector('#diag-expand')?.addEventListener('click', () => openFullDiagModal());
  inner.querySelector('#diag-export')?.addEventListener('click', async () => {
    const d = new Date();
    const ds = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    const ok = await callHost('dialog.saveFile', {
      fileName: `meihao-diag-${ds}.log`,
      content: exportDiagText() || '暂无日志'
    });
    if (ok) showToast('诊断日志已导出');
  });
  inner.querySelector('#diag-copy')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(exportDiagText() || '暂无日志');
    showToast('诊断已复制');
  });
  inner.querySelector('#diag-clear')?.addEventListener('click', () => {
    clearDiagLogs();
    showToast('日志已清空');
    renderActivePane(root);
  });
}

function openFullDiagModal() {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;
  let flt = diagFilter || 'all';
  let kw = '';

  const render = () => {
    const allLogs = getDiagLogs();
    const q = kw.trim().toLowerCase();
    const shown = allLogs.filter(l => {
      if (flt === 'error' && l.level !== 'error' && l.level !== 'warn') return false;
      if (flt !== 'all' && flt !== 'error' && l.tag !== flt) return false;
      if (q && !(`${l.ts} ${l.level} ${l.tag} ${l.message}`.toLowerCase().includes(q))) return false;
      return true;
    });

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="diag-full-backdrop" style="padding:20px;">
        <div class="sheet-card" style="width:94vw;max-width:none;height:88vh;max-height:88vh;display:flex;flex-direction:column;border-radius:16px;">
          <div class="sheet-head" style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <span class="sheet-title" style="text-align:left;">诊断日志 (${shown.length} / ${allLogs.length} 条)</span>
              ${[['all', '全部'], ['import', '导入'], ['health', '体检'], ['play', '播放'], ['error', '仅失败']].map(([k, l]) =>
                `<button class="sort-pill-btn ${flt === k ? 'is-active' : ''}" data-full-diag-flt="${k}">${l}</button>`
              ).join('')}
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <input id="full-diag-search" class="set-input" style="width:200px;height:30px;font-size:12px;" placeholder="搜索日志内容..." value="${escapeAttr(kw)}" />
              <button class="btn-tonal-pill" id="full-diag-copy" style="height:30px;padding:0 12px;font-size:12px;">复制全部</button>
              <button class="btn-tonal-pill" id="full-diag-export" style="height:30px;padding:0 12px;font-size:12px;">导出日志</button>
              <button class="sheet-done-btn" id="full-diag-close">关闭</button>
            </div>
          </div>
          <div style="flex:1;overflow-y:auto;padding:12px 18px;font-family:Consolas,monospace;font-size:12.5px;line-height:1.6;">
            ${shown.length === 0
              ? '<div style="color:var(--text-secondary);padding:24px;text-align:center;">暂无匹配的诊断记录</div>'
              : shown.map(l => {
                  const lvlColor = l.level === 'error' ? 'var(--accent-danger)' : (l.level === 'warn' ? '#e5b15d' : 'var(--accent-primary)');
                  return `<div style="padding:6px 0;border-bottom:1px solid var(--border-subtle);color:var(--text-primary);word-break:break-all;"><span style="color:var(--text-muted);">[${escapeHtml(l.ts)}]</span> <span style="color:${lvlColor};font-weight:700;">[${escapeHtml(l.level)}]</span> <span style="color:var(--text-secondary);">[${escapeHtml(l.tag)}]</span> ${escapeHtml(l.message)}</div>`;
                }).join('')}
          </div>
        </div>
      </div>
    `;

    modalRoot.querySelector('#full-diag-close')?.addEventListener('click', () => { modalRoot.innerHTML = ''; });
    modalRoot.querySelector('#diag-full-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'diag-full-backdrop') modalRoot.innerHTML = '';
    });
    modalRoot.querySelectorAll('[data-full-diag-flt]').forEach(b => b.addEventListener('click', () => {
      flt = b.dataset.fullDiagFlt;
      render();
    }));
    const inp = modalRoot.querySelector('#full-diag-search');
    inp?.addEventListener('input', (e) => {
      kw = e.target.value || '';
      render();
      const nextInp = modalRoot.querySelector('#full-diag-search');
      if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(kw.length, kw.length); }
    });
    modalRoot.querySelector('#full-diag-copy')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText(exportDiagText() || '暂无日志');
      showToast('已复制全部诊断日志');
    });
    modalRoot.querySelector('#full-diag-export')?.addEventListener('click', async () => {
      const d = new Date();
      const ds = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
      const ok = await callHost('dialog.saveFile', {
        fileName: `meihao-diag-${ds}.log`,
        content: exportDiagText() || '暂无日志'
      });
      if (ok) showToast('诊断日志已导出');
    });
  };

  render();
}

// =========================================================
// Helpers & Modals
// =========================================================
function upsertJsSource(info) {
  const idx = state.sources.js.findIndex(s => (info.scriptId && s.scriptId === info.scriptId) || s.name === info.name);
  if (idx >= 0) {
    const prevName = state.sources.js[idx].customName || state.sources.js[idx].name;
    state.sources.js[idx] = { ...state.sources.js[idx], ...info, enabled: true };
    return { action: 'updated', name: info.name, replacedName: prevName };
  }
  state.sources.js.push({
    id: `js_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    ...info,
    enabled: true
  });
  return { action: 'added', name: info.name };
}

function showImportProgressModal(current, total, fileName) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  modalRoot.innerHTML = `
    <div class="modal-backdrop">
      <div class="sheet-card" style="padding:22px;max-width:440px;">
        <div class="sheet-title" style="text-align:left;margin-bottom:10px;">正在导入内容源 (${current} / ${total})</div>
        <div style="font-size:12.5px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:12px;">${escapeHtml(fileName)}</div>
        <div style="height:6px;border-radius:999px;background:rgba(255,255,255,0.08);overflow:hidden;">
          <div style="width:${pct}%;height:100%;background:var(--accent-primary);transition:width 150ms ease;"></div>
        </div>
      </div>
    </div>
  `;
}

function showImportReportModal(report, onDone) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;
  const { added = [], updated = [], failed = [] } = report;
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="imp-rep-bd">
      <div class="sheet-card">
        <div class="sheet-handle"></div>
        <div class="sheet-head">
          <div class="sheet-head-spacer"></div>
          <div class="sheet-title">导入报告</div>
          <button class="sheet-done-btn" id="imp-rep-done">完成</button>
        </div>
        <div class="sheet-body" style="display:flex;flex-direction:column;gap:14px;">
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;text-align:center;">
            <div style="padding:12px;border-radius:12px;background:rgba(103,207,144,0.12);"><div style="font-size:20px;font-weight:800;color:#67cf90;">${added.length}</div><div style="font-size:12px;color:var(--text-secondary);">新增入库</div></div>
            <div style="padding:12px;border-radius:12px;background:rgba(180,197,255,0.12);"><div style="font-size:20px;font-weight:800;color:var(--accent-primary);">${updated.length}</div><div style="font-size:12px;color:var(--text-secondary);">同源覆盖</div></div>
            <div style="padding:12px;border-radius:12px;background:rgba(242,109,109,0.12);"><div style="font-size:20px;font-weight:800;color:var(--accent-danger);">${failed.length}</div><div style="font-size:12px;color:var(--text-secondary);">失败 / 跳过</div></div>
          </div>
          ${failed.length > 0 ? `
            <div>
              <div class="group-label" style="color:var(--accent-danger);margin-top:0;">失败明细 (${failed.length})</div>
              <div class="grouped-card">${failed.map(x => `<div class="grouped-row"><div class="row-main"><div class="row-title">${escapeHtml(x.file)}</div><div class="row-sub" style="color:var(--accent-danger);">${escapeHtml(x.reason)}</div></div></div>`).join('')}</div>
            </div>
          ` : ''}
          ${updated.length > 0 ? `
            <div>
              <div class="group-label" style="margin-top:0;">同源覆盖更新 (${updated.length})</div>
              <div class="grouped-card">${updated.map(x => `<div class="grouped-row"><div class="row-main"><div class="row-title" style="font-size:13px;">${escapeHtml(x)}</div></div></div>`).join('')}</div>
            </div>
          ` : ''}
          ${added.length > 0 ? `
            <div>
              <div class="group-label" style="margin-top:0;">新增内容源 (${added.length})</div>
              <div class="grouped-card">${added.map(x => `<div class="grouped-row"><div class="row-main"><div class="row-title" style="font-size:13px;">${escapeHtml(x)}</div></div></div>`).join('')}</div>
            </div>
          ` : ''}
        </div>
      </div>
    </div>
  `;
  const close = () => { modalRoot.innerHTML = ''; if (onDone) onDone(); };
  modalRoot.querySelector('#imp-rep-done')?.addEventListener('click', close);
  modalRoot.querySelector('#imp-rep-bd')?.addEventListener('click', (e) => { if (e.target.id === 'imp-rep-bd') close(); });
}

async function openSourceConfigModal(sourceId) {
  const src = findSourceById(sourceId);
  if (!src) return;
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  modalRoot.innerHTML = `<div class="modal-backdrop"><div class="sheet-card" style="padding:22px;"><div class="sheet-title">正在读取 ${escapeHtml(src.name)} 配置...</div></div></div>`;
  try {
    const meta = await getJsSourceMeta(src);
    const fields = meta?.globalParams || [];
    const current = { ...(src.settings || JSON.parse(localStorage.getItem('mht_builtin_cfg_' + src.id) || '{}')) };

    const renderForm = () => {
      const visibleFields = fields.filter(f => {
        if (!f.belongTo || f.belongTo.length === 0) return true;
        return f.belongTo.every(dep => {
          const depKey = dep.paramName.replace(/^__wbSetting_/, '');
          const depVal = String(current[depKey] ?? '');
          return dep.value.includes(depVal);
        });
      });

      modalRoot.innerHTML = `
        <div class="modal-backdrop" id="cfg-bd">
          <div class="sheet-card">
            <div class="sheet-handle"></div>
            <div class="sheet-head">
              <div class="sheet-head-spacer"></div>
              <div class="sheet-title">${escapeHtml(src.name)} · 配置</div>
              <button class="circle-icon-btn" id="cfg-close" style="width:32px;height:32px;justify-self:end;">✕</button>
            </div>
            <div class="sheet-body" style="display:flex;flex-direction:column;gap:12px;">
              ${visibleFields.length === 0 ? `<div style="color:var(--text-secondary);padding:16px 0;">脚本没有声明可编辑参数</div>` : visibleFields.map(f => {
                const key = f.name.replace(/^__wbSetting_/, '');
                const val = current[key] !== undefined ? current[key] : (f.value ?? '');
                if (f.type === 'boolean') {
                  const on = val === true || val === 'true';
                  return `<div style="display:flex;justify-content:space-between;align-items:center;"><div><div>${escapeHtml(f.title)}</div><div class="row-sub">${escapeHtml(f.description || '')}</div></div><button class="m3-switch ${on ? 'is-on' : ''}" data-cfg-bool="${escapeAttr(key)}"></button></div>`;
                }
                if (f.type === 'enumeration' && Array.isArray(f.enumOptions)) {
                  return `<div><label class="row-sub">${escapeHtml(f.title)}</label><select data-cfg-key="${escapeAttr(key)}" class="set-select" style="width:100%;margin-top:4px;">${f.enumOptions.map(o => `<option value="${escapeAttr(o.value)}" ${String(val) === String(o.value) ? 'selected' : ''}>${escapeHtml(o.title)}</option>`).join('')}</select></div>`;
                }
                return `<div><label class="row-sub">${escapeHtml(f.title)}</label><input data-cfg-key="${escapeAttr(key)}" type="${f.sensitive ? 'password' : (f.type === 'number' ? 'number' : 'text')}" class="set-input" style="width:100%;margin-top:4px;" value="${escapeAttr(String(val))}" placeholder="${escapeAttr(f.placeholder || f.description || '')}" /></div>`;
              }).join('')}
              ${visibleFields.length > 0 ? `<button class="btn-primary-pill" id="cfg-save" style="flex:0 0 auto;width:100%;height:42px;margin-top:6px;">保存配置</button>` : ''}
            </div>
          </div>
        </div>
      `;
      modalRoot.querySelector('#cfg-close')?.addEventListener('click', () => { modalRoot.innerHTML = ''; });
      modalRoot.querySelector('#cfg-bd')?.addEventListener('click', (e) => { if (e.target.id === 'cfg-bd') modalRoot.innerHTML = ''; });
      modalRoot.querySelectorAll('[data-cfg-bool]').forEach(btn => btn.addEventListener('click', () => {
        const k = btn.dataset.cfgBool;
        current[k] = !(current[k] === true || current[k] === 'true');
        renderForm();
      }));
      modalRoot.querySelectorAll('[data-cfg-key]').forEach(el => el.addEventListener('change', () => {
        current[el.dataset.cfgKey] = el.type === 'number' ? Number(el.value) : el.value;
        if (el.tagName === 'SELECT') renderForm();
      }));
      modalRoot.querySelector('#cfg-save')?.addEventListener('click', async () => {
        modalRoot.querySelectorAll('[data-cfg-key]').forEach(el => {
          current[el.dataset.cfgKey] = el.type === 'number' ? Number(el.value) : el.value;
        });
        await updateJsSourceSettings(src, current);
        if (!src.id.startsWith('builtin_')) await saveSources();
        modalRoot.innerHTML = '';
        showToast('配置已保存');
      });
    };
    renderForm();
  } catch (e) {
    modalRoot.innerHTML = '';
    showToast(`读取配置失败: ${e.message}`);
  }
}

function promptSecondSpacePass(expected) {
  return new Promise((resolve) => {
    const modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return resolve(false);
    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="sp-pass-bd">
        <div class="sheet-card" style="padding:22px;max-width:380px;">
          <div class="sheet-title" style="text-align:left;margin-bottom:12px;">输入第二空间访问密码</div>
          <input id="sp-pass-inp" type="password" class="set-input" style="width:100%;margin-bottom:14px;" placeholder="请输入访问密码" />
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            <button class="btn-tonal-pill" id="sp-pass-cancel" style="height:36px;">取消</button>
            <button class="btn-primary-pill" id="sp-pass-ok" style="flex:0 0 auto;height:36px;padding:0 20px;">确认</button>
          </div>
        </div>
      </div>
    `;
    const inp = modalRoot.querySelector('#sp-pass-inp');
    inp?.focus();
    const finish = (ok) => { modalRoot.innerHTML = ''; resolve(ok); };
    const submit = () => {
      if ((inp?.value || '') === expected) finish(true);
      else showToast('密码错误');
    };
    modalRoot.querySelector('#sp-pass-ok')?.addEventListener('click', submit);
    modalRoot.querySelector('#sp-pass-cancel')?.addEventListener('click', () => finish(false));
    modalRoot.querySelector('#sp-pass-bd')?.addEventListener('click', (e) => { if (e.target.id === 'sp-pass-bd') finish(false); });
    inp?.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  });
}

function tryParseCollection(body) {
  try {
    const obj = JSON.parse(String(body || '').trim());
    const arr = Array.isArray(obj) ? obj : (Array.isArray(obj?.sources) ? obj.sources : (Array.isArray(obj?.items) ? obj.items : null));
    if (!arr || arr.length === 0) return null;
    const valid = arr.filter(x => x && typeof x === 'object' && (x.url || x.code)).slice(0, 100);
    return valid.length > 0 ? valid : null;
  } catch {
    return null;
  }
}

function openCollectionImportModal(items, onDone) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;
  const selected = new Set(items.map((_, i) => i));

  const render = () => {
    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="col-imp-bd">
        <div class="sheet-card">
          <div class="sheet-handle"></div>
          <div class="sheet-head">
            <button class="sheet-done-btn" id="col-imp-all" style="justify-self:start;">${selected.size === items.length ? '全不选' : '全选'}</button>
            <div class="sheet-title">来源合集 (${items.length})</div>
            <button class="sheet-done-btn" id="col-imp-close">取消</button>
          </div>
          <div class="sheet-body">
            <div class="grouped-card" style="max-height:52vh;overflow-y:auto;margin-bottom:14px;">
              ${items.map((it, i) => `
                <div class="grouped-row ${selected.has(i) ? 'is-selected' : ''}" data-col-idx="${i}">
                  <div class="row-main">
                    <div class="row-title">${escapeHtml(it.name || it.title || it.url || `源 ${i + 1}`)}</div>
                    <div class="row-sub">${escapeHtml(it.url || '内联脚本')}</div>
                  </div>
                  <div class="row-trail">${selected.has(i) ? '✓' : ''}</div>
                </div>
              `).join('')}
            </div>
            <button class="btn-primary-pill" id="col-imp-go" style="width:100%;">导入所选 (${selected.size} 项)</button>
          </div>
        </div>
      </div>
    `;
    modalRoot.querySelector('#col-imp-close')?.addEventListener('click', () => { modalRoot.innerHTML = ''; });
    modalRoot.querySelector('#col-imp-all')?.addEventListener('click', () => {
      if (selected.size === items.length) selected.clear();
      else items.forEach((_, i) => selected.add(i));
      render();
    });
    modalRoot.querySelectorAll('[data-col-idx]').forEach(row => row.addEventListener('click', () => {
      const idx = Number(row.dataset.colIdx);
      if (selected.has(idx)) selected.delete(idx); else selected.add(idx);
      render();
    }));
    modalRoot.querySelector('#col-imp-go')?.addEventListener('click', async () => {
      const picks = [...selected].sort((a, b) => a - b).map(i => items[i]);
      if (picks.length === 0) return showToast('请至少选择一项');
      const report = { added: [], updated: [], failed: [] };
      for (let i = 0; i < picks.length; i++) {
        const it = picks[i];
        const label = it.name || it.title || it.url || `第 ${i + 1} 项`;
        showImportProgressModal(i + 1, picks.length, label);
        try {
          let raw = it.code || '';
          if (!raw && it.url) {
            const res = await callHost('http.request', { url: it.url, method: 'GET', proxyUrl: state.settings.httpProxy || undefined });
            if (!res?.ok) throw new Error(`HTTP ${res?.status || 0}`);
            raw = res.body;
          }
          const type = detectImportType(raw, it.url || label);
          if (type === 'js') {
            const info = await inspectAndNormalizeJsSource(raw, label, it.url || '');
            const r = upsertJsSource({ ...info, name: it.name || info.name });
            if (r.action === 'updated') report.updated.push(`${r.name}（覆盖旧源：${r.replacedName}）`);
            else report.added.push(`${r.name}`);
          } else {
            state.sources[type].push({ id: `${type}_${Date.now()}_${i}`, name: label, url: it.url, content: type === 'live' ? raw : undefined, enabled: true });
            report.added.push(`${label} (${type.toUpperCase()})`);
          }
        } catch (e) {
          report.failed.push({ file: label, reason: e.message || '导入失败' });
        }
      }
      invalidateDiscoverCache();
      await saveSources();
      showImportReportModal(report, onDone);
    });
  };
  render();
}

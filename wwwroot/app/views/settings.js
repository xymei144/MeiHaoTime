import { state, BUILD_INFO, THEME_COLORS, saveSettings, saveSources, switchSpace, pushRoute, popRoute } from '../core/state.js';
import { getAllHomeSources, findSourceById, getJsSourceMeta, updateJsSourceSettings, detectImportType, checkSourceHealth, updateRemoteSource, inspectAndNormalizeJsSource, invokeJsLogin } from '../core/source-runtime.js';
import { invalidateDiscoverCache } from './discover.js';
import { parseXtreamUrl } from '../core/m3u.js';
import { getDiagLogs, clearDiagLogs, exportDiagText } from '../core/diagnostics.js';
import { openSourceSheet, renderSourceIconHtml } from './source-sheet.js';
import { callHost, showToast } from '../core/bridge.js';
import { escapeHtml, escapeAttr } from '../components/poster-card.js';
import { attachNavScrollAutoHide } from '../components/bottom-nav.js';
import { badgeBox } from '../components/icons.js';

let settingsFilter = '';

export function renderSettings(root) {
  const homeName = getAllHomeSources().find(s => s.id === state.settings.homeSourceId)?.name || 'TMDB';
  const modeLabel = { dark: '黑暗', light: '明亮', system: '跟随系统' }[state.settings.themeMode] || '黑暗';
  const engineLabel = { web: 'WebView2', mpv: 'MPV', mpv_hw: 'MPV 硬解' }[state.settings.playerEngine] || 'WebView2';

  const groups = [
    {
      label: '通用',
      items: [
        { id: 'appearance', icon: badgeBox('appearance', 'rgba(85,130,210,0.18)', '#79a8ff'), title: '外观与显示', trail: modeLabel, onClick: () => openSub('appearance', '外观与显示') }
      ]
    },
    {
      label: '浏览',
      items: [
        { id: 'home', icon: badgeBox('home', 'rgba(65,165,165,0.18)', '#62d0d0'), title: '首页内容', trail: homeName, onClick: openSourceSheet },
        { id: 'tmdb', icon: badgeBox('grid', 'rgba(85,130,210,0.18)', '#79a8ff'), title: 'TMDB 服务', trail: state.settings.tmdbApiKey ? '已配置' : '', onClick: () => openSub('tmdb', 'TMDB 服务') },
        {
          id: 'second-space',
          icon: badgeBox('lock', 'rgba(205,95,95,0.18)', '#e27b7b'),
          title: state.space === 'second' ? '返回第一空间' : '第二空间',
          trail: state.space === 'second' ? '第一空间' : '进入',
          onClick: async () => {
            const target = state.space === 'second' ? 'primary' : 'second';
            if (target === 'second' && state.settings.secondSpacePass) {
              const ok = await promptSecondSpacePass(state.settings.secondSpacePass);
              if (!ok) return;
            }
            invalidateDiscoverCache();
            await switchSpace(target);
            showToast(target === 'second' ? '已进入第二空间' : '已返回第一空间');
          }
        }
      ]
    },
    {
      label: '内容源',
      items: [
        { id: 'import', icon: badgeBox('plus', 'rgba(72,175,115,0.18)', '#67cf90'), title: '导入内容源', trail: '链接 / 文件', onClick: () => openSub('import', '导入内容源') },
        { id: 'js', icon: badgeBox('code', 'rgba(130,110,210,0.18)', '#a492ff'), title: 'JS 内容源', trail: `${state.sources.js.filter(s => s.category !== 'live').length} 个`, onClick: () => openSub('js', 'JS 内容源') },
        { id: 'vod', icon: badgeBox('layers', 'rgba(130,110,210,0.18)', '#a492ff'), title: 'VOD 内容源', trail: `${state.sources.vod.length} 个`, onClick: () => openSub('vod', 'VOD 内容源') },
        { id: 'live', icon: badgeBox('tv', 'rgba(205,145,65,0.18)', '#e5b15d'), title: '直播源', trail: `${state.sources.live.length + state.sources.js.filter(s => s.category === 'live').length} 个`, onClick: () => openSub('live', '直播源') },
        { id: 'builtin', icon: badgeBox('calendar', 'rgba(195,95,110,0.18)', '#df7d8c'), title: '内置内容', trail: '', onClick: () => openSub('builtin', '内置内容') }
      ]
    },
    {
      label: '播放器',
      items: [
        { id: 'player', icon: badgeBox('play', 'rgba(72,175,115,0.18)', '#67cf90'), title: '播放设置', trail: engineLabel, onClick: () => openSub('player', '播放设置') },
        { id: 'buffer', icon: badgeBox('gauge', 'rgba(205,145,65,0.18)', '#e5b15d'), title: '视频缓冲', trail: `${state.settings.videoBufferMb} MB`, onClick: () => openSub('player', '视频缓冲') },
        { id: 'danmaku', icon: badgeBox('danmaku', 'rgba(130,110,210,0.18)', '#a492ff'), title: '弹幕设置', trail: state.settings.danmakuEnabled ? '已开启' : '未开启', onClick: () => openSub('danmaku', '弹幕设置') }
      ]
    },
    {
      label: '数据',
      items: [
        {
          id: 'history-toggle',
          icon: badgeBox('history', 'rgba(85,130,210,0.18)', '#79a8ff'),
          title: '浏览记录',
          trail: state.settings.historyEnabled ? '已开启' : '已关闭',
          onClick: async () => {
            await saveSettings({ historyEnabled: !state.settings.historyEnabled });
            showToast(state.settings.historyEnabled ? '已开启浏览记录' : '已关闭浏览记录');
          }
        },
        { id: 'api-cache', icon: badgeBox('database', 'rgba(205,145,65,0.18)', '#e5b15d'), title: '接口缓存', trail: `${state.settings.apiCacheMinutes} 分钟`, onClick: () => openSub('cache', '缓存管理') },
        { id: 'img-cache', icon: badgeBox('image', 'rgba(65,165,165,0.18)', '#62d0d0'), title: '图片缓存', trail: `${state.settings.imageCacheMb || 256} MB`, onClick: () => openSub('cache', '缓存管理') },
        { id: 'backup', icon: badgeBox('backup', 'rgba(65,165,165,0.18)', '#62d0d0'), title: '备份与恢复', trail: '', onClick: () => openSub('backup', '备份与恢复') },
        { id: 'diag', icon: badgeBox('info', 'rgba(205,95,95,0.18)', '#e27b7b'), title: '诊断日志', trail: `${getDiagLogs().length} 条`, onClick: () => openSub('diag', '诊断日志') }
      ]
    },
    {
      label: '关于',
      items: [
        { id: 'about', icon: badgeBox('info', 'rgba(65,165,165,0.18)', '#62d0d0'), title: '莓好时光', trail: `${BUILD_INFO.version} (${BUILD_INFO.build})`, onClick: () => showToast(`莓好时光 ${BUILD_INFO.version} (Build ${BUILD_INFO.build})`) }
      ]
    }
  ];

  const q = settingsFilter.trim().toLowerCase();
  const renderedGroups = groups.map(g => {
    const items = q ? g.items.filter(i => i.title.toLowerCase().includes(q)) : g.items;
    if (items.length === 0) return '';
    return `
      <div class="group-label">${g.label}</div>
      <div class="grouped-card">
        ${items.map(item => `
          <div class="grouped-row" data-setting-id="${item.id}">
            ${item.icon}
            <div class="row-main"><div class="row-title">${escapeHtml(item.title)}</div></div>
            <div class="row-trail">${escapeHtml(item.trail)} ›</div>
          </div>
        `).join('')}
      </div>
    `;
  }).join('');

  root.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <div class="page-title-row">
          <h1 class="page-title">设置</h1>
          <span class="page-sub">Build ${BUILD_INFO.build}</span>
        </div>
      </div>

      <div class="search-pill-box" style="margin-bottom:8px;">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input id="settings-search" type="text" placeholder="搜索设置" value="${escapeHtml(settingsFilter)}" />
      </div>

      ${renderedGroups}

      <div style="text-align:center;color:var(--text-muted);font-size:12px;margin-top:26px;">
        莓好时光 v${BUILD_INFO.version} · ${BUILD_INFO.timestamp}
      </div>
    </div>
  `;

  attachNavScrollAutoHide(root);

  const searchInput = root.querySelector('#settings-search');
  searchInput?.addEventListener('input', (e) => {
    settingsFilter = e.target.value;
    renderSettings(root);
    const next = root.querySelector('#settings-search');
    if (next) {
      next.focus();
      next.setSelectionRange(settingsFilter.length, settingsFilter.length);
    }
  });

  const actionMap = new Map();
  groups.forEach(g => g.items.forEach(i => actionMap.set(i.id, i.onClick)));
  root.querySelectorAll('[data-setting-id]').forEach(row => {
    row.addEventListener('click', () => actionMap.get(row.dataset.settingId)?.());
  });
}

function openSub(subId, title) {
  pushRoute({ name: 'settings-sub', params: { subId, title } });
}

export async function renderSettingsSub(root, params) {
  const { subId, title } = params;
  let bodyHtml = '';

  if (subId === 'appearance') {
    bodyHtml = `
      <div class="grouped-card" style="padding:18px;display:flex;flex-direction:column;gap:16px;">
        <div>
          <label class="row-sub">导航布局</label>
          <div style="display:flex;gap:8px;margin-top:8px;">
            ${[['sidebar', 'PC 左侧边栏'], ['bottom', '底部浮栏']].map(([v, l]) =>
              `<button class="chip-btn ${(state.settings.navLayout || 'sidebar') === v ? 'is-active' : ''}" data-nav-layout="${v}">${l}</button>`
            ).join('')}
          </div>
        </div>
        <div>
          <label class="row-sub">视觉风格</label>
          <div style="display:flex;gap:8px;margin-top:8px;">
            ${[['glass', '深色毛玻璃'], ['pure', '纯净暗黑']].map(([v, l]) =>
              `<button class="chip-btn ${(state.settings.uiStyle || 'glass') === v ? 'is-active' : ''}" data-ui-style="${v}">${l}</button>`
            ).join('')}
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div>
            <div class="row-title">第二空间访问密码</div>
            <div class="row-sub">${state.settings.secondSpacePass ? '已开启密码保护' : '未设置密码'}</div>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn-tonal-pill" id="btn-set-space-pass" style="height:32px;font-size:12px;">${state.settings.secondSpacePass ? '修改密码' : '设置密码'}</button>
            ${state.settings.secondSpacePass ? `<button class="btn-tonal-pill" id="btn-clr-space-pass" style="height:32px;font-size:12px;color:var(--accent-danger);">关闭</button>` : ''}
          </div>
        </div>
        <div>
          <label class="row-sub">外观模式</label>
          <div style="display:flex;gap:8px;margin-top:8px;">
            ${[['dark', '黑暗'], ['light', '明亮'], ['system', '跟随系统']].map(([v, l]) =>
              `<button class="chip-btn ${state.settings.themeMode === v ? 'is-active' : ''}" data-theme-mode="${v}">${l}</button>`
            ).join('')}
          </div>
        </div>
        <div>
          <label class="row-sub">界面主题色</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
            ${Object.entries(THEME_COLORS).map(([k, info]) =>
              `<button class="chip-btn ${state.settings.themeColor === k ? 'is-active' : ''}" data-theme-color="${k}">${info.label}</button>`
            ).join('')}
          </div>
        </div>
        <div>
          <label class="row-sub">海报密度</label>
          <div style="display:flex;gap:8px;margin-top:8px;">
            ${[[3, '3 列 · 标准'], [4, '4 列 · 紧凑'], [5, '5 列 · 密集']].map(([v, l]) =>
              `<button class="chip-btn ${Number(state.settings.posterDensity) === v ? 'is-active' : ''}" data-density="${v}">${l}</button>`
            ).join('')}
          </div>
        </div>
        <div>
          <label class="row-sub">默认打开窗口大小</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
            ${[
              ['auto', '自适应大屏 (92%)'],
              ['remember', '记住上次大小'],
              ['maximized', '启动最大化'],
              ['1280x760', '1280 × 760'],
              ['1440x860', '1440 × 860'],
              ['1600x960', '1600 × 960'],
              ['1920x1080', '1920 × 1080']
            ].map(([k, l]) => {
              const mode = state.settings.windowSizeMode || 'auto';
              const curW = Number(state.settings.windowCustomWidth || 1440);
              const curH = Number(state.settings.windowCustomHeight || 860);
              const active = k.includes('x')
                ? (mode === 'custom' && `${curW}x${curH}` === k)
                : mode === k;
              return `<button class="chip-btn ${active ? 'is-active' : ''}" data-win-preset="${k}">${l}</button>`;
            }).join('')}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;">
            <input id="win-custom-w" type="number" min="760" max="3840" value="${Number(state.settings.windowCustomWidth || 1440)}" class="search-pill-box" style="width:108px;height:34px;padding:0 12px;" placeholder="宽" />
            <span style="color:var(--text-secondary);font-size:13px;">×</span>
            <input id="win-custom-h" type="number" min="520" max="2160" value="${Number(state.settings.windowCustomHeight || 860)}" class="search-pill-box" style="width:108px;height:34px;padding:0 12px;" placeholder="高" />
            <button class="btn-tonal-pill" id="btn-win-custom-apply" style="height:34px;font-size:12px;">应用并保存</button>
            <button class="chip-btn" id="btn-win-use-cur" style="height:34px;">使用当前窗口</button>
          </div>
          <div class="row-sub" style="margin-top:6px;">
            当前：${
              state.settings.windowSizeMode === 'maximized' ? '启动最大化'
                : state.settings.windowSizeMode === 'remember' ? '记住上次关闭时的尺寸'
                : state.settings.windowSizeMode === 'custom' ? `自定义 ${Number(state.settings.windowCustomWidth || 1440)} × ${Number(state.settings.windowCustomHeight || 860)}`
                : '自适应屏幕工作区 92%'
            }（最小 760 × 520，超出屏幕时自动适配）
          </div>
        </div>
      </div>
    `;
  } else if (subId === 'player') {
    bodyHtml = `
      <div class="grouped-card" style="padding:18px;display:flex;flex-direction:column;gap:14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <div><div class="row-title">自动播放下一集</div><div class="row-sub">临近结尾或播完自动切换</div></div>
          <button class="m3-switch ${state.settings.autoNext ? 'is-on' : ''}" id="sw-autonext"></button>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <div><div class="row-title">记住播放进度</div><div class="row-sub">自动续播上次观看位置</div></div>
          <button class="m3-switch ${state.settings.rememberProgress ? 'is-on' : ''}" id="sw-remprog"></button>
        </div>
        <div>
          <label class="row-sub">默认播放引擎</label>
          <select id="pl-eng" class="search-pill-box" style="width:100%;margin-top:6px;color:var(--text-primary);background:var(--bg-surface-2);">
            <option value="web" ${state.settings.playerEngine === 'web' ? 'selected' : ''}>WebView2（内置 HLS）</option>
            <option value="mpv" ${state.settings.playerEngine === 'mpv' ? 'selected' : ''}>MPV（需 libmpv-2.dll）</option>
            <option value="mpv_hw" ${state.settings.playerEngine === 'mpv_hw' ? 'selected' : ''}>MPV 零拷贝硬解（4K 推荐）</option>
          </select>
        </div>
        <div>
          <label class="row-sub">默认画面比例</label>
          <select id="pl-aspect" class="search-pill-box" style="width:100%;margin-top:6px;color:var(--text-primary);background:var(--bg-surface-2);">
            <option value="fit" ${state.settings.aspectMode === 'fit' ? 'selected' : ''}>适应</option>
            <option value="crop" ${state.settings.aspectMode === 'crop' ? 'selected' : ''}>裁切</option>
            <option value="stretch" ${state.settings.aspectMode === 'stretch' ? 'selected' : ''}>拉伸</option>
            <option value="pan" ${state.settings.aspectMode === 'pan' ? 'selected' : ''}>全景</option>
          </select>
        </div>
        <div>
          <label class="row-sub">去插播广告（HLS 过滤）</label>
          <select id="pl-adfilter" class="search-pill-box" style="width:100%;margin-top:6px;color:var(--text-primary);background:var(--bg-surface-2);">
            <option value="off" ${state.settings.adFilterScope === 'off' ? 'selected' : ''}>已关闭</option>
            <option value="vod" ${state.settings.adFilterScope === 'vod' ? 'selected' : ''}>仅 VOD 源</option>
            <option value="all" ${state.settings.adFilterScope === 'all' ? 'selected' : ''}>全部点播源（VOD + JS）</option>
          </select>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <div>
            <label class="row-sub">片头跳过 (0-1800秒)</label>
            <input id="pl-skip-intro" type="number" min="0" max="1800" class="search-pill-box" style="width:100%;margin-top:6px;color:var(--text-primary);" value="${state.settings.skipIntroSec || 0}" />
          </div>
          <div>
            <label class="row-sub">片尾跳过 (0-1800秒)</label>
            <input id="pl-skip-outro" type="number" min="0" max="1800" class="search-pill-box" style="width:100%;margin-top:6px;color:var(--text-primary);" value="${state.settings.skipOutroSec || 0}" />
          </div>
        </div>
        <div>
          <label class="row-sub">并发下载线程数</label>
          <select id="dl-conc" class="search-pill-box" style="width:100%;margin-top:6px;color:var(--text-primary);background:var(--bg-surface-2);">
            <option value="2" ${Number(state.settings.downloadConcurrency) === 2 ? 'selected' : ''}>2 路（省流稳定）</option>
            <option value="4" ${Number(state.settings.downloadConcurrency || 4) === 4 ? 'selected' : ''}>4 路（推荐）</option>
            <option value="6" ${Number(state.settings.downloadConcurrency) === 6 ? 'selected' : ''}>6 路（高速）</option>
          </select>
        </div>
        <button class="btn-primary-pill" id="save-player-btn">保存播放设置</button>
      </div>
    `;
  } else if (subId === 'builtin') {
    const zxOn = state.sources.builtinEnabled?.zhuixin !== false;
    const podOn = state.sources.builtinEnabled?.podcasts !== false;
    const radOn = state.sources.builtinEnabled?.radio !== false;
    bodyHtml = `
      <div class="grouped-card">
        <div class="grouped-row">
          <div class="row-main"><div class="row-title">追新</div><div class="row-sub">发现页显示影视与新番追新日历</div></div>
          <button class="m3-switch ${zxOn ? 'is-on' : ''}" id="sw-zx"></button>
        </div>
        <div class="grouped-row">
          <div class="row-main"><div class="row-title">播客</div><div class="row-sub">开启后在发现页浏览并收听播客</div></div>
          <div style="display:flex;align-items:center;gap:12px;">
            <button class="btn-tonal-pill" data-cfg-src="builtin_podcasts" style="height:32px;padding:0 12px;">配置</button>
            <button class="m3-switch ${podOn ? 'is-on' : ''}" id="sw-pod"></button>
          </div>
        </div>
        <div class="grouped-row">
          <div class="row-main"><div class="row-title">电台</div><div class="row-sub">开启后在发现页浏览并收听电台</div></div>
          <div style="display:flex;align-items:center;gap:12px;">
            <button class="btn-tonal-pill" data-cfg-src="builtin_radio" style="height:32px;padding:0 12px;">配置</button>
            <button class="m3-switch ${radOn ? 'is-on' : ''}" id="sw-rad"></button>
          </div>
        </div>
      </div>
    `;
  } else if (subId === 'danmaku') {
    bodyHtml = `
      <div class="grouped-card">
        <div class="grouped-row">
          <div class="row-main"><div class="row-title">弹幕开关</div><div class="row-sub">与播放器同步，记住最后一次设置</div></div>
          <button class="m3-switch ${state.settings.danmakuEnabled ? 'is-on' : ''}" id="sw-danmaku"></button>
        </div>
        <div style="padding:16px;display:flex;flex-direction:column;gap:12px;">
          <label class="row-sub">弹弹play 兼容服务地址</label>
          <input id="dm-api" class="search-pill-box" style="color:var(--text-primary);" value="${escapeHtml(state.settings.danmakuApi || '')}" placeholder="粘贴弹弹play兼容服务地址" />
          <label class="row-sub">关键词屏蔽（逗号分隔，如：剧透,广告）</label>
          <input id="dm-block" class="search-pill-box" style="color:var(--text-primary);" value="${escapeHtml(state.settings.danmakuBlockKeywords || '')}" placeholder="剧透,广告" />
          <label class="row-sub">字号</label>
          <div style="display:flex;gap:8px;">
            ${[[16, '小 · 16 sp'], [20, '中 · 20 sp'], [24, '大 · 24 sp']].map(([v, l]) =>
              `<button class="chip-btn ${Number(state.settings.danmakuFontSize || 20) === v ? 'is-active' : ''}" data-dm-size="${v}">${l}</button>`
            ).join('')}
          </div>
          <label class="row-sub">密度</label>
          <div style="display:flex;gap:8px;">
            ${[[3, '稀疏 · 3 行'], [6, '适中 · 6 行'], [10, '密集 · 10 行']].map(([v, l]) =>
              `<button class="chip-btn ${Number(state.settings.danmakuDensity || 6) === v ? 'is-active' : ''}" data-dm-dens="${v}">${l}</button>`
            ).join('')}
          </div>
          <label class="row-sub">显示区域</label>
          <div style="display:flex;gap:8px;">
            ${[[25, '1/4屏'], [50, '半屏'], [75, '3/4屏'], [100, '全屏']].map(([v, l]) =>
              `<button class="chip-btn ${Number(state.settings.danmakuArea || 50) === v ? 'is-active' : ''}" data-dm-area="${v}">${l}</button>`
            ).join('')}
          </div>
          <label class="row-sub">弹幕透明度：${state.settings.danmakuOpacity || 85}%</label>
          <input id="dm-opacity" type="range" min="20" max="100" value="${state.settings.danmakuOpacity || 85}" />
          <button class="btn-primary-pill" id="save-dm-btn">保存弹幕配置</button>
        </div>
      </div>
    `;
  } else if (subId === 'import') {
    bodyHtml = `
      <div class="grouped-card" style="padding:18px;display:flex;flex-direction:column;gap:12px;">
        <div style="font-size:14px;font-weight:600;">链接或本地文件导入 · 自动识别 JS / VOD / M3U / TXT / Xtream</div>
        <input id="imp-name" class="search-pill-box" style="width:100%;color:var(--text-primary);" placeholder="名称（可选）" />
        <input id="imp-url" class="search-pill-box" style="width:100%;color:var(--text-primary);" placeholder="粘贴内容源链接（含 get.php Xtream 链接）" />
        <div style="display:flex;gap:10px;">
          <button class="btn-primary-pill" id="imp-url-btn">连接并导入</button>
          <button class="btn-tonal-pill" id="imp-file-btn">从设备导入文件</button>
        </div>
      </div>
    `;
  } else if (subId === 'js' || subId === 'vod' || subId === 'live') {
    const entries = subId === 'js'
      ? (state.sources.js || []).filter(s => s.category !== 'live').map(s => ({ bucket: 'js', src: s }))
      : subId === 'vod'
        ? (state.sources.vod || []).map(s => ({ bucket: 'vod', src: s }))
        : [
            ...(state.sources.js || []).filter(s => s.category === 'live').map(s => ({ bucket: 'js', src: s })),
            ...(state.sources.live || []).map(s => ({ bucket: 'live', src: s }))
          ];
    const targetLabel = state.space === 'primary' ? '移至第二空间' : '移至第一空间';
    bodyHtml = `
      ${entries.length > 0 ? `
        <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
          ${subId === 'js' ? `<button class="btn-tonal-pill" id="src-normalize-all" style="height:34px;">整理去重</button>` : ''}
          ${subId !== 'live' ? `<button class="btn-tonal-pill" id="src-health-all" style="height:34px;">源健康体检</button>` : ''}
          <button class="btn-tonal-pill" id="src-update-all" style="height:34px;">一键更新远程源</button>
          ${subId !== 'live' ? `<button class="btn-tonal-pill" id="src-disable-bad" style="height:34px;">一键停用异常源</button>` : ''}
        </div>
      ` : ''}
      ${entries.length > 0
        ? `<div class="grouped-card">${entries.map(({ bucket, src: s }) => {
            const on = s.enabled !== false;
            const isBlurred = Array.isArray(state.settings.blurSourceIds) && state.settings.blurSourceIds.includes(s.id);
            const hasLogin = !!(bucket === 'js' && s.code && /\blogin\s*\(/i.test(s.code));
            const checkInfo = s.lastCheck ? (s.lastCheck.ok ? ` · 可用 ${s.lastCheck.ms}ms` : ` · 异常`) : '';
            const iconHtml = renderSourceIconHtml({ id: s.id, icon: s.customIcon || s.icon || '' }, 34);
            return `
              <div class="grouped-row">
                <div class="row-icon-box">${iconHtml}</div>
                <div class="row-main">
                  <div class="row-title">${escapeHtml(s.customName || s.name)}</div>
                  <div class="row-sub">${escapeHtml((s.url || (bucket === 'js' && subId === 'live' ? '直播脚本' : '本地导入')) + checkInfo)}</div>
                </div>
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                  ${hasLogin ? `<button class="btn-tonal-pill" data-login-src="${escapeHtml(s.id)}" style="height:30px;padding:0 10px;font-size:12px;">登录</button>` : ''}
                  ${bucket === 'js' ? `<button class="btn-tonal-pill" data-cfg-src="${escapeHtml(s.id)}" style="height:30px;padding:0 10px;font-size:12px;">配置</button>` : ''}
                  <button class="btn-tonal-pill ${isBlurred ? 'is-active' : ''}" data-blur-src="${escapeHtml(s.id)}" style="height:30px;padding:0 10px;font-size:12px;${isBlurred ? 'background:var(--accent-tint);color:var(--accent-primary);' : ''}">${isBlurred ? '已模糊' : '模糊'}</button>
                  ${bucket === 'js' ? `<button class="btn-tonal-pill" data-clrcache-src="${escapeHtml(s.id)}" style="height:30px;padding:0 10px;font-size:12px;">清数据</button>` : ''}
                  ${s.url ? `<button class="btn-tonal-pill" data-upd-bucket="${bucket}" data-upd-id="${escapeHtml(s.id)}" style="height:30px;padding:0 10px;font-size:12px;">更新</button>` : ''}
                  <button class="btn-tonal-pill" data-ren-bucket="${bucket}" data-ren-id="${escapeHtml(s.id)}" style="height:30px;padding:0 10px;font-size:12px;">改名</button>
                  <button class="btn-tonal-pill" data-move-bucket="${bucket}" data-move-id="${escapeHtml(s.id)}" style="height:30px;padding:0 10px;font-size:12px;">${targetLabel}</button>
                  <button class="m3-switch ${on ? 'is-on' : ''}" data-tog-bucket="${bucket}" data-tog-id="${escapeHtml(s.id)}" style="transform:scale(0.82);"></button>
                  <button class="btn-tonal-pill" data-del-bucket="${bucket}" data-del-id="${escapeHtml(s.id)}" style="height:30px;padding:0 10px;font-size:12px;color:var(--accent-danger);">删除</button>
                </div>
              </div>
            `;
          }).join('')}</div>`
        : `<div class="empty-state"><div class="empty-title">暂无${escapeHtml(title)}</div><div class="empty-sub">可在「导入内容源」中添加链接或本地文件</div></div>`}
    `;
  } else if (subId === 'tmdb') {
    bodyHtml = `
      <div class="grouped-card" style="padding:18px;display:flex;flex-direction:column;gap:12px;">
        <label class="row-sub">API Key（可选，留空使用内置网关）</label>
        <input id="tmdb-key" class="search-pill-box" style="color:var(--text-primary);" value="${escapeHtml(state.settings.tmdbApiKey)}" placeholder="可选：填入个人 TMDB v3 Key" />
        <label class="row-sub">TMDB 服务地址（可选）</label>
        <input id="tmdb-proxy" class="search-pill-box" style="color:var(--text-primary);" value="${escapeHtml(state.settings.tmdbProxy)}" placeholder="https://recommend.feifeiduck.com/tmdb" />
        <label class="row-sub">海报镜像地址（国内访问慢可替换）</label>
        <input id="tmdb-mirror" class="search-pill-box" style="color:var(--text-primary);" value="${escapeHtml(state.settings.tmdbPosterMirror || '')}" placeholder="例如 https://image.tmdb.org/t/p" />
        <label class="row-sub">全局默认 EPG（XMLTV 地址）</label>
        <input id="global-epg" class="search-pill-box" style="color:var(--text-primary);" value="${escapeHtml(state.settings.globalEpgUrl || '')}" placeholder="https://.../epg.xml（留空关闭）" />
        <label class="row-sub">HTTP 代理地址（可选）</label>
        <input id="http-proxy" class="search-pill-box" style="color:var(--text-primary);" value="${escapeHtml(state.settings.httpProxy)}" placeholder="http://127.0.0.1:7890" />
        <button class="btn-primary-pill" id="save-tmdb-btn">保存设置</button>
      </div>
    `;
  } else if (subId === 'cache') {
    const usage = await callHost('cache.getUsage').catch(() => ({ usedMb: 0 }));
    bodyHtml = `
      <div class="grouped-card">
        <div class="grouped-row" id="clr-api-cache">
          <div class="row-main"><div class="row-title">清除接口缓存</div><div class="row-sub">当前时效：${state.settings.apiCacheMinutes} 分钟</div></div>
          <div class="row-trail">清理 ›</div>
        </div>
        <div class="grouped-row" id="clr-img-cache">
          <div class="row-main"><div class="row-title">清除图片缓存</div><div class="row-sub">磁盘已用 ${usage?.usedMb ?? 0} MB</div></div>
          <div class="row-trail">清理 ›</div>
        </div>
      </div>
    `;
  } else if (subId === 'backup') {
    bodyHtml = `
      <div class="grouped-card">
        <div class="grouped-row" id="bk-export">
          <div class="row-main"><div class="row-title">导出备份</div><div class="row-sub">导出当前空间设置、内容源、收藏与记录</div></div>
          <div class="row-trail">导出 ›</div>
        </div>
        <div class="grouped-row" id="bk-merge">
          <div class="row-main"><div class="row-title">合并恢复</div><div class="row-sub">仅补充缺失项，保留已有数据</div></div>
          <div class="row-trail">导入 ›</div>
        </div>
        <div class="grouped-row" id="bk-import">
          <div class="row-main"><div class="row-title">覆盖恢复</div><div class="row-sub">导入备份覆盖当前空间数据</div></div>
          <div class="row-trail">恢复 ›</div>
        </div>
        <div class="grouped-row" id="bk-dldir">
          <div class="row-main"><div class="row-title">下载保存目录</div><div class="row-sub">${escapeHtml(state.hostPaths.downloadDir)}</div></div>
          <div class="row-trail">更改 ›</div>
        </div>
      </div>
    `;
  } else if (subId === 'diag') {
    const logs = getDiagLogs();
    bodyHtml = `
      <div style="display:flex;gap:8px;margin-bottom:14px;">
        <button class="btn-tonal-pill" id="diag-copy" style="height:34px;">复制诊断</button>
        <button class="btn-tonal-pill" id="diag-clear" style="height:34px;">清空日志</button>
      </div>
      <div class="grouped-card" style="padding:14px;max-height:60vh;overflow-y:auto;font-family:monospace;font-size:12px;">
        ${logs.length === 0 ? '<div style="color:var(--text-secondary);">暂无诊断记录</div>' : logs.map(l =>
          `<div style="padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.05);">[${escapeHtml(l.ts)}] [${escapeHtml(l.level)}] [${escapeHtml(l.tag)}] ${escapeHtml(l.message)}</div>`
        ).join('')}
      </div>
    `;
  }

  root.innerHTML = `
    <div class="page-shell">
      <div class="page-header">
        <div class="page-title-row">
          <button class="circle-icon-btn" id="sub-back" aria-label="返回">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <h1 class="page-title" style="font-size:20px;">${escapeHtml(title)}</h1>
        </div>
      </div>
      ${bodyHtml}
    </div>
  `;

  root.querySelector('#sub-back')?.addEventListener('click', () => popRoute());
  root.querySelectorAll('[data-nav-layout]').forEach(b => b.addEventListener('click', async () => { await saveSettings({ navLayout: b.dataset.navLayout }); renderSettingsSub(root, params); }));
  root.querySelectorAll('[data-ui-style]').forEach(b => b.addEventListener('click', async () => { await saveSettings({ uiStyle: b.dataset.uiStyle }); renderSettingsSub(root, params); }));
  root.querySelector('#btn-set-space-pass')?.addEventListener('click', async () => {
    const p1 = window.prompt('请输入新密码（留空取消）');
    if (!p1) return;
    const p2 = window.prompt('请再次输入新密码确认');
    if (p1 !== p2) return showToast('两次密码不一致');
    await saveSettings({ secondSpacePass: p1 });
    showToast('已设置第二空间密码');
    renderSettingsSub(root, params);
  });
  root.querySelector('#btn-clr-space-pass')?.addEventListener('click', async () => {
    await saveSettings({ secondSpacePass: '' });
    showToast('已关闭第二空间密码');
    renderSettingsSub(root, params);
  });
  root.querySelectorAll('[data-theme-mode]').forEach(b => b.addEventListener('click', async () => { await saveSettings({ themeMode: b.dataset.themeMode }); renderSettingsSub(root, params); }));
  root.querySelectorAll('[data-theme-color]').forEach(b => b.addEventListener('click', async () => { await saveSettings({ themeColor: b.dataset.themeColor }); renderSettingsSub(root, params); }));
  root.querySelectorAll('[data-density]').forEach(b => b.addEventListener('click', async () => { await saveSettings({ posterDensity: Number(b.dataset.density) }); renderSettingsSub(root, params); }));
  root.querySelectorAll('[data-win-preset]').forEach(b => b.addEventListener('click', async () => {
    const key = b.dataset.winPreset;
    let mode = key;
    let width = Number(state.settings.windowCustomWidth || 1440);
    let height = Number(state.settings.windowCustomHeight || 860);
    if (key.includes('x')) {
      const [w, h] = key.split('x').map(Number);
      mode = 'custom';
      width = w;
      height = h;
    }
    await saveSettings({ windowSizeMode: mode, windowCustomWidth: width, windowCustomHeight: height });
    await callHost('window.setDefaultSize', { mode, width, height, applyNow: true }).catch(() => {});
    showToast(`默认窗口大小已设为：${b.textContent}`);
    renderSettingsSub(root, params);
  }));
  root.querySelector('#btn-win-custom-apply')?.addEventListener('click', async () => {
    const w = Math.max(760, Math.min(3840, Math.round(Number(root.querySelector('#win-custom-w')?.value || 1440))));
    const h = Math.max(520, Math.min(2160, Math.round(Number(root.querySelector('#win-custom-h')?.value || 860))));
    await saveSettings({ windowSizeMode: 'custom', windowCustomWidth: w, windowCustomHeight: h });
    await callHost('window.setDefaultSize', { mode: 'custom', width: w, height: h, applyNow: true }).catch(() => {});
    showToast(`已应用自定义默认窗口：${w} × ${h}`);
    renderSettingsSub(root, params);
  });
  root.querySelector('#btn-win-use-cur')?.addEventListener('click', async () => {
    try {
      const st = await callHost('window.getState');
      const w = Math.max(760, Number(st?.width || 1440));
      const h = Math.max(520, Number(st?.height || 860));
      await saveSettings({ windowSizeMode: 'custom', windowCustomWidth: w, windowCustomHeight: h });
      await callHost('window.setDefaultSize', { mode: 'custom', width: w, height: h, applyNow: false }).catch(() => {});
      showToast(`已将当前窗口尺寸 (${w} × ${h}) 设为默认`);
      renderSettingsSub(root, params);
    } catch { }
  });

  root.querySelector('#sw-autonext')?.addEventListener('click', async () => { await saveSettings({ autoNext: !state.settings.autoNext }); renderSettingsSub(root, params); });
  root.querySelector('#sw-remprog')?.addEventListener('click', async () => { await saveSettings({ rememberProgress: !state.settings.rememberProgress }); renderSettingsSub(root, params); });
  root.querySelector('#save-player-btn')?.addEventListener('click', async () => {
    await saveSettings({
      playerEngine: root.querySelector('#pl-eng').value,
      aspectMode: root.querySelector('#pl-aspect').value,
      adFilterScope: root.querySelector('#pl-adfilter').value,
      skipIntroSec: Number(root.querySelector('#pl-skip-intro').value || 0),
      skipOutroSec: Number(root.querySelector('#pl-skip-outro').value || 0),
      downloadConcurrency: Number(root.querySelector('#dl-conc').value || 4)
    });
    showToast('已保存播放设置');
  });

  root.querySelector('#sw-zx')?.addEventListener('click', async () => {
    state.sources.builtinEnabled = state.sources.builtinEnabled || {};
    state.sources.builtinEnabled.zhuixin = state.sources.builtinEnabled.zhuixin === false;
    await saveSources();
    renderSettingsSub(root, params);
  });
  root.querySelector('#sw-pod')?.addEventListener('click', async () => {
    state.sources.builtinEnabled = state.sources.builtinEnabled || {};
    state.sources.builtinEnabled.podcasts = state.sources.builtinEnabled.podcasts === false;
    await saveSources();
    renderSettingsSub(root, params);
  });
  root.querySelector('#sw-rad')?.addEventListener('click', async () => {
    state.sources.builtinEnabled = state.sources.builtinEnabled || {};
    state.sources.builtinEnabled.radio = state.sources.builtinEnabled.radio === false;
    await saveSources();
    renderSettingsSub(root, params);
  });

  root.querySelector('#sw-danmaku')?.addEventListener('click', async () => { await saveSettings({ danmakuEnabled: !state.settings.danmakuEnabled }); renderSettingsSub(root, params); });
  root.querySelectorAll('[data-dm-size]').forEach(b => b.addEventListener('click', async () => { await saveSettings({ danmakuFontSize: Number(b.dataset.dmSize) }); renderSettingsSub(root, params); }));
  root.querySelectorAll('[data-dm-dens]').forEach(b => b.addEventListener('click', async () => { await saveSettings({ danmakuDensity: Number(b.dataset.dmDens) }); renderSettingsSub(root, params); }));
  root.querySelectorAll('[data-dm-area]').forEach(b => b.addEventListener('click', async () => { await saveSettings({ danmakuArea: Number(b.dataset.dmArea) }); renderSettingsSub(root, params); }));
  root.querySelector('#save-dm-btn')?.addEventListener('click', async () => {
    await saveSettings({
      danmakuApi: root.querySelector('#dm-api').value.trim(),
      danmakuBlockKeywords: root.querySelector('#dm-block').value.trim(),
      danmakuOpacity: Number(root.querySelector('#dm-opacity').value)
    });
    showToast('已保存弹幕配置');
  });

  root.querySelector('#imp-url-btn')?.addEventListener('click', async () => {
    const url = root.querySelector('#imp-url').value.trim();
    const customName = root.querySelector('#imp-name').value.trim();
    if (!url) return showToast('请输入链接');
    const report = { added: [], updated: [], failed: [] };
    showImportProgressModal(1, 1, url);
    try {
      const detected = detectImportType('', url);
      if (detected === 'xtream') {
        const xtream = parseXtreamUrl(url);
        const name = customName || new URL(url).host;
        state.sources.live.push({ id: `live_${Date.now()}`, name, url, xtream, enabled: true });
        report.added.push(`${name} (Xtream)`);
      } else {
        const res = await callHost('http.request', { url, method: 'GET', proxyUrl: state.settings.httpProxy || undefined });
        if (!res?.ok) throw new Error(`HTTP ${res?.status || 0}`);
        const collectionItems = tryParseCollection(res.body);
        if (collectionItems) {
          document.getElementById('modal-root').innerHTML = '';
          openCollectionImportModal(collectionItems, () => popRoute());
          return;
        }
        const type = detectImportType(res.body, url);
        const extRe = new RegExp('\\.(?:' + ['we', 'box'].join('') + '\\.)?(?:enc|js|m3u8?|txt)$', 'i');
        const fallbackName = customName || url.split('/').pop()?.split('?')[0]?.replace(extRe, '') || '未命名源';
        if (type === 'js') {
          const info = await inspectAndNormalizeJsSource(res.body, fallbackName, url);
          const r = upsertJsSource({ ...info, name: customName || info.name });
          if (r.action === 'updated') report.updated.push(`${r.name}（覆盖旧源：${r.replacedName}）`);
          else report.added.push(`${r.name} (${info.category === 'live' ? '直播脚本' : 'JS'})`);
        } else {
          const existing = state.sources[type].find(s => s.url === url || s.name === fallbackName);
          if (existing) {
            existing.content = type === 'live' ? res.body : existing.content;
            existing.enabled = true;
            report.updated.push(`${fallbackName} (${type.toUpperCase()})`);
          } else {
            state.sources[type].push({ id: `${type}_${Date.now()}`, name: fallbackName, url, content: type === 'live' ? res.body : undefined, enabled: true });
            report.added.push(`${fallbackName} (${type.toUpperCase()})`);
          }
        }
      }
      invalidateDiscoverCache();
      await saveSources();
    } catch (e) {
      report.failed.push({ file: url, reason: e.message || '请求或解析失败' });
    }
    showImportReportModal(report, () => popRoute());
  });

  root.querySelector('#imp-file-btn')?.addEventListener('click', async () => {
    const files = await callHost('dialog.openFile', { filter: '脚本 / M3U / TXT|*.js;*.enc;*.m3u;*.m3u8;*.txt|All Files|*.*', multi: true });
    if (!files || files.length === 0) return;
    const report = { added: [], updated: [], failed: [] };
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      showImportProgressModal(i + 1, files.length, f.name);
      try {
        const type = detectImportType(f.content, f.name);
        const extRe = new RegExp('\\.(?:' + ['we', 'box'].join('') + '\\.)?(?:enc|js|m3u8?|txt)$', 'i');
        const cleanName = f.name.replace(extRe, '');
        if (type === 'js') {
          const info = await inspectAndNormalizeJsSource(f.content, cleanName);
          const r = upsertJsSource(info);
          if (r.action === 'updated') report.updated.push(`${r.name}（${f.name} 覆盖同 ID 源：${r.replacedName}）`);
          else report.added.push(`${r.name} (${info.category === 'live' ? '直播脚本' : 'JS'})`);
        } else {
          const existing = state.sources[type].find(s => s.name === cleanName);
          if (existing) {
            existing.content = f.content;
            existing.enabled = true;
            report.updated.push(`${cleanName} (${f.name})`);
          } else {
            state.sources[type].push({
              id: `${type}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              name: cleanName,
              content: f.content,
              enabled: true
            });
            report.added.push(`${cleanName} (${type.toUpperCase()})`);
          }
        }
      } catch (e) {
        report.failed.push({ file: f.name, reason: e.message || '格式错误或解密失败' });
      }
    }
    invalidateDiscoverCache();
    await saveSources();
    showImportReportModal(report, () => {
      if (report.added.length > 0 || report.updated.length > 0) popRoute();
    });
  });

  root.querySelector('#src-normalize-all')?.addEventListener('click', async () => {
    showToast('正在整理加密源并去重...');
    const deduped = [];
    const seen = new Set();
    for (const s of state.sources.js) {
      let item = { ...s };
      if (item.code && (!item.scriptId || item.name.endsWith('.enc') || !item.icon)) {
        try {
          const extRe = new RegExp('\\.(?:' + ['we', 'box'].join('') + '\\.)?(?:enc|js)$', 'i');
          const info = await inspectAndNormalizeJsSource(item.code, item.name.replace(extRe, ''), item.url);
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
    renderSettingsSub(root, params);
  });

  root.querySelector('#src-health-all')?.addEventListener('click', async () => {
    showToast(`正在并发体检 ${state.sources[subId].length} 个源...`);
    await Promise.all(state.sources[subId].map(s => checkSourceHealth(subId, s)));
    await saveSources();
    renderSettingsSub(root, params);
  });
  root.querySelector('#src-update-all')?.addEventListener('click', async () => {
    const remotes = state.sources[subId].filter(s => s.url);
    if (remotes.length === 0) return showToast('没有可更新的远程源');
    let ok = 0;
    for (const s of remotes) {
      try { await updateRemoteSource(subId, s); ok++; } catch { }
    }
    await saveSources();
    showToast(`已更新 ${ok}/${remotes.length} 个源`);
    renderSettingsSub(root, params);
  });
  root.querySelector('#src-disable-bad')?.addEventListener('click', async () => {
    let n = 0;
    for (const s of state.sources[subId]) {
      if (s.lastCheck && !s.lastCheck.ok && s.enabled !== false) { s.enabled = false; n++; }
    }
    await saveSources();
    showToast(`已停用 ${n} 个异常源`);
    renderSettingsSub(root, params);
  });

  const findSrc = (bucket, id) => (state.sources[bucket] || []).find(x => x.id === id);

  root.querySelectorAll('[data-cfg-src]').forEach(b => b.addEventListener('click', () => openSourceConfigModal(b.dataset.cfgSrc)));
  root.querySelectorAll('[data-login-src]').forEach(b => b.addEventListener('click', async () => {
    const s = findSrc('js', b.dataset.loginSrc);
    if (!s) return;
    try {
      showToast('正在打开登录...');
      const r = await invokeJsLogin(s);
      showToast(r?.account ? `已登录：${r.account}` : '登录完成');
    } catch (e) { showToast(`登录失败：${e.message}`); }
  }));
  root.querySelectorAll('[data-blur-src]').forEach(b => b.addEventListener('click', async () => {
    const id = b.dataset.blurSrc;
    const cur = new Set(state.settings.blurSourceIds || []);
    if (cur.has(id)) cur.delete(id); else cur.add(id);
    await saveSettings({ blurSourceIds: [...cur] });
    renderSettingsSub(root, params);
  }));
  root.querySelectorAll('[data-clrcache-src]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.clrcacheSrc;
    const prefix = `wb_ss_${id}_`;
    let n = 0;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) { localStorage.removeItem(k); n++; }
    }
    showToast(`已清理该源 ${n} 项本地会话/缓存数据`);
  }));
  root.querySelectorAll('[data-tog-id]').forEach(b => b.addEventListener('click', async () => {
    const s = findSrc(b.dataset.togBucket, b.dataset.togId);
    if (s) { s.enabled = s.enabled === false; invalidateDiscoverCache(); await saveSources(); renderSettingsSub(root, params); }
  }));
  root.querySelectorAll('[data-ren-id]').forEach(b => b.addEventListener('click', async () => {
    const s = findSrc(b.dataset.renBucket, b.dataset.renId);
    if (!s) return;
    const next = window.prompt('修改名称', s.customName || s.name);
    if (next !== null && next.trim()) { s.customName = next.trim(); await saveSources(); renderSettingsSub(root, params); }
  }));
  root.querySelectorAll('[data-upd-id]').forEach(b => b.addEventListener('click', async () => {
    const bucket = b.dataset.updBucket;
    const s = findSrc(bucket, b.dataset.updId);
    if (!s) return;
    try { await updateRemoteSource(bucket, s); await saveSources(); showToast('更新成功'); renderSettingsSub(root, params); }
    catch (e) { showToast(e.message); }
  }));
  root.querySelectorAll('[data-move-id]').forEach(btn => btn.addEventListener('click', async () => {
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
    renderSettingsSub(root, params);
  }));
  root.querySelectorAll('[data-del-id]').forEach(btn => btn.addEventListener('click', async () => {
    const bucket = btn.dataset.delBucket;
    const list = state.sources[bucket] || [];
    const idx = list.findIndex(x => x.id === btn.dataset.delId);
    if (idx < 0) return;
    list.splice(idx, 1);
    invalidateDiscoverCache();
    await saveSources();
    renderSettingsSub(root, params);
  }));

  root.querySelector('#save-tmdb-btn')?.addEventListener('click', async () => {
    await saveSettings({
      tmdbApiKey: root.querySelector('#tmdb-key').value.trim(),
      tmdbProxy: root.querySelector('#tmdb-proxy').value.trim(),
      tmdbPosterMirror: root.querySelector('#tmdb-mirror').value.trim(),
      globalEpgUrl: root.querySelector('#global-epg').value.trim(),
      httpProxy: root.querySelector('#http-proxy').value.trim()
    });
    showToast('已保存服务配置');
  });

  root.querySelector('#clr-api-cache')?.addEventListener('click', () => { state.apiCache.clear(); showToast('接口缓存已清理'); });
  root.querySelector('#clr-img-cache')?.addEventListener('click', async () => { await callHost('cache.clear'); showToast('图片缓存已清理'); renderSettingsSub(root, params); });

  root.querySelector('#bk-export')?.addEventListener('click', async () => {
    const json = await callHost('storage.exportBackup');
    if (await callHost('dialog.saveFile', { fileName: `meihao-backup-${state.space}.json`, content: json })) showToast('备份已导出');
  });
  root.querySelector('#bk-merge')?.addEventListener('click', async () => {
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
  root.querySelector('#bk-import')?.addEventListener('click', async () => {
    const files = await callHost('dialog.openFile', { filter: 'JSON|*.json' });
    if (!files || !files[0]) return;
    await callHost('storage.importBackup', { json: files[0].content });
    showToast('恢复完成，正在刷新...');
    location.reload();
  });
  root.querySelector('#bk-dldir')?.addEventListener('click', async () => {
    const dir = await callHost('dialog.selectFolder');
    if (!dir) return;
    const res = await callHost('storage.setDownloadDir', { dir });
    state.hostPaths.downloadDir = res.downloadDir;
    showToast('下载目录已更新');
    renderSettingsSub(root, params);
  });

  root.querySelector('#diag-copy')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(exportDiagText() || '暂无日志');
    showToast('诊断已复制');
  });
  root.querySelector('#diag-clear')?.addEventListener('click', () => { clearDiagLogs(); showToast('日志已清空'); renderSettingsSub(root, params); });
}

function upsertJsSource(info) {
  const idx = state.sources.js.findIndex(s => (info.scriptId && s.scriptId === info.scriptId) || s.name === info.name);
  if (idx >= 0) {
    const prevName = state.sources.js[idx].customName || state.sources.js[idx].name;
    state.sources.js[idx] = { ...state.sources.js[idx], ...info, enabled: true };
    return { action: 'updated', name: info.name, replacedName: prevName };
  } else {
    state.sources.js.push({
      id: `js_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ...info,
      enabled: true
    });
    return { action: 'added', name: info.name };
  }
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
    const current = { ...(src.settings || JSON.parse(localStorage.getItem('wb_builtin_cfg_' + src.id) || '{}')) };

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
                  return `<div><label class="row-sub">${escapeHtml(f.title)}</label><select data-cfg-key="${escapeAttr(key)}" class="search-pill-box" style="width:100%;margin-top:4px;color:var(--text-primary);background:var(--bg-surface-2);">${f.enumOptions.map(o => `<option value="${escapeAttr(o.value)}" ${String(val) === String(o.value) ? 'selected' : ''}>${escapeHtml(o.title)}</option>`).join('')}</select></div>`;
                }
                return `<div><label class="row-sub">${escapeHtml(f.title)}</label><input data-cfg-key="${escapeAttr(key)}" type="${f.sensitive ? 'password' : (f.type === 'number' ? 'number' : 'text')}" class="search-pill-box" style="width:100%;margin-top:4px;color:var(--text-primary);" value="${escapeAttr(String(val))}" placeholder="${escapeAttr(f.placeholder || f.description || '')}" /></div>`;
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
          <input id="sp-pass-inp" type="password" class="search-pill-box" style="width:100%;margin-bottom:14px;color:var(--text-primary);" placeholder="请输入访问密码" />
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

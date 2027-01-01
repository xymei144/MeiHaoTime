import { BUILD_INFO, state, saveSettings } from './state.js';
import { escapeHtml } from '../components/poster-card.js';

export const CHANGELOG_ENTRIES = [
  {
    version: BUILD_INFO.version,
    date: '2027-01-01',
    title: '双影院主题全面重塑 · 内置智能代理 · 内嵌网页影院',
    highlights: [
      '全新双主题视觉体系（液态玻璃 / 暗夜影院）：液态玻璃支持 Q 弹交互、3D 视差海报与「流畅模式」一键降耗；暗夜影院全站（含原生 MPV 播放页）统一 6px 方角控件与高对比度深浅色反色适配；顶栏新增一键平滑切换深浅外观。',
      '内置 Sidecar 智能代理（sing-box）：支持订阅链接、分享链接、Base64、Clash YAML、sing-box / V2Ray JSON 自动识别导入与分组管理，支持智能观影分流、收藏优先与延迟自动择优、单源直连规则，兼容便携版与安装版。',
      '内嵌网页影院与原生 MPV 一键接管：支持网页源直接导入观看、站内登录、独立直连/代理切换与弹窗拦截，精准嗅探正片播放流并一键切换原生 MPV 播放。',
      '播放器与导航体验全面升级：支持鼠标侧键全局导航及播放页弹窗/侧栏快捷关闭，新增音量百分比、无缝切集、精确剧集分段标签，并修复换源/进度同步与双声音叠播问题。',
      '桌面级基础体验与更新加固：单实例防多开、系统托盘驻留与关闭记忆、升级后首次启动自动弹出更新公告、全站圆角下拉菜单，并加固自动更新文件替换逻辑。'
    ]
  },
  {
    version: '1.0.8',
    date: '2026-12-26',
    title: '详情页系列联动 & 播放器体验优化',
    highlights: [
      '支持同系列影视作品一二三部自动识别与快捷切换。',
      '合并播放器「选集 / 换源」面板，支持超长剧集分段分页定位。'
    ]
  }
];

export function showUpdateAnnouncementModal(entry = CHANGELOG_ENTRIES[0]) {
  if (!entry) return;
  const existing = document.getElementById('mht-changelog-modal');
  if (existing) existing.remove();

  const bd = document.createElement('div');
  bd.id = 'mht-changelog-modal';
  bd.className = 'app-dialog-backdrop';
  bd.innerHTML = `
    <div class="app-dialog-card" role="dialog" aria-modal="true" style="max-width:520px;padding:24px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px;">
        <div style="display:flex;align-items:center;gap:10px;">
          <span style="padding:3px 10px;border-radius:999px;background:var(--accent-tint);color:var(--accent-primary);font-size:12px;font-weight:700;">v${escapeHtml(entry.version)} 更新公告</span>
          <span style="font-size:12px;color:var(--text-muted);">${escapeHtml(entry.date || '')}</span>
        </div>
      </div>
      <div class="app-dialog-title" style="margin-bottom:12px;">${escapeHtml(entry.title)}</div>
      <ul style="margin:0 0 18px 18px;padding:0;display:flex;flex-direction:column;gap:8px;font-size:13px;line-height:1.6;color:var(--text-secondary);">
        ${(entry.highlights || []).map(item => `<li>${escapeHtml(item)}</li>`).join('')}
      </ul>
      <div class="app-dialog-actions" style="justify-content:flex-end;">
        <button type="button" class="btn-primary-pill" id="cl-btn-ok" style="height:38px;padding:0 22px;">知道了</button>
      </div>
    </div>
  `;

  const close = async () => {
    bd.remove();
    if (state.settings.lastSeenVersion !== BUILD_INFO.version) {
      await saveSettings({ lastSeenVersion: BUILD_INFO.version }, true);
    }
  };
  bd.addEventListener('click', (e) => { if (e.target === bd) close(); });
  bd.querySelector('#cl-btn-ok')?.addEventListener('click', close);
  document.body.appendChild(bd);
}

export function maybeShowUpdateAnnouncement() {
  const seen = String(state.settings?.lastSeenVersion || '').trim();
  const cur = String(BUILD_INFO.version || '').trim();
  if (!cur) return;
  if (!seen) {
    // 首次安装静默记录当前版本，不打扰用户
    saveSettings({ lastSeenVersion: cur }, true);
    return;
  }
  if (seen !== cur) {
    setTimeout(() => {
      showUpdateAnnouncementModal(CHANGELOG_ENTRIES[0]);
    }, 650);
  }
}

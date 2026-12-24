import { state, BUILD_INFO, notify } from './state.js';
import { callHost, onHostEvent, showToast } from './bridge.js';
import { escapeHtml } from '../components/poster-card.js';

let inflightCheck = null;

export async function checkForAppUpdate({ silent = false } = {}) {
  if (inflightCheck) return inflightCheck;

  state.updateInfo = {
    ...state.updateInfo,
    checking: true,
    error: ''
  };
  notify();

  inflightCheck = (async () => {
    try {
      const res = await callHost('app.checkUpdate', {
        proxyUrl: state.settings.httpProxy || undefined
      });
      if (!res?.ok) {
        const errMsg = res?.error || '检查更新失败';
        state.updateInfo = {
          ...state.updateInfo,
          checked: true,
          checking: false,
          error: errMsg
        };
        notify();
        if (!silent) showToast(`检查更新失败：${errMsg}`);
        return state.updateInfo;
      }

      state.updateInfo = {
        ...state.updateInfo,
        checked: true,
        checking: false,
        hasUpdate: !!res.hasUpdate,
        noRelease: !!res.noRelease,
        currentVersion: res.currentVersion || BUILD_INFO.version,
        latestVersion: res.latestVersion || res.currentVersion || BUILD_INFO.version,
        releaseName: res.releaseName || '',
        notes: res.notes || '',
        downloadUrl: res.downloadUrl || '',
        assetName: res.assetName || '',
        assetSize: Number(res.assetSize || 0),
        htmlUrl: res.htmlUrl || '',
        error: ''
      };
      notify();

      if (!silent) {
        if (state.updateInfo.hasUpdate) {
          showToast(`发现新版本 v${state.updateInfo.latestVersion}`);
        } else {
          showToast(state.updateInfo.noRelease ? '当前已是最新版本（暂无远程发布）' : `当前已是最新版本 v${state.updateInfo.currentVersion}`);
        }
      }
      return state.updateInfo;
    } catch (e) {
      const errMsg = e?.message || '网络异常';
      state.updateInfo = {
        ...state.updateInfo,
        checked: true,
        checking: false,
        error: errMsg
      };
      notify();
      if (!silent) showToast(`检查更新失败：${errMsg}`);
      return state.updateInfo;
    } finally {
      inflightCheck = null;
    }
  })();

  return inflightCheck;
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!n) return '';
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export async function startAutoUpdate() {
  const info = state.updateInfo;
  if (info.downloading) return;

  if (!info.hasUpdate) {
    await checkForAppUpdate({ silent: false });
    if (!state.updateInfo.hasUpdate) return;
  }

  const latest = state.updateInfo;
  if (!latest.downloadUrl) {
    if (latest.htmlUrl) {
      showToast('未检测到便携版压缩包，已为你打开发布页面');
      await callHost('system.openExternal', { url: latest.htmlUrl });
    } else {
      showToast('未找到可用的更新包');
    }
    return;
  }

  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  state.updateInfo = {
    ...state.updateInfo,
    downloading: true,
    stage: 'downloading',
    progress: 0,
    error: ''
  };
  notify();

  const renderProgressModal = (stageText, pct, subText = '', errorMsg = '') => {
    modalRoot.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-card" style="max-width:440px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div>
              <div style="font-size:16px;font-weight:700;color:var(--text-primary);">正在更新至 v${escapeHtml(latest.latestVersion)}</div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">便携版原地升级 · 您的个人设置与内容源将完整保留</div>
            </div>
          </div>

          <div style="margin-top:16px;">
            <div style="display:flex;justify-content:space-between;font-size:12.5px;color:var(--text-secondary);margin-bottom:8px;">
              <span>${escapeHtml(stageText)}</span>
              <span>${pct}%</span>
            </div>
            <div style="height:8px;border-radius:999px;background:var(--bg-elevated);overflow:hidden;border:1px solid var(--border-subtle);">
              <div style="height:100%;width:${pct}%;background:var(--accent-primary);border-radius:999px;transition:width 150ms ease;"></div>
            </div>
            ${subText ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:8px;">${escapeHtml(subText)}</div>` : ''}
            ${errorMsg ? `<div style="font-size:12px;color:var(--accent-danger);margin-top:10px;line-height:1.5;">${escapeHtml(errorMsg)}</div>` : ''}
          </div>

          ${errorMsg ? `
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
              ${latest.htmlUrl ? `<button class="btn-tonal-pill" id="upd-open-page" style="height:32px;padding:0 14px;font-size:12px;">手动下载</button>` : ''}
              <button class="btn-tonal-pill" id="upd-close-btn" style="height:32px;padding:0 14px;font-size:12px;">关闭</button>
              <button class="btn-primary-pill" id="upd-retry-btn" style="height:32px;padding:0 16px;font-size:12px;">重试</button>
            </div>
          ` : ''}
        </div>
      </div>
    `;

    if (errorMsg) {
      modalRoot.querySelector('#upd-close-btn')?.addEventListener('click', () => {
        modalRoot.innerHTML = '';
      });
      modalRoot.querySelector('#upd-open-page')?.addEventListener('click', () => {
        callHost('system.openExternal', { url: latest.htmlUrl });
      });
      modalRoot.querySelector('#upd-retry-btn')?.addEventListener('click', () => {
        modalRoot.innerHTML = '';
        startAutoUpdate();
      });
    }
  };

  renderProgressModal('正在连接下载更新包...', 0, latest.assetName ? `${latest.assetName} (${formatBytes(latest.assetSize)})` : '');

  const offProgress = onHostEvent('app.updateProgress', (ev) => {
    const pct = Number(ev?.percent || 0);
    const stage = ev?.stage || 'downloading';
    if (stage === 'downloading') {
      const sub = ev?.total ? `${formatBytes(ev.received)} / ${formatBytes(ev.total)}` : '';
      renderProgressModal('正在下载更新包...', pct, sub);
    } else if (stage === 'extracting') {
      renderProgressModal('正在解压更新文件...', 100, '即将替换程序文件并保留 data 数据目录');
    } else if (stage === 'restarting') {
      renderProgressModal('准备就绪，正在重启...', 100, '软件将在 1 秒后自动重启至最新版本');
    }
  });

  try {
    await callHost('app.applyUpdate', {
      downloadUrl: latest.downloadUrl,
      version: latest.latestVersion,
      proxyUrl: state.settings.httpProxy || undefined
    });
  } catch (e) {
    const errMsg = e?.message || '更新过程中发生错误';
    state.updateInfo = {
      ...state.updateInfo,
      downloading: false,
      error: errMsg
    };
    notify();
    renderProgressModal('更新失败', 0, '', errMsg);
  } finally {
    offProgress();
  }
}

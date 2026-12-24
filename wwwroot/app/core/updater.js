import { state, BUILD_INFO, notify } from './state.js';
import { callHost, onHostEvent, showToast, showConfirmDialog } from './bridge.js';

let inflightCheck = null;
let progressBound = false;

function ensureProgressListener() {
  if (progressBound) return;
  progressBound = true;
  onHostEvent('app.updateProgress', (ev) => {
    const stage = ev?.stage || 'downloading';
    const pct = Number(ev?.percent || 0);
    if (stage === 'downloading') {
      state.updateInfo = {
        ...state.updateInfo,
        downloading: true,
        readyToInstall: false,
        stage: 'downloading',
        progress: pct,
        received: Number(ev?.received || 0),
        total: Number(ev?.total || 0),
        error: ''
      };
    } else if (stage === 'extracting') {
      state.updateInfo = {
        ...state.updateInfo,
        downloading: true,
        readyToInstall: false,
        stage: 'extracting',
        progress: 100
      };
    } else if (stage === 'ready') {
      state.updateInfo = {
        ...state.updateInfo,
        downloading: false,
        readyToInstall: true,
        stage: 'ready',
        progress: 100,
        error: ''
      };
      showToast(`更新包 v${state.updateInfo.latestVersion || ev?.version || ''} 已下载完成，可前往设置手动安装`);
    } else if (stage === 'cancelled') {
      state.updateInfo = {
        ...state.updateInfo,
        downloading: false,
        readyToInstall: false,
        stage: 'idle',
        progress: 0,
        received: 0,
        total: 0
      };
    } else if (stage === 'restarting') {
      state.updateInfo = {
        ...state.updateInfo,
        downloading: false,
        stage: 'restarting'
      };
    }
    notify();
  });
}

ensureProgressListener();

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

      const ready = !!res.readyToInstall;
      state.updateInfo = {
        ...state.updateInfo,
        checked: true,
        checking: false,
        hasUpdate: !!res.hasUpdate,
        readyToInstall: ready,
        stage: ready ? 'ready' : (state.updateInfo.downloading ? state.updateInfo.stage : 'idle'),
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
        if (state.updateInfo.readyToInstall) {
          showToast(`v${state.updateInfo.latestVersion} 已下载就绪，可点击立即安装`);
        } else if (state.updateInfo.hasUpdate) {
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

export async function startBackgroundDownload() {
  ensureProgressListener();
  const info = state.updateInfo;
  if (info.downloading) return;
  if (info.readyToInstall) {
    return installDownloadedUpdate();
  }

  if (!info.hasUpdate) {
    await checkForAppUpdate({ silent: false });
    if (!state.updateInfo.hasUpdate) return;
    if (state.updateInfo.readyToInstall) return installDownloadedUpdate();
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

  state.updateInfo = {
    ...state.updateInfo,
    downloading: true,
    readyToInstall: false,
    stage: 'downloading',
    progress: 0,
    received: 0,
    total: Number(latest.assetSize || 0),
    error: ''
  };
  notify();
  showToast(`已开始后台下载 v${latest.latestVersion}，可继续正常使用`);

  try {
    await callHost('app.downloadUpdate', {
      downloadUrl: latest.downloadUrl,
      version: latest.latestVersion,
      proxyUrl: state.settings.httpProxy || undefined
    });
  } catch (e) {
    const errMsg = e?.message || '下载更新包失败';
    state.updateInfo = {
      ...state.updateInfo,
      downloading: false,
      stage: 'idle',
      error: errMsg
    };
    notify();
    showToast(`更新下载失败：${errMsg}`);
  }
}

export async function cancelBackgroundDownload() {
  try {
    await callHost('app.cancelUpdate');
  } catch { }
  state.updateInfo = {
    ...state.updateInfo,
    downloading: false,
    stage: 'idle',
    progress: 0,
    received: 0,
    total: 0
  };
  notify();
  showToast('已取消更新下载');
}

export async function installDownloadedUpdate() {
  const latest = state.updateInfo;
  const ok = await showConfirmDialog({
    title: `安装并重启至 v${latest.latestVersion || ''}`,
    message: '更新过程仅替换程序文件，您的个人设置、观看记录与内容源将完整保留。确认现在重启安装吗？',
    confirmText: '立即安装并重启',
    cancelText: '稍后再说'
  });
  if (!ok) return;
  try {
    showToast('正在应用更新并重启...');
    await callHost('app.installUpdate');
  } catch (e) {
    showToast(`安装失败：${e?.message || '未知错误'}`);
  }
}

export const startAutoUpdate = startBackgroundDownload;

const MAX_LOGS = 300;
const DIAG_STORAGE_KEY = 'mht_diag_logs';
const logs = (() => {
  try {
    const raw = localStorage.getItem(DIAG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.slice(0, MAX_LOGS);
    }
  } catch { }
  return [];
})();

function persistLogs() {
  try {
    localStorage.setItem(DIAG_STORAGE_KEY, JSON.stringify(logs.slice(0, MAX_LOGS)));
  } catch { }
}

export function logDiag(level, tag, message) {
  logs.unshift({
    ts: new Date().toISOString().replace('T', ' ').slice(0, 19),
    level,
    tag,
    message: String(message || '')
  });
  if (logs.length > MAX_LOGS) logs.length = MAX_LOGS;
  persistLogs();
}

export function getDiagLogs() {
  return logs;
}

export function clearDiagLogs() {
  logs.length = 0;
  try { localStorage.removeItem(DIAG_STORAGE_KEY); } catch { }
}

export function exportDiagText() {
  return logs.map(l => `[${l.ts}] [${l.level.toUpperCase()}] [${l.tag}] ${l.message}`).join('\n');
}

const CODE_MESSAGES = {
  CONFIG_REQUIRED: '请检查内容源配置或筛选条件',
  AUTH_REQUIRED: 'HTTP 401：登录或验证会话已失效，请更新源配置',
  NETWORK: '网络连接失败或超时，请检查网络或代理设置',
  RATE_LIMITED: 'HTTP 429：网站限制请求频率，请稍后重试',
  NOT_FOUND: '未找到请求的资源，可能需要更新脚本',
  UNSUPPORTED: '当前版本或当前内容源暂不支持此操作',
  INVALID_RESPONSE: '内容源返回的数据格式无效',
  CANCELLED: '操作已取消',
  TIMEOUT: '请求或处理超时，请稍后重试',
  INTERACTION_REQUIRED: '该内容源需要人工安全校验或登录，请在内容源列表右键点击「安全校验 / 登录」完成验证',
  BROWSER_REJECTED: '该内容源需要人工安全校验或登录，请在内容源列表右键点击「安全校验 / 登录」完成验证',
  SESSION_SYNC_FAILED: '网页 Cookie 同步失败',
  SESSION_CHANGED: '网页会话已变化，请重试'
};

export function formatSourceError(err) {
  const raw = String(err?.message || err || '未知错误');
  const mhtIdx = raw.indexOf('MHT_ERROR:');
  if (mhtIdx >= 0) {
    try {
      const parsed = JSON.parse(raw.slice(mhtIdx + 10));
      if (parsed.code === 'INTERACTION_REQUIRED' || parsed.code === 'BROWSER_REJECTED') {
        return CODE_MESSAGES.INTERACTION_REQUIRED;
      }
      return parsed.message || CODE_MESSAGES[parsed.code] || raw;
    } catch { }
  }
  if (/401|Unauthorized/i.test(raw)) return CODE_MESSAGES.AUTH_REQUIRED;
  if (/403|Forbidden/i.test(raw)) return 'HTTP 403：请求被拒绝，可能与节点出口、网站验证或会话有关';
  if (/404|Not Found/i.test(raw)) return 'HTTP 404：接口或内容地址不存在，可能需要更新脚本';
  if (/410|Gone/i.test(raw)) return 'HTTP 410：资源或临时地址已失效，请重新加载';
  if (/429|Too Many/i.test(raw)) return CODE_MESSAGES.RATE_LIMITED;
  if (/SSL|TLS|certificate/i.test(raw)) return 'HTTPS 证书验证或 TLS 握手失败';
  if (/网页验证未通过|网页验证超时|cf-chl-|Just a moment|SafeLine|需要完成登录|需要人工安全校验/i.test(raw)) {
    return CODE_MESSAGES.INTERACTION_REQUIRED;
  }
  if (/timeout|timed out/i.test(raw)) return '请求超时，请检查网络与内容源';
  if (/is not defined|Invalid or unexpected token|Unexpected token|加密模块校验或解密失败|不是有效的 MHT3 加密模块|版本过旧或格式不兼容/i.test(raw)) {
    return '当前内容源版本过旧或格式不兼容，请导入新版 .mht 源后重试';
  }
  return raw;
}

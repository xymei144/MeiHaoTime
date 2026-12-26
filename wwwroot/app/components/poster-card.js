import { state } from '../core/state.js';

function normalizeProxyUrl(url) {
  const s = String(url || '');
  const curBase = state.hostPaths?.proxyBaseUrl || '';
  if (!curBase || !s.startsWith('http://127.0.0.1:')) return s;
  return s.replace(/^http:\/\/127\.0\.0\.1:\d+(?=\/proxy\b)/, curBase);
}

export function renderPosterCard(item, idx = 0) {
  const posterSrc = normalizeProxyUrl(item.poster);
  const fallbacksList = Array.isArray(item.posterFallbacks) ? item.posterFallbacks.map(normalizeProxyUrl) : [];
  const ratingHtml = item.rating ? `<span class="poster-rating">★ ${escapeHtml(item.rating)}</span>` : '';
  const fallbacksJson = fallbacksList.length > 0
    ? JSON.stringify(fallbacksList)
    : '';
  const isSquare = !!(item.isSquare || item.isAudio);
  const isLive = !!(item.isLive || item.mediaType === 'live');
  const isBlurred = Array.isArray(state.settings.blurSourceIds) && state.settings.blurSourceIds.includes(item.sourceId);
  const iconSvg = isSquare
    ? `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" style="opacity:.48;"><circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M5.6 5.6a9 9 0 0 0 0 12.8"/><path d="M18.4 5.6a9 9 0 0 1 0 12.8"/></svg>`
    : `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" style="opacity:.42;"><rect x="3" y="4" width="18" height="16" rx="3"/><polygon points="10 9 16 12 10 15" fill="currentColor" stroke="none"/></svg>`;

  const fallbackBoxHtml = isLive
    ? `
        <div class="img-fallback-box" style="display:${item.poster ? 'none' : 'flex'};background:radial-gradient(circle at 30% 25%, rgba(225,72,66,0.26), rgba(20,24,34,0.96) 72%);flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:12px;text-align:center;">
          <span style="padding:2px 7px;border-radius:6px;background:rgba(225,72,66,0.88);color:#fff;font-size:10px;font-weight:700;letter-spacing:0.06em;">LIVE</span>
          <span style="font-size:14px;font-weight:700;color:#f5f7fb;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${escapeHtml(item.title)}</span>
        </div>
      `
    : `
        <div class="img-fallback-box" style="display:${item.poster ? 'none' : 'flex'};">
          ${iconSvg}
          <span>${escapeHtml(item.title)}</span>
        </div>
      `;

  const isYspTvPlaceholder = isLive && (
    /yangshipin\.cn/i.test(item.poster || '') ||
    (String(item.sourceId || '').includes('yangshipin') || ['CCTV', '卫视'].includes(item.subtitle))
  );

  let posterHtml = '';
  if (isYspTvPlaceholder) {
    const rawTitle = String(item.title || '').trim();
    const cctvMatch = rawTitle.match(/^(CCTV[-+]?\d+\+?)\s*(.*)$/i);
    if (cctvMatch) {
      posterHtml = `
        <div class="img-fallback-box" style="display:flex;background:radial-gradient(circle at 25% 20%, rgba(220,38,38,0.34), rgba(16,18,26,0.98) 72%);flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:12px;text-align:center;">
          <span style="position:absolute;top:10px;right:10px;padding:2px 7px;border-radius:999px;background:rgba(220,38,38,0.88);color:#fff;font-size:9.5px;font-weight:700;letter-spacing:0.06em;">LIVE</span>
          <span style="font-size:21px;font-weight:900;color:#fff;letter-spacing:0.04em;line-height:1.1;">${escapeHtml(cctvMatch[1].toUpperCase())}</span>
          ${cctvMatch[2] ? `<span style="font-size:12px;font-weight:600;color:rgba(255,255,255,0.78);">${escapeHtml(cctvMatch[2])}</span>` : ''}
        </div>
      `;
    } else {
      let hash = 0;
      for (let i = 0; i < rawTitle.length; i++) hash = ((hash << 5) - hash + rawTitle.charCodeAt(i)) | 0;
      const tints = [
        'rgba(59,130,246,0.32)',
        'rgba(139,92,246,0.32)',
        'rgba(16,185,129,0.30)',
        'rgba(245,158,11,0.28)',
        'rgba(236,72,153,0.30)'
      ];
      const bgTint = tints[Math.abs(hash) % tints.length];
      posterHtml = `
        <div class="img-fallback-box" style="display:flex;background:radial-gradient(circle at 28% 22%, ${bgTint}, rgba(16,18,26,0.98) 74%);flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:14px;text-align:center;">
          <span style="position:absolute;top:10px;right:10px;padding:2px 7px;border-radius:999px;background:rgba(255,255,255,0.14);color:#fff;font-size:9.5px;font-weight:700;letter-spacing:0.06em;">LIVE</span>
          <span style="font-size:17px;font-weight:800;color:#f8fafc;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${escapeHtml(rawTitle)}</span>
        </div>
      `;
    }
  } else {
    posterHtml = posterSrc
      ? `
        <img
          src="${escapeAttr(posterSrc)}"
          data-orig-src="${escapeAttr(posterSrc)}"
          ${fallbacksJson ? `data-fallbacks="${escapeAttr(fallbacksJson)}"` : ''}
          ${item.isChannelLogo || isLive ? 'style="object-fit:contain;padding:14px 16px;background:radial-gradient(circle at 50% 42%, rgba(255,255,255,0.10), rgba(17,20,29,0.96));"' : ''}
          referrerpolicy="no-referrer"
          alt=""
          loading="lazy"
          onerror="window.__mhtImgError && window.__mhtImgError(this)"
        />
        ${fallbackBoxHtml}
      `
      : fallbackBoxHtml;
  }

  return `
    <div class="poster-card ${isSquare ? 'is-square' : ''} ${isLive ? 'is-live-wide' : ''}" data-card-idx="${idx}" data-id="${escapeAttr(item.id)}" data-source="${escapeAttr(item.sourceId)}">
      <div class="poster-thumb ${isBlurred ? 'is-blurred' : ''}">
        ${posterHtml}
        ${ratingHtml}
      </div>
      <div class="poster-title" title="${escapeAttr(item.title)}">${escapeHtml(item.title)}</div>
      ${item.subtitle ? `<div class="poster-sub">${escapeHtml(item.subtitle)}</div>` : ''}
    </div>
  `;
}

export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[s]));
}

export function escapeAttr(str) {
  return escapeHtml(str);
}

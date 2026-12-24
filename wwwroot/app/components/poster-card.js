import { state } from '../core/state.js';

export function renderPosterCard(item, idx = 0) {
  const ratingHtml = item.rating ? `<span class="poster-rating">★ ${escapeHtml(item.rating)}</span>` : '';
  const fallbacksJson = Array.isArray(item.posterFallbacks) && item.posterFallbacks.length > 0
    ? JSON.stringify(item.posterFallbacks)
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

  const posterHtml = item.poster
    ? `
      <img
        src="${escapeAttr(item.poster)}"
        data-orig-src="${escapeAttr(item.poster)}"
        ${fallbacksJson ? `data-fallbacks="${escapeAttr(fallbacksJson)}"` : ''}
        ${item.isChannelLogo ? 'style="object-fit:contain;padding:18px;background:radial-gradient(circle at 50% 40%, rgba(255,255,255,0.08), rgba(17,20,29,0.96));"' : ''}
        referrerpolicy="no-referrer"
        alt=""
        loading="lazy"
        onerror="window.__mhtImgError && window.__mhtImgError(this)"
      />
      ${fallbackBoxHtml}
    `
    : fallbackBoxHtml;

  return `
    <div class="poster-card ${isSquare ? 'is-square' : ''}" data-card-idx="${idx}" data-id="${escapeAttr(item.id)}" data-source="${escapeAttr(item.sourceId)}">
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

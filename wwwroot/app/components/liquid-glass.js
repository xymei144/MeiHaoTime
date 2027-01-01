// ============================================================================
// Chromium-native Optical Liquid Glass Engine (SVG <feDisplacementMap>)
// 严格仅在 Apple TV+ 主题且非流畅模式(pure)下启用；切主题或关闭模糊时立即清理
// ============================================================================

import { callHost } from '../core/bridge.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const filterCache = new Map();
const luminanceGridCache = new Map();
let defsRoot = null;
let resizeObserver = null;
let scheduled = false;
let toneRaf = 0;

function ensureSvgDefs() {
  if (defsRoot && document.body.contains(defsRoot)) return defsRoot;
  let svg = document.getElementById('mht-lg-svg');
  if (!svg) {
    svg = document.createElementNS(SVG_NS, 'svg');
    svg.id = 'mht-lg-svg';
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none;opacity:0;';
    const defs = document.createElementNS(SVG_NS, 'defs');
    defs.id = 'mht-lg-defs';
    svg.appendChild(defs);
    document.body.appendChild(svg);
    defsRoot = defs;
  } else {
    defsRoot = svg.querySelector('#mht-lg-defs');
  }
  return defsRoot;
}

function isAppleLiquidEnabled() {
  const root = document.documentElement;
  return root.dataset.cinemaTheme === 'appletv' && root.dataset.uiStyle !== 'pure';
}

function buildFilterForElement(el) {
  if (!el || !el.isConnected) return;
  const id = el.dataset.lg;
  if (!id) return;

  if (!isAppleLiquidEnabled()) {
    el.style.removeProperty('backdrop-filter');
    el.style.removeProperty('-webkit-backdrop-filter');
    return;
  }

  const rect = el.getBoundingClientRect();
  const w = Math.round(rect.width);
  const h = Math.round(rect.height);
  if (w < 24 || h < 20) return;

  const rawR = parseFloat(el.dataset.lgRadius || '999');
  const r = Math.min(rawR >= 500 ? Math.min(w, h) / 2 : rawR, w / 2, h / 2);
  const bezel = Math.min(Math.max(parseFloat(el.dataset.lgBezel || '18'), 14), Math.max(6, Math.min(w, h) * 0.44));
  const rawScale = parseFloat(el.dataset.lgScale || '42');
  const scale = Math.min(48, Math.max(38, rawScale < 38 ? rawScale * 1.5 : rawScale));
  const rawBlur = parseFloat(el.dataset.lgBlur || '0.4');
  const blur = rawBlur > 4 ? rawBlur : 0.4;
  const sat = Math.max(1.62, parseFloat(el.dataset.lgSat || '1.62'));
  const tone = el.dataset.lgTone || 'on-dark';

  const key = `${id}:${w}x${h}:${r}:${bezel}:${scale}:${blur}:${sat}:${tone}`;
  const filterId = `lg-filter-${id}`;
  if (filterCache.get(id) === key && document.getElementById(filterId)) {
    el.style.backdropFilter = `url(#${filterId})`;
    el.style.webkitBackdropFilter = `url(#${filterId})`;
    return;
  }
  filterCache.set(id, key);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const imgData = ctx.createImageData(w, h);
  const data = imgData.data;
  const halfW = w / 2;
  const halfH = h / 2;
  const bx = halfW - r;
  const by = halfH - r;

  for (let y = 0; y < h; y++) {
    const py = y + 0.5 - halfH;
    const qy = Math.abs(py) - by;
    for (let x = 0; x < w; x++) {
      const px = x + 0.5 - halfW;
      const qx = Math.abs(px) - bx;
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const outside = Math.hypot(ox, oy);
      const inside = Math.min(Math.max(qx, qy), 0);
      const sdf = outside + inside - r;

      let nx = 0;
      let ny = 0;
      if (sdf < 0 && sdf > -bezel) {
        const t = 1 + sdf / bezel;
        const mag = Math.pow(Math.sin(t * Math.PI * 0.5), 1.15);
        if (ox > 0 || oy > 0) {
          const len = Math.hypot(ox, oy) || 1;
          nx = (px >= 0 ? 1 : -1) * (ox / len);
          ny = (py >= 0 ? 1 : -1) * (oy / len);
        } else if (qx > qy) {
          nx = px >= 0 ? 1 : -1;
        } else {
          ny = py >= 0 ? 1 : -1;
        }
        nx *= mag;
        ny *= mag;
      }

      const idx = (y * w + x) * 4;
      data[idx] = Math.round(128 - nx * 127);
      data[idx + 1] = Math.round(128 - ny * 127);
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  const dataUrl = canvas.toDataURL('image/png');

  const defs = ensureSvgDefs();
  let filterEl = document.getElementById(filterId);
  if (!filterEl) {
    filterEl = document.createElementNS(SVG_NS, 'filter');
    filterEl.id = filterId;
    defs.appendChild(filterEl);
  }
  filterEl.setAttribute('x', '0%');
  filterEl.setAttribute('y', '0%');
  filterEl.setAttribute('width', '100%');
  filterEl.setAttribute('height', '100%');
  filterEl.setAttribute('color-interpolation-filters', 'sRGB');
  const slope = tone === 'on-light' ? '0.96' : '1.05';
  const intercept = tone === 'on-light' ? '0' : '0.01';
  const scaleR = (scale + 2.2).toFixed(1);
  const scaleG = scale.toFixed(1);
  const scaleB = Math.max(10, scale - 2.2).toFixed(1);
  filterEl.innerHTML = `
    <feGaussianBlur in="SourceGraphic" stdDeviation="${blur}" result="blurred"/>
    <feImage href="${dataUrl}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="disp"/>
    <feDisplacementMap in="blurred" in2="disp" scale="${scaleR}" xChannelSelector="R" yChannelSelector="G" result="dispR"/>
    <feColorMatrix in="dispR" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="chanR"/>
    <feDisplacementMap in="blurred" in2="disp" scale="${scaleG}" xChannelSelector="R" yChannelSelector="G" result="dispG"/>
    <feColorMatrix in="dispG" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="chanG"/>
    <feDisplacementMap in="blurred" in2="disp" scale="${scaleB}" xChannelSelector="R" yChannelSelector="G" result="dispB"/>
    <feColorMatrix in="dispB" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="chanB"/>
    <feBlend in="chanR" in2="chanG" mode="screen" result="chanRG"/>
    <feBlend in="chanRG" in2="chanB" mode="screen" result="refracted"/>
    <feColorMatrix in="refracted" type="saturate" values="${sat}" result="saturated"/>
    <feComponentTransfer in="saturated">
      <feFuncR type="linear" slope="${slope}" intercept="${intercept}"/>
      <feFuncG type="linear" slope="${slope}" intercept="${intercept}"/>
      <feFuncB type="linear" slope="${slope}" intercept="${intercept}"/>
    </feComponentTransfer>
  `;

  el.style.backdropFilter = `url(#${filterId})`;
  el.style.webkitBackdropFilter = `url(#${filterId})`;
}

const SAMPLE_W = 64;
const SAMPLE_H = 36;

function computeGridFromImage(img) {
  const c = document.createElement('canvas');
  c.width = SAMPLE_W;
  c.height = SAMPLE_H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, SAMPLE_W, SAMPLE_H);
  const px = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
  const grid = new Float32Array(SAMPLE_W * SAMPLE_H);
  for (let i = 0; i < grid.length; i++) {
    const p = i * 4;
    grid[i] = (0.2126 * px[p] + 0.7152 * px[p + 1] + 0.0722 * px[p + 2]) / 255;
  }
  return grid;
}

async function getLuminanceGrid(imgEl) {
  const src = imgEl?.currentSrc || imgEl?.src || '';
  if (!src) return null;
  const cached = luminanceGridCache.get(src);
  if (cached) return cached === 'pending' ? null : cached;

  try {
    const grid = computeGridFromImage(imgEl);
    if (grid) {
      luminanceGridCache.set(src, grid);
      return grid;
    }
  } catch {
    // 跨域图片被 tainted：通过 C# 宿主桥拉取字节后解码采样
    if (/^https?:\/\//i.test(src)) {
      luminanceGridCache.set(src, 'pending');
      try {
        const res = await callHost('http.request', {
          url: src,
          method: 'GET',
          responseType: 'base64',
          timeoutSec: 8,
          skipAntiBot: true
        });
        if (res?.ok && res?.bodyBase64) {
          const mime = res.headers?.['content-type'] || 'image/jpeg';
          const dataUrl = `data:${mime};base64,${res.bodyBase64}`;
          const decoded = await new Promise((resolve) => {
            const im = new Image();
            im.onload = () => resolve(im);
            im.onerror = () => resolve(null);
            im.src = dataUrl;
          });
          if (decoded) {
            const grid = computeGridFromImage(decoded);
            if (grid) {
              luminanceGridCache.set(src, grid);
              return grid;
            }
          }
        }
      } catch { }
      luminanceGridCache.delete(src);
    }
  }
  return null;
}

function getCoverRect(imgEl) {
  const r = imgEl.getBoundingClientRect();
  const nw = imgEl.naturalWidth || r.width || 16;
  const nh = imgEl.naturalHeight || r.height || 9;
  const containerRatio = r.width / Math.max(1, r.height);
  const imgRatio = nw / Math.max(1, nh);
  let rw = r.width;
  let rh = r.height;
  let rx = r.left;
  let ry = r.top;
  if (imgRatio > containerRatio) {
    rw = r.height * imgRatio;
    rx = r.left - (rw - r.width) * 0.5;
  } else {
    rh = r.width / imgRatio;
    ry = r.top - (rh - r.height) * 0.16;
  }
  return { left: rx, top: ry, width: rw, height: rh };
}

function sampleRegionLuminance(grid, coverRect, elRect) {
  const x0 = Math.max(0, Math.floor(((elRect.left - coverRect.left) / Math.max(1, coverRect.width)) * SAMPLE_W));
  const x1 = Math.min(SAMPLE_W - 1, Math.ceil(((elRect.right - coverRect.left) / Math.max(1, coverRect.width)) * SAMPLE_W));
  const y0 = Math.max(0, Math.floor(((elRect.top - coverRect.top) / Math.max(1, coverRect.height)) * SAMPLE_H));
  const y1 = Math.min(SAMPLE_H - 1, Math.ceil(((elRect.bottom - coverRect.top) / Math.max(1, coverRect.height)) * SAMPLE_H));
  if (x1 < x0 || y1 < y0) return null;
  let sum = 0;
  let cnt = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      sum += grid[y * SAMPLE_W + x];
      cnt++;
    }
  }
  return cnt > 0 ? sum / cnt : null;
}

export function updateLiquidGlassTone() {
  if (toneRaf) cancelAnimationFrame(toneRaf);
  toneRaf = requestAnimationFrame(async () => {
    toneRaf = 0;
    const targets = document.querySelectorAll('.cinema-topbar .cinema-brand-btn, .cinema-topbar .cinema-source-pill, .cinema-topbar .cinema-apple-pill, .cinema-topbar .glass-icon-btn, .cinema-topbar .cinema-detail-crumb, #win-controls');
    if (!targets.length) return;

    if (!isAppleLiquidEnabled()) {
      targets.forEach(el => el.removeAttribute('data-lg-tone'));
      return;
    }

    const themeMode = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    const topbar = document.getElementById('cinema-topbar');
    const isScrolled = Boolean(topbar?.classList.contains('is-scrolled'));
    const heroImgs = document.querySelectorAll('.hero-backdrop-img:not(.is-poster-fallback), .detail-backdrop-banner:not(.is-poster-fallback) img');
    const heroImg = heroImgs.length ? heroImgs[heroImgs.length - 1] : null;
    const heroVisible = Boolean(heroImg && heroImg.complete && heroImg.naturalWidth > 0 && heroImg.getBoundingClientRect().height > 120);

    if (isScrolled || !heroVisible) {
      const fallbackTone = themeMode === 'light' ? 'on-light' : 'on-dark';
      targets.forEach(el => {
        if (el.dataset.lgTone !== fallbackTone) {
          el.dataset.lgTone = fallbackTone;
          if (el.dataset.lg) buildFilterForElement(el);
        }
      });
      return;
    }

    const grid = await getLuminanceGrid(heroImg);
    if (!grid) {
      if (!heroImg.dataset.lgRetryBound) {
        heroImg.dataset.lgRetryBound = '1';
        heroImg.addEventListener('load', () => updateLiquidGlassTone(), { once: true });
      }
      return;
    }

    const coverRect = getCoverRect(heroImg);
    targets.forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return;
      const lum = sampleRegionLuminance(grid, coverRect, r);
      if (lum == null) return;
      const prev = el.dataset.lgTone || 'on-dark';
      let next = prev;
      if (prev === 'on-dark' && lum >= 0.52) next = 'on-light';
      else if (prev === 'on-light' && lum <= 0.46) next = 'on-dark';
      if (el.dataset.lgTone !== next) {
        el.dataset.lgTone = next;
        if (el.dataset.lg) buildFilterForElement(el);
      }
    });
  });
}

export function refreshLiquidGlass() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    const winControls = document.getElementById('win-controls');
    if (winControls && !winControls.dataset.lg) {
      winControls.dataset.lg = 'win-controls';
      winControls.dataset.lgRadius = '999';
      winControls.dataset.lgBezel = '14';
      winControls.dataset.lgScale = '24';
      winControls.dataset.lgBlur = '2';
      winControls.dataset.lgSat = '1.35';
    }
    const targets = document.querySelectorAll('[data-lg]');
    targets.forEach((el) => {
      if (resizeObserver && !el._lgObserved) {
        el._lgObserved = true;
        resizeObserver.observe(el);
      }
      buildFilterForElement(el);
    });
    updateLiquidGlassTone();
  });
}

let lgHoverBound = false;

export function initLiquidGlass() {
  window.__mhtUpdateLgTone = updateLiquidGlassTone;
  ensureSvgDefs();
  if (!resizeObserver && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        buildFilterForElement(entry.target);
      }
    });
  }
  if (!lgHoverBound) {
    lgHoverBound = true;
    document.addEventListener('pointerenter', (e) => {
      if (!isAppleLiquidEnabled()) return;
      const el = e.target?.closest?.('[data-lg]');
      if (!el?.dataset?.lg) return;
      const dms = document.querySelectorAll(`#lg-filter-${el.dataset.lg} feDisplacementMap`);
      dms.forEach((dm) => {
        if (!dm.dataset.baseScale) dm.dataset.baseScale = dm.getAttribute('scale') || '40';
        const base = parseFloat(dm.dataset.baseScale) || 40;
        dm.setAttribute('scale', (base + 6).toFixed(1));
      });
    }, true);
    document.addEventListener('pointerleave', (e) => {
      const el = e.target?.closest?.('[data-lg]');
      if (!el?.dataset?.lg) return;
      const dms = document.querySelectorAll(`#lg-filter-${el.dataset.lg} feDisplacementMap`);
      dms.forEach((dm) => {
        if (dm?.dataset?.baseScale) {
          dm.setAttribute('scale', dm.dataset.baseScale);
        }
      });
    }, true);
  }
  refreshLiquidGlass();
}

// 原生 CSS Spring + Web Animations API 统一动效调度器：
// 1. theme-toggles (MIT): 官方 Expand 太阳/月亮形变按钮
// 2. 分段选择器唯一滑块 (.seg-control -> .seg-slider-bg)
// 3. 收藏爱心弹性缩放与微粒子爆发 (Web Animations API)
// 4. 刷新图标点击 360° 顺滑旋转

function isReducedMotion() {
  return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

// 官方 theme-toggles@4.10.0 Expand SVG 模板
export function renderThemeToggleSvg() {
  return `
    <svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" width="1em" height="1em" fill="currentColor" class="theme-toggle__expand" viewBox="0 0 32 32">
      <clipPath id="theme-toggle__expand__cutout">
        <path d="M0-11h25a1 1 0 0017 13v30H0Z" />
      </clipPath>
      <g clip-path="url(#theme-toggle__expand__cutout)">
        <circle cx="16" cy="16" r="8.4" />
        <path d="M18.3 3.2c0 1.3-1 2.3-2.3 2.3s-2.3-1-2.3-2.3S14.7.9 16 .9s2.3 1 2.3 2.3zm-4.6 25.6c0-1.3 1-2.3 2.3-2.3s2.3 1 2.3 2.3-1 2.3-2.3 2.3-2.3-1-2.3-2.3zm15.1-10.5c-1.3 0-2.3-1-2.3-2.3s1-2.3 2.3-2.3 2.3 1 2.3 2.3-1 2.3-2.3 2.3zM3.2 13.7c1.3 0 2.3 1 2.3 2.3s-1 2.3-2.3 2.3S.9 17.3.9 16s1-2.3 2.3-2.3zm5.8-7C9 7.9 7.9 9 6.7 9S4.4 8 4.4 6.7s1-2.3 2.3-2.3S9 5.4 9 6.7zm16.3 21c-1.3 0-2.3-1-2.3-2.3s1-2.3 2.3-2.3 2.3 1 2.3 2.3-1 2.3-2.3 2.3zm2.4-21c0 1.3-1 2.3-2.3 2.3S23 7.9 23 6.7s1-2.3 2.3-2.3 2.4 1 2.4 2.3zM6.7 23C8 23 9 24 9 25.3s-1 2.3-2.3 2.3-2.3-1-2.3-2.3 1-2.3 2.3-2.3z" />
      </g>
    </svg>
  `;
}

export function renderThemeToggleBtn(isLight, id = 'btn-quick-theme-svg') {
  return `
    <button
      type="button"
      id="${id}"
      class="circle-icon-btn theme-toggle theme-toggle--expand ${isLight ? 'theme-toggle--toggled' : ''}"
      title="快速切换深色 / 浅色"
      aria-label="切换深浅色"
      style="width:36px;height:36px;"
    >
      ${renderThemeToggleSvg()}
    </button>
  `;
}

export function triggerHeartBurst(btnEl) {
  if (!btnEl || !btnEl.isConnected || isReducedMotion()) return;
  const svg = btnEl.querySelector('svg') || btnEl;
  if (typeof svg.animate === 'function') {
    svg.animate(
      [
        { transform: 'scale(1)' },
        { transform: 'scale(1.32)' },
        { transform: 'scale(0.92)' },
        { transform: 'scale(1)' }
      ],
      { duration: 420, easing: 'cubic-bezier(0.22, 1.32, 0.36, 1)' }
    );
  }

  const rect = btnEl.getBoundingClientRect();
  if (rect.width < 4 || rect.height < 4) return;
  const burst = document.createElement('div');
  burst.className = 'mht-heart-burst';
  burst.style.left = `${rect.left + rect.width / 2}px`;
  burst.style.top = `${rect.top + rect.height / 2}px`;
  const dots = Array.from({ length: 8 }, (_, i) => {
    const ang = (i / 8) * Math.PI * 2;
    const dist = 18 + (i % 2) * 7;
    const dx = Math.cos(ang) * dist;
    const dy = Math.sin(ang) * dist;
    return `<span style="--dx:${dx.toFixed(1)}px;--dy:${dy.toFixed(1)}px;--dly:${(i % 2) * 28}ms;"></span>`;
  }).join('');
  burst.innerHTML = dots;
  document.body.appendChild(burst);
  setTimeout(() => burst.remove(), 460);
}

export function animateStaggerIn() {
  // 已由单层平滑切屏过渡统一承担，避免双重动画叠加抖动
}

function syncSingleSegControl(seg) {
  if (!seg || !seg.isConnected) return;
  const active = seg.querySelector('.seg-btn.is-active');
  let slider = seg.querySelector(':scope > .seg-slider-bg');
  const firstInit = !slider;
  if (!slider) {
    slider = document.createElement('span');
    slider.className = 'seg-slider-bg';
    slider.setAttribute('aria-hidden', 'true');
    seg.prepend(slider);
    slider.style.transition = 'none';
  }
  if (!active || active.offsetWidth === 0) {
    slider.style.opacity = '0';
    return;
  }

  slider.style.opacity = '1';
  slider.style.width = `${active.offsetWidth}px`;
  slider.style.height = `${active.offsetHeight}px`;
  slider.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`;

  if (firstInit) {
    requestAnimationFrame(() => {
      if (slider) slider.style.transition = '';
    });
  }
}

export function initSegmentedSliders(scope = document) {
  if (!scope?.querySelectorAll) return;
  scope.querySelectorAll('.seg-control').forEach(syncSingleSegControl);
}

let motionInited = false;
let resizeRaf = 0;
let tiltRaf = 0;
let activeTiltCard = null;
let lastTiltEvt = null;

function resetTiltCard(card) {
  if (!card) return;
  card.classList.remove('is-tilting');
  card.style.removeProperty('transform');
  card.style.removeProperty('box-shadow');
  const thumb = card.querySelector('.poster-thumb, .cw-thumb, .apple-wide-thumb');
  thumb?.style.removeProperty('box-shadow');
}

export function initMicroMotion() {
  if (motionInited) {
    initSegmentedSliders(document);
    return;
  }
  motionInited = true;

  // Apple TV+ 海报卡片 3D 视差微倾斜（±5.5° + 仅在内部圆角封面产生动态景深投影；流畅模式自动关闭）
  document.addEventListener('pointermove', (e) => {
    if (
      isReducedMotion() ||
      document.documentElement.dataset.cinemaTheme !== 'appletv' ||
      document.documentElement.dataset.uiStyle === 'pure'
    ) {
      if (activeTiltCard) {
        resetTiltCard(activeTiltCard);
        activeTiltCard = null;
      }
      return;
    }
    lastTiltEvt = e;
    if (tiltRaf) return;
    tiltRaf = requestAnimationFrame(() => {
      tiltRaf = 0;
      const ev = lastTiltEvt;
      const card = ev?.target?.closest?.('.poster-card, .cw-card, .apple-wide-card') || null;
      if (activeTiltCard && activeTiltCard !== card) {
        resetTiltCard(activeTiltCard);
        activeTiltCard = null;
      }
      if (!card) return;
      const r = card.getBoundingClientRect();
      if (r.width < 20 || r.height < 20) return;
      activeTiltCard = card;
      card.classList.add('is-tilting');
      const nx = Math.max(-1, Math.min(1, ((ev.clientX - r.left) / r.width) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, ((ev.clientY - r.top) / r.height) * 2 - 1));
      const rx = (-ny * 5.5).toFixed(2);
      const ry = (nx * 5.5).toFixed(2);
      const sx = (-nx * 10).toFixed(1);
      const sy = (-ny * 8 + 16).toFixed(1);
      card.style.transform = `perspective(900px) rotateX(${rx}deg) rotateY(${ry}deg) translateY(-4px) scale3d(1.03, 1.03, 1.03)`;
      const thumb = card.querySelector('.poster-thumb, .cw-thumb, .apple-wide-thumb');
      if (thumb) {
        const isLight = document.documentElement.dataset.theme === 'light';
        thumb.style.boxShadow = isLight
          ? `${sx}px ${sy}px 30px rgba(15, 23, 42, 0.22)`
          : `${sx}px ${sy}px 32px rgba(0, 0, 0, 0.46)`;
      }
    });
  }, { passive: true });

  document.addEventListener('pointerout', (e) => {
    if (!activeTiltCard) return;
    if (!e.relatedTarget || !activeTiltCard.contains(e.relatedTarget)) {
      resetTiltCard(activeTiltCard);
      activeTiltCard = null;
    }
  }, true);

  document.addEventListener('click', (e) => {
    const segBtn = e.target.closest?.('.seg-control .seg-btn');
    if (segBtn) {
      const seg = segBtn.closest('.seg-control');
      requestAnimationFrame(() => syncSingleSegControl(seg));
    }

    if (!isReducedMotion()) {
      const refreshBtn = e.target.closest?.('#cn-refresh-btn, #web-btn-reload');
      const refreshSvg = refreshBtn?.querySelector('.ico-refresh-svg, svg');
      if (refreshSvg && typeof refreshSvg.animate === 'function') {
        refreshSvg.animate(
          [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
          { duration: 540, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        );
      }
    }
  }, true);

  window.addEventListener('resize', () => {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      initSegmentedSliders(document);
    });
  });

  initSegmentedSliders(document);
}

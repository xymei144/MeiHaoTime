let activeCloseFn = null;
let observerStarted = false;

function getSelectedLabel(sel) {
  const opt = sel.options[sel.selectedIndex] || sel.options[0];
  return opt ? opt.textContent.trim() : '';
}

function buildTrigger(sel) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'cs-trigger';
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  if (sel.disabled) btn.disabled = true;

  if (sel.style.width) btn.style.width = sel.style.width;
  if (sel.style.minWidth) btn.style.minWidth = sel.style.minWidth;
  if (sel.style.maxWidth) btn.style.maxWidth = sel.style.maxWidth;
  if (sel.style.marginTop) btn.style.marginTop = sel.style.marginTop;

  const label = document.createElement('span');
  label.className = 'cs-label';
  label.textContent = getSelectedLabel(sel);

  const chev = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  chev.setAttribute('class', 'cs-chevron');
  chev.setAttribute('width', '14');
  chev.setAttribute('height', '14');
  chev.setAttribute('viewBox', '0 0 24 24');
  chev.setAttribute('fill', 'none');
  chev.setAttribute('stroke', 'currentColor');
  chev.setAttribute('stroke-width', '2.2');
  chev.setAttribute('stroke-linecap', 'round');
  chev.setAttribute('stroke-linejoin', 'round');
  const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  poly.setAttribute('points', '6 9 12 15 18 9');
  chev.appendChild(poly);

  btn.appendChild(label);
  btn.appendChild(chev);

  const syncLabel = () => {
    label.textContent = getSelectedLabel(sel);
  };

  const openPopover = () => {
    if (sel.disabled) return;
    if (activeCloseFn) {
      const prev = activeCloseFn;
      activeCloseFn = null;
      prev(true);
    }

    const rect = btn.getBoundingClientRect();
    const popWidth = Math.max(Math.round(rect.width), 176);
    const pop = document.createElement('div');
    pop.className = 'cs-popover';
    pop.setAttribute('role', 'listbox');
    pop.style.width = `${popWidth}px`;

    const options = Array.from(sel.options);
    let focusedIdx = Math.max(0, sel.selectedIndex);

    const optEls = options.map((opt, idx) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'cs-option';
      if (idx === sel.selectedIndex) item.classList.add('is-selected');
      if (opt.disabled) item.disabled = true;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', idx === sel.selectedIndex ? 'true' : 'false');

      const txt = document.createElement('span');
      txt.className = 'cs-option-text';
      txt.textContent = opt.textContent.trim();

      const chk = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      chk.setAttribute('class', 'cs-check');
      chk.setAttribute('width', '14');
      chk.setAttribute('height', '14');
      chk.setAttribute('viewBox', '0 0 24 24');
      chk.setAttribute('fill', 'none');
      chk.setAttribute('stroke', 'currentColor');
      chk.setAttribute('stroke-width', '2.5');
      chk.setAttribute('stroke-linecap', 'round');
      chk.setAttribute('stroke-linejoin', 'round');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      path.setAttribute('points', '20 6 9 17 4 12');
      chk.appendChild(path);

      item.appendChild(txt);
      item.appendChild(chk);

      item.addEventListener('click', (e) => {
        e.stopPropagation();
        if (opt.disabled) return;
        const changed = sel.value !== opt.value;
        sel.value = opt.value;
        syncLabel();
        close();
        if (changed) {
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        btn.focus();
      });

      pop.appendChild(item);
      return item;
    });

    pop.style.visibility = 'hidden';
    document.body.appendChild(pop);

    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const placeAbove = spaceBelow < popRect.height && spaceAbove > spaceBelow;

    let left = rect.left;
    if (left + popWidth > vw - 12) left = vw - popWidth - 12;
    if (left < 12) left = 12;

    const top = placeAbove
      ? Math.max(12, rect.top - popRect.height - 6)
      : Math.min(vh - popRect.height - 12, rect.bottom + 6);

    if (placeAbove) pop.classList.add('is-above');
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.style.visibility = '';

    btn.classList.add('is-open');
    btn.setAttribute('aria-expanded', 'true');

    let closed = false;
    let removeTimer = 0;
    const close = (immediate = false) => {
      if (closed) {
        if (immediate) {
          clearTimeout(removeTimer);
          pop.remove();
        }
        return;
      }
      closed = true;
      if (activeCloseFn === close) activeCloseFn = null;
      btn.classList.remove('is-open');
      btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onWinClose);
      window.removeEventListener('scroll', onScroll, true);
      if (immediate) {
        pop.remove();
      } else {
        pop.classList.add('is-closing');
        removeTimer = setTimeout(() => pop.remove(), 165);
      }
    };

    const onWinClose = () => close(true);

    const onOutside = (e) => {
      if (!pop.contains(e.target) && !btn.contains(e.target)) close(false);
    };

    const onScroll = (e) => {
      if (pop.contains(e.target)) return;
      close(true);
    };

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(false);
        btn.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        focusedIdx = (focusedIdx + 1) % optEls.length;
        optEls[focusedIdx]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        focusedIdx = (focusedIdx - 1 + optEls.length) % optEls.length;
        optEls[focusedIdx]?.focus();
      }
    };

    activeCloseFn = close;
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onWinClose);
    window.addEventListener('scroll', onScroll, true);
  };

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (btn.classList.contains('is-open')) {
      activeCloseFn?.(false);
    } else {
      openPopover();
    }
  });

  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!btn.classList.contains('is-open')) openPopover();
    }
  });

  sel.addEventListener('change', syncLabel);
  return btn;
}

export function enhanceCustomSelects(root = document) {
  const selects = root.querySelectorAll('select.set-select');
  selects.forEach((sel) => {
    if (sel.dataset.csInit === '1') return;
    sel.dataset.csInit = '1';
    sel.style.display = 'none';
    const trigger = buildTrigger(sel);
    sel.insertAdjacentElement('afterend', trigger);
  });
}

export function initCustomSelects() {
  enhanceCustomSelects(document);
  if (observerStarted) return;
  observerStarted = true;
  let rafId = 0;
  const observer = new MutationObserver((mutations) => {
    let hasAdded = false;
    for (const m of mutations) {
      if (m.addedNodes && m.addedNodes.length > 0) {
        hasAdded = true;
        break;
      }
    }
    if (!hasAdded || rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      enhanceCustomSelects(document);
    });
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

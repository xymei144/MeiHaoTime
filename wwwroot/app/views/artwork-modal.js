import { escapeHtml, escapeAttr } from '../components/poster-card.js';

export function openArtworkViewer(title, artwork, initialTab = 'posters', opts = {}) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  let activeTab = initialTab;
  let index = 0;
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let dragging = false;
  let startX = 0;
  let startY = 0;

  const resetTransform = () => { scale = 1; tx = 0; ty = 0; };

  const applyTransform = () => {
    const img = modalRoot.querySelector('#art-img');
    if (img) img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
  };

  const draw = () => {
    const list = artwork[activeTab] || [];
    const currentUrl = list[index] || '';
    const tabs = [
      { id: 'posters', label: '海报' },
      { id: 'backdrops', label: '背景' },
      { id: 'logos', label: '标志' }
    ].filter(t => (artwork[t.id] || []).length > 0);

    modalRoot.innerHTML = `
      <div style="position:fixed;inset:0;z-index:950;background:#050608;display:flex;flex-direction:column;">
        <div style="display:flex;align-items:center;justify-content:space-between;padding:16px 24px;padding-right:120px;background:linear-gradient(180deg,rgba(0,0,0,0.75),transparent);position:relative;z-index:2;">
          <div style="display:flex;align-items:center;gap:12px;">
            <button class="circle-icon-btn" id="art-close" aria-label="返回">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <span style="font-size:16px;font-weight:700;">${escapeHtml(title)}</span>
          </div>
          <span style="font-size:13px;color:var(--text-secondary);">${list.length ? `${index + 1} / ${list.length}` : ''}</span>
        </div>

        <div id="art-stage" style="flex:1;display:grid;place-items:center;position:relative;overflow:hidden;padding:16px;cursor:grab;">
          ${currentUrl
            ? `<img id="art-img" src="${escapeAttr(currentUrl)}" style="max-width:100%;max-height:100%;object-fit:contain;border-radius:10px;transition:transform 120ms ease-out;transform:translate(${tx}px,${ty}px) scale(${scale});" alt="" draggable="false" />`
            : `<div style="color:var(--text-secondary);">暂无图片</div>`}
          ${list.length > 1 ? `
            <button class="circle-icon-btn" id="art-prev" style="position:absolute;left:22px;top:50%;transform:translateY(-50%);z-index:3;">‹</button>
            <button class="circle-icon-btn" id="art-next" style="position:absolute;right:22px;top:50%;transform:translateY(-50%);z-index:3;">›</button>
          ` : ''}
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;padding:16px 24px;background:linear-gradient(0deg,rgba(0,0,0,0.8),transparent);">
          <span style="font-size:12px;color:var(--text-muted);">滚轮缩放 · 双击放大 · 拖拽平移</span>
          <div style="display:flex;gap:10px;">
            ${tabs.map(t => `
              <button class="chip-btn ${t.id === activeTab ? 'is-active' : ''}" data-art-tab="${t.id}">${t.label}</button>
            `).join('')}
          </div>
          <div style="display:flex;gap:8px;min-width:120px;justify-content:flex-end;">
            ${opts?.onApplyArtwork && currentUrl ? `
              <button class="chip-btn" id="art-set-poster" style="height:30px;padding:0 12px;font-size:12px;">设为海报</button>
              <button class="chip-btn" id="art-set-backdrop" style="height:30px;padding:0 12px;font-size:12px;">设为背景</button>
            ` : ''}
          </div>
        </div>
      </div>
    `;

    const stage = modalRoot.querySelector('#art-stage');
    stage?.addEventListener('wheel', (e) => {
      e.preventDefault();
      scale = Math.min(4, Math.max(1, scale + (e.deltaY < 0 ? 0.25 : -0.25)));
      if (scale === 1) { tx = 0; ty = 0; }
      applyTransform();
    }, { passive: false });
    stage?.addEventListener('dblclick', () => {
      if (scale > 1) resetTransform();
      else scale = 2.2;
      applyTransform();
    });
    stage?.addEventListener('mousedown', (e) => {
      if (scale <= 1) return;
      dragging = true;
      startX = e.clientX - tx;
      startY = e.clientY - ty;
      stage.style.cursor = 'grabbing';
    });
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);

    modalRoot.querySelector('#art-close')?.addEventListener('click', close);
    modalRoot.querySelector('#art-prev')?.addEventListener('click', (e) => {
      e.stopPropagation();
      resetTransform();
      index = (index - 1 + list.length) % list.length;
      draw();
    });
    modalRoot.querySelector('#art-next')?.addEventListener('click', (e) => {
      e.stopPropagation();
      resetTransform();
      index = (index + 1) % list.length;
      draw();
    });
    modalRoot.querySelector('#art-set-poster')?.addEventListener('click', () => {
      if (currentUrl && opts?.onApplyArtwork) opts.onApplyArtwork('poster', currentUrl);
    });
    modalRoot.querySelector('#art-set-backdrop')?.addEventListener('click', () => {
      if (currentUrl && opts?.onApplyArtwork) opts.onApplyArtwork('backdrop', currentUrl);
    });
    modalRoot.querySelectorAll('[data-art-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        resetTransform();
        activeTab = btn.dataset.artTab;
        index = 0;
        draw();
      });
    });
  };

  function onMove(e) {
    if (!dragging) return;
    tx = e.clientX - startX;
    ty = e.clientY - startY;
    applyTransform();
  }
  function onUp() {
    dragging = false;
    const stage = modalRoot.querySelector('#art-stage');
    if (stage) stage.style.cursor = 'grab';
  }
  function onKey(e) { if (e.key === 'Escape') close(); }
  function close() {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    modalRoot.innerHTML = '';
  }
  window.addEventListener('keydown', onKey);
  draw();
}

import { state, pushRoute, popRoute, pushHistory } from '../core/state.js';
import { findSourceById, resolveJsSourcePlay, buildMediaProxyUrl } from '../core/source-runtime.js';
import { escapeHtml, escapeAttr } from '../components/poster-card.js';
import { showToast } from '../core/bridge.js';

const audioEl = new Audio();
audioEl.preload = 'auto';
window.__mhtPauseBgAudio = () => {
  try {
    if (!audioEl.paused) audioEl.pause();
  } catch { }
};

const MINI_POS_KEY = 'mht_mini_audio_pos';

function loadMiniPos() {
  try {
    const raw = localStorage.getItem(MINI_POS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        docked: Boolean(p.docked),
        x: typeof p.x === 'number' ? p.x : null,
        y: typeof p.y === 'number' ? p.y : null
      };
    }
  } catch { }
  return { docked: false, x: null, y: null };
}

function saveMiniPos(pos) {
  try { localStorage.setItem(MINI_POS_KEY, JSON.stringify(pos)); } catch { }
}

const audioState = {
  item: null,
  queue: [],
  index: 0,
  playing: false,
  currentTime: 0,
  duration: 0,
  rate: 1.0,
  volume: 1.0,
  muted: false,
  sleepTimerId: null,
  sleepLabel: '',
  sleepAfterEpisode: false
};

const SVG = {
  back: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
  play: `<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg>`,
  pause: `<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`,
  prev: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="19 20 9 12 19 4 19 20"/><rect x="5" y="4" width="2.5" height="16" rx="1"/></svg>`,
  next: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 4 15 12 5 20 5 4"/><rect x="16.5" y="4" width="2.5" height="16" rx="1"/></svg>`,
  rew15: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><text x="12" y="15.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="currentColor" stroke="none">15</text></svg>`,
  fwd15: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/><text x="12" y="15.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="currentColor" stroke="none">15</text></svg>`,
  vol: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
  mute: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`,
  radio: `<svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2.2" fill="currentColor"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49"/><path d="M7.76 16.24a6 6 0 0 1 0-8.49"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M4.93 19.07a10 10 0 0 1 0-14.14"/></svg>`,
  disc: `<svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M12 3a9 9 0 0 1 6.36 2.64" opacity="0.5"/></svg>`,
  undock: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>`,
  refresh: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`
};

let onAudioViewUpdate = null;
let miniDragState = null;

function isCurrentTrackLive() {
  const ep = audioState.queue[audioState.index] || {};
  const item = audioState.item || {};
  return Boolean(item.isLive || ep.isLive || (!audioState.duration && audioState.playing));
}

function renderAudioCoverHtml(cover, title, isLive, isPlaying, small = false) {
  const initial = escapeHtml((String(title || '音').trim()[0] || '音').toUpperCase());
  const fallbackIcon = small
    ? `<span style="font-size:13px;font-weight:700;">${initial}</span>`
    : (isLive ? SVG.radio : SVG.disc);
  return `
    <div class="aud-cover-fallback ${isPlaying ? 'is-playing' : ''}">
      ${fallbackIcon}
      ${!small ? `<div class="aud-wave-bars ${isPlaying ? 'is-playing' : ''}"><span></span><span></span><span></span><span></span><span></span></div>` : ''}
    </div>
    ${cover ? `<img class="aud-cover-img" src="${escapeAttr(cover)}" alt="" onerror="this.style.display='none'" />` : ''}
  `;
}

audioEl.addEventListener('timeupdate', () => {
  audioState.currentTime = audioEl.currentTime || 0;
  audioState.duration = isFinite(audioEl.duration) ? audioEl.duration : 0;
  if (onAudioViewUpdate) onAudioViewUpdate();
  updateMiniBarProgress();
});

audioEl.addEventListener('play', () => {
  audioState.playing = true;
  if (onAudioViewUpdate) onAudioViewUpdate();
  updateMiniBar();
});

audioEl.addEventListener('pause', () => {
  audioState.playing = false;
  if (onAudioViewUpdate) onAudioViewUpdate();
  updateMiniBar();
});

audioEl.addEventListener('ended', () => {
  if (audioState.sleepAfterEpisode) {
    audioState.sleepAfterEpisode = false;
    audioState.sleepLabel = '';
    showToast('本期已播完，已停止播放');
    if (onAudioViewUpdate) onAudioViewUpdate();
    updateMiniBar();
    return;
  }
  if (audioState.index < audioState.queue.length - 1) {
    playAudioTrack(audioState.item, audioState.queue, audioState.index + 1);
  }
});

window.addEventListener('mht:sidebar-rendered', () => {
  updateMiniBar();
});

export async function playAudioTrack(item, queue, index = 0) {
  audioState.item = item;
  audioState.queue = queue || [];
  audioState.index = index;
  const ep = audioState.queue[index];
  if (!ep) return;

  pushHistory(item);

  let streamUrl = ep.url || '';
  let headers = ep.headers || {};

  if (!streamUrl && ep.link) {
    try {
      const src = findSourceById(item.sourceId);
      if (src) {
        const sources = await resolveJsSourcePlay(src, ep);
        if (sources.length > 0) {
          streamUrl = sources[0].url;
          headers = sources[0].headers || {};
        }
      }
    } catch (e) {
      showToast(`解析音频失败: ${e.message}`);
    }
  }

  if (!streamUrl) {
    showToast('未获取到可播放的音频流');
    return;
  }

  audioEl.src = buildMediaProxyUrl(streamUrl, headers);
  audioEl.playbackRate = audioState.rate;
  audioEl.volume = audioState.muted ? 0 : audioState.volume;
  audioEl.play().catch(() => {});
  updateMiniBar();
}

export function renderAudioPlayer(root, params) {
  if (params?.item && (!audioState.item || audioState.item.id !== params.item.id || params.forceStart)) {
    playAudioTrack(params.item, params.episodes || [], params.episodeIndex || 0);
  }

  let queueOpen = false;
  root._cleanupAudioKeys?.();

  const onKeyDown = (e) => {
    if (state.route?.name !== 'audio') return;
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (audioEl.paused) audioEl.play();
      else audioEl.pause();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onAudioViewUpdate = null;
      popRoute();
    } else if (e.key === 'ArrowLeft' && !isCurrentTrackLive()) {
      e.preventDefault();
      audioEl.currentTime = Math.max(0, audioEl.currentTime - 15);
    } else if (e.key === 'ArrowRight' && !isCurrentTrackLive() && audioState.duration > 0) {
      e.preventDefault();
      audioEl.currentTime = Math.min(audioState.duration, audioEl.currentTime + 15);
    }
  };
  document.addEventListener('keydown', onKeyDown);
  root._cleanupAudioKeys = () => document.removeEventListener('keydown', onKeyDown);

  const draw = () => {
    const item = audioState.item || params?.item || {};
    const ep = audioState.queue[audioState.index] || {};
    const cover = ep.poster || item.poster || '';
    const isLive = isCurrentTrackLive();
    const mainTitle = ep.title || item.title || '音频';
    const subRaw = item.title && item.title !== mainTitle
      ? item.title
      : (item.subtitle || (isLive ? '网络实时电台流' : '音频播放中'));

    root.innerHTML = `
      <div class="aud-stage">
        ${cover ? `<div class="aud-bg-blur" style="background-image:url('${escapeAttr(cover)}')"></div>` : '<div class="aud-bg-ambient"></div>'}
        <div class="aud-topbar">
          <div style="display:flex;align-items:center;gap:12px;">
            <button class="circle-icon-btn" id="aud-back" aria-label="返回" title="返回 (Esc)">
              ${SVG.back}
            </button>
            <span style="font-size:15px;font-weight:700;">正在播放</span>
            ${isLive ? `<span class="aud-live-badge"><span class="aud-live-dot"></span>LIVE 直播中</span>` : ''}
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            ${isLive ? `<button class="chip-btn" id="aud-reload" style="height:34px;display:inline-flex;align-items:center;gap:6px;">${SVG.refresh}<span>重连</span></button>` : ''}
            <button class="chip-btn" id="aud-sleep" style="height:34px;">${audioState.sleepLabel || '定时关闭'}</button>
            ${!isLive ? `<button class="chip-btn" id="aud-rate" style="height:34px;">${audioState.rate}x</button>` : ''}
            <button class="chip-btn ${queueOpen ? 'is-active' : ''}" id="aud-queue-btn" style="height:34px;">队列 (${audioState.queue.length})</button>
          </div>
        </div>

        <div class="aud-main-body">
          <div class="aud-player-col">
            <div class="aud-cover-box ${audioState.playing ? 'is-playing' : ''}">
              ${renderAudioCoverHtml(cover, mainTitle, isLive, audioState.playing, false)}
            </div>

            <div class="aud-titles">
              <h1 title="${escapeAttr(mainTitle)}">${escapeHtml(mainTitle)}</h1>
              <div class="aud-sub">${escapeHtml(subRaw)}</div>
            </div>

            ${isLive ? `
              <div class="aud-live-bar-row">
                <span id="aud-cur" class="aud-time-num">已听 ${fmt(audioState.currentTime)}</span>
                <div class="aud-live-track"><div class="aud-live-track-glow ${audioState.playing ? 'is-playing' : ''}"></div></div>
                <span id="aud-dur" class="aud-time-live">LIVE</span>
              </div>
            ` : `
              <div class="aud-seek-row">
                <span id="aud-cur" class="aud-time-num">${fmt(audioState.currentTime)}</span>
                <input id="aud-seek" class="player-seek" type="range" min="0" max="${audioState.duration || 100}" value="${audioState.currentTime}" step="1" />
                <span id="aud-dur" class="aud-time-num">${audioState.duration ? fmt(audioState.duration) : '00:00'}</span>
              </div>
            `}

            <div class="aud-controls-row">
              ${!isLive ? `<button class="circle-icon-btn" id="aud-rew" title="快退 15 秒 (←)">${SVG.rew15}</button>` : ''}
              <button class="circle-icon-btn" id="aud-prev" title="上一首" ${audioState.index <= 0 ? 'disabled style="opacity:0.4;"' : ''}>${SVG.prev}</button>
              <button class="circle-icon-btn aud-play-hero" id="aud-toggle" title="播放/暂停 (Space)">${audioState.playing ? SVG.pause : SVG.play}</button>
              <button class="circle-icon-btn" id="aud-next" title="下一首" ${audioState.index >= audioState.queue.length - 1 ? 'disabled style="opacity:0.4;"' : ''}>${SVG.next}</button>
              ${!isLive ? `<button class="circle-icon-btn" id="aud-fwd" title="快进 15 秒 (→)">${SVG.fwd15}</button>` : ''}
            </div>

            <div class="aud-vol-row">
              <button class="circle-icon-btn" id="aud-mute" style="width:30px;height:30px;" title="静音">${audioState.muted || audioState.volume === 0 ? SVG.mute : SVG.vol}</button>
              <input id="aud-vol" class="player-seek" type="range" min="0" max="1" step="0.02" value="${audioState.muted ? 0 : audioState.volume}" style="width:140px;" />
              <span id="aud-vol-pct" style="font-size:11.5px;color:var(--text-secondary);min-width:34px;text-align:right;font-variant-numeric:tabular-nums;">${Math.round((audioState.muted ? 0 : audioState.volume) * 100)}%</span>
            </div>
          </div>

          ${queueOpen ? `
            <div class="grouped-card aud-queue-panel">
              ${audioState.queue.map((q, i) => `
                <div class="grouped-row ${i === audioState.index ? 'is-selected' : ''}" data-aud-idx="${i}">
                  <div class="row-main">
                    <div class="row-title" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(q.title)}</div>
                    ${q.subtitle ? `<div class="row-sub">${escapeHtml(q.subtitle)}</div>` : ''}
                  </div>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </div>
      </div>
    `;

    root.querySelector('#aud-back')?.addEventListener('click', () => {
      root._cleanupAudioKeys?.();
      onAudioViewUpdate = null;
      popRoute();
    });
    root.querySelector('#aud-toggle')?.addEventListener('click', () => {
      if (audioEl.paused) audioEl.play();
      else audioEl.pause();
    });
    root.querySelector('#aud-reload')?.addEventListener('click', () => {
      showToast('正在重新连接电台...');
      playAudioTrack(audioState.item, audioState.queue, audioState.index);
    });
    root.querySelector('#aud-rew')?.addEventListener('click', () => { audioEl.currentTime = Math.max(0, audioEl.currentTime - 15); });
    root.querySelector('#aud-fwd')?.addEventListener('click', () => { audioEl.currentTime = Math.min(audioEl.duration || 0, audioEl.currentTime + 15); });
    root.querySelector('#aud-prev')?.addEventListener('click', () => {
      if (audioState.index > 0) playAudioTrack(audioState.item, audioState.queue, audioState.index - 1);
    });
    root.querySelector('#aud-next')?.addEventListener('click', () => {
      if (audioState.index < audioState.queue.length - 1) playAudioTrack(audioState.item, audioState.queue, audioState.index + 1);
    });
    root.querySelector('#aud-seek')?.addEventListener('input', (e) => {
      if (audioState.duration > 0) audioEl.currentTime = Number(e.target.value);
    });
    root.querySelector('#aud-mute')?.addEventListener('click', () => {
      audioState.muted = !audioState.muted;
      audioEl.volume = audioState.muted ? 0 : audioState.volume;
      draw();
    });
    root.querySelector('#aud-vol')?.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      audioState.volume = v;
      audioState.muted = v <= 0.001;
      audioEl.volume = v;
      const pctEl = root.querySelector('#aud-vol-pct');
      if (pctEl) pctEl.textContent = `${Math.round(v * 100)}%`;
      const muteBtn = root.querySelector('#aud-mute');
      if (muteBtn) muteBtn.innerHTML = audioState.muted ? SVG.mute : SVG.vol;
    });
    root.querySelector('#aud-rate')?.addEventListener('click', () => {
      const rates = [1.0, 1.25, 1.5, 2.0, 0.75];
      audioState.rate = rates[(rates.indexOf(audioState.rate) + 1) % rates.length];
      audioEl.playbackRate = audioState.rate;
      draw();
    });
    root.querySelector('#aud-sleep')?.addEventListener('click', () => {
      const opts = ['', '15分钟', '30分钟', '45分钟', '60分钟', '播完本期'];
      const curIdx = opts.indexOf(audioState.sleepLabel || '');
      const next = opts[(curIdx + 1) % opts.length];
      clearTimeout(audioState.sleepTimerId);
      audioState.sleepAfterEpisode = false;
      if (next === '播完本期') {
        audioState.sleepLabel = next;
        audioState.sleepAfterEpisode = true;
        showToast('将在播完本期后停止播放');
      } else if (next) {
        const mins = parseInt(next, 10);
        audioState.sleepLabel = next;
        audioState.sleepTimerId = setTimeout(() => { audioEl.pause(); audioState.sleepLabel = ''; showToast('定时关闭已暂停播放'); }, mins * 60000);
        showToast(`将在 ${mins} 分钟后停止播放`);
      } else {
        audioState.sleepLabel = '';
        showToast('已取消定时关闭');
      }
      draw();
    });
    root.querySelector('#aud-queue-btn')?.addEventListener('click', () => {
      queueOpen = !queueOpen;
      draw();
    });
    root.querySelectorAll('[data-aud-idx]').forEach(row => {
      row.addEventListener('click', () => {
        playAudioTrack(audioState.item, audioState.queue, Number(row.dataset.audIdx));
      });
    });
  };

  onAudioViewUpdate = () => {
    const cur = root.querySelector('#aud-cur');
    const dur = root.querySelector('#aud-dur');
    const seek = root.querySelector('#aud-seek');
    const tog = root.querySelector('#aud-toggle');
    const coverBox = root.querySelector('.aud-cover-box');
    const waves = root.querySelector('.aud-wave-bars');
    if (cur) cur.textContent = isCurrentTrackLive() ? `已听 ${fmt(audioState.currentTime)}` : fmt(audioState.currentTime);
    if (dur && !isCurrentTrackLive()) dur.textContent = audioState.duration ? fmt(audioState.duration) : '00:00';
    if (seek && audioState.duration > 0) {
      seek.max = String(audioState.duration);
      seek.value = String(audioState.currentTime);
    }
    if (tog) tog.innerHTML = audioState.playing ? SVG.pause : SVG.play;
    if (coverBox) coverBox.classList.toggle('is-playing', audioState.playing);
    if (waves) waves.classList.toggle('is-playing', audioState.playing);
  };

  draw();
}

function getMiniProgressPct() {
  if (audioState.duration > 0) return Math.min(100, Math.round((audioState.currentTime / audioState.duration) * 100));
  return audioState.playing ? 100 : 0;
}

function updateMiniBarProgress() {
  const bar = document.getElementById('mini-audio-bar');
  if (!bar) return;
  const fill = bar.querySelector('.mini-aud-prog-fill');
  if (fill) fill.style.width = `${getMiniProgressPct()}%`;
}

function canDockInSidebar() {
  const dock = document.getElementById('sb-audio-dock');
  const sb = dock?.closest('.pc-sidebar');
  return Boolean(dock && sb && !sb.classList.contains('is-collapsed'));
}

function clampMiniPosition(x, y, width, height) {
  const maxX = Math.max(12, window.innerWidth - width - 12);
  const maxY = Math.max(48, window.innerHeight - height - 12);
  return {
    x: Math.max(12, Math.min(maxX, x)),
    y: Math.max(48, Math.min(maxY, y))
  };
}

export function updateMiniBar() {
  if (miniDragState) return;
  const oldBar = document.getElementById('mini-audio-bar');
  const shouldShow = !!audioState.item && state.route?.name !== 'audio' && state.route?.name !== 'player';

  if (!shouldShow) {
    oldBar?.remove();
    const dock = document.getElementById('sb-audio-dock');
    if (dock) dock.classList.remove('is-drop-ready', 'has-docked');
    return;
  }

  const pos = loadMiniPos();
  const useDock = pos.docked && canDockInSidebar();
  const ep = audioState.queue[audioState.index] || {};
  const cover = ep.poster || audioState.item.poster || '';
  const title = ep.title || audioState.item.title || '音频';
  const isLive = isCurrentTrackLive();
  const pct = getMiniProgressPct();

  const bar = oldBar || document.createElement('div');
  bar.id = 'mini-audio-bar';

  if (useDock) {
    const dock = document.getElementById('sb-audio-dock');
    bar.className = 'mini-aud-docked';
    bar.style.cssText = '';
    dock.classList.add('has-docked');
    dock.classList.remove('is-drop-ready');
    if (bar.parentElement !== dock) dock.appendChild(bar);

    bar.innerHTML = `
      <div class="mini-aud-dock-top">
        <div class="mini-aud-cover">${renderAudioCoverHtml(cover, title, isLive, audioState.playing, true)}</div>
        <div class="mini-aud-meta">
          <div class="mini-aud-title" title="${escapeAttr(title)}">${escapeHtml(title)}</div>
          <div class="mini-aud-sub">${isLive ? '● LIVE 收听中' : (audioState.playing ? '正在播放' : '已暂停')}</div>
        </div>
        <button id="mini-aud-undock" class="mini-aud-icon-btn" title="拖出或浮出到主界面">${SVG.undock}</button>
      </div>
      <div class="mini-aud-dock-bottom">
        <div class="mini-aud-prog-track"><div class="mini-aud-prog-fill ${isLive ? 'is-live' : ''}" style="width:${pct}%"></div></div>
        <div style="display:flex;gap:4px;">
          <button id="mini-aud-tog" class="mini-aud-icon-btn" title="播放/暂停">${audioState.playing ? SVG.pause : SVG.play}</button>
          <button id="mini-aud-cls" class="mini-aud-icon-btn" title="关闭">✕</button>
        </div>
      </div>
    `;
  } else {
    const dock = document.getElementById('sb-audio-dock');
    if (dock) dock.classList.remove('has-docked', 'is-drop-ready');
    bar.className = 'mini-aud-edge-dock';
    const appEl = document.getElementById('app');
    if (bar.parentElement !== appEl) appEl?.appendChild(bar);
    bar.style.cssText = '';

    bar.innerHTML = `
      <div class="mini-aud-eq ${audioState.playing ? '' : 'is-paused'}" aria-hidden="true">
        <span></span><span></span><span></span><span></span>
      </div>
      <div class="mini-aud-edge-expand">
        <span class="mini-aud-float-title" title="${escapeAttr(title)}">${escapeHtml(title)}</span>
        <button id="mini-aud-tog" class="mini-aud-icon-btn" title="播放/暂停">${audioState.playing ? SVG.pause : SVG.play}</button>
        <button id="mini-aud-cls" class="mini-aud-icon-btn" title="关闭">✕</button>
      </div>
    `;
    bar.onpointerdown = null;
    bar.onclick = (e) => {
      if (e.target.closest('#mini-aud-tog')) {
        if (audioEl.paused) audioEl.play();
        else audioEl.pause();
        return;
      }
      if (e.target.closest('#mini-aud-cls')) {
        audioEl.pause();
        audioState.item = null;
        updateMiniBar();
        return;
      }
      pushRoute({ name: 'audio', params: { item: audioState.item } });
    };
    return;
  }

  let dragStartX = 0;
  let dragStartY = 0;
  let barStartLeft = 0;
  let barStartTop = 0;
  let moved = false;

  bar.onpointerdown = (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    const rect = bar.getBoundingClientRect();
    barStartLeft = rect.left;
    barStartTop = rect.top;
    moved = false;
    try { bar.setPointerCapture(e.pointerId); } catch { }

    const onMove = (ev) => {
      const dx = ev.clientX - dragStartX;
      const dy = ev.clientY - dragStartY;
      if (!moved && Math.hypot(dx, dy) < (useDock ? 18 : 6)) return;

      if (!moved) {
        moved = true;
        miniDragState = true;
        if (useDock) {
          bar.className = 'mini-aud-float';
          document.getElementById('app')?.appendChild(bar);
          document.getElementById('sb-audio-dock')?.classList.remove('has-docked');
          bar.style.width = '280px';
          barStartLeft = ev.clientX - 140;
          barStartTop = ev.clientY - 24;
        }
      }

      const curRect = bar.getBoundingClientRect();
      const next = clampMiniPosition(barStartLeft + (ev.clientX - dragStartX), barStartTop + (ev.clientY - dragStartY), curRect.width || 280, curRect.height || 50);
      bar.style.left = `${next.x}px`;
      bar.style.top = `${next.y}px`;

      const dock = document.getElementById('sb-audio-dock');
      if (dock && canDockInSidebar()) {
        const sbRect = dock.closest('.pc-sidebar')?.getBoundingClientRect();
        const overSidebar = sbRect && ev.clientX <= sbRect.right + 28;
        dock.classList.toggle('is-drop-ready', Boolean(overSidebar));
      }
    };

    const onUp = (ev) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try { bar.releasePointerCapture(e.pointerId); } catch { }
      miniDragState = null;

      if (!moved) return;

      const dock = document.getElementById('sb-audio-dock');
      const sbRect = dock?.closest('.pc-sidebar')?.getBoundingClientRect();
      const shouldDock = Boolean(dock && canDockInSidebar() && sbRect && ev.clientX <= sbRect.right + 28);
      dock?.classList.remove('is-drop-ready');

      if (shouldDock) {
        saveMiniPos({ docked: true, x: null, y: null });
      } else {
        const rect2 = bar.getBoundingClientRect();
        saveMiniPos({ docked: false, x: Math.round(rect2.left), y: Math.round(rect2.top) });
      }
      updateMiniBar();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  bar.onclick = (e) => {
    if (moved) { moved = false; return; }
    if (e.target.closest('#mini-aud-tog')) {
      if (audioEl.paused) audioEl.play();
      else audioEl.pause();
      return;
    }
    if (e.target.closest('#mini-aud-cls')) {
      audioEl.pause();
      audioState.item = null;
      updateMiniBar();
      return;
    }
    if (e.target.closest('#mini-aud-undock')) {
      saveMiniPos({ docked: false, x: 256, y: Math.max(80, window.innerHeight - 120) });
      updateMiniBar();
      return;
    }
    pushRoute({ name: 'audio', params: { item: audioState.item } });
  };
}

function fmt(sec) {
  const s = Math.floor(sec || 0);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

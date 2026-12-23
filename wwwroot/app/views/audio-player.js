import { state, pushRoute, popRoute, pushHistory } from '../core/state.js';
import { findSourceById, resolveJsSourcePlay, buildMediaProxyUrl } from '../core/source-runtime.js';
import { escapeHtml, escapeAttr } from '../components/poster-card.js';
import { showToast } from '../core/bridge.js';

const audioEl = new Audio();
audioEl.preload = 'auto';

const audioState = {
  item: null,
  queue: [],
  index: 0,
  playing: false,
  currentTime: 0,
  duration: 0,
  rate: 1.0,
  sleepTimerId: null,
  sleepLabel: '',
  sleepAfterEpisode: false
};

let onAudioViewUpdate = null;

audioEl.addEventListener('timeupdate', () => {
  audioState.currentTime = audioEl.currentTime || 0;
  audioState.duration = isFinite(audioEl.duration) ? audioEl.duration : 0;
  if (onAudioViewUpdate) onAudioViewUpdate();
  updateMiniBar();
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
  audioEl.play().catch(() => {});
  updateMiniBar();
}

export function renderAudioPlayer(root, params) {
  if (params?.item && (!audioState.item || audioState.item.id !== params.item.id || params.forceStart)) {
    playAudioTrack(params.item, params.episodes || [], params.episodeIndex || 0);
  }

  let queueOpen = false;

  const draw = () => {
    const item = audioState.item || params?.item || {};
    const ep = audioState.queue[audioState.index] || {};
    const cover = ep.poster || item.poster || '';

    root.innerHTML = `
      <div style="position:relative;min-height:100%;display:flex;flex-direction:column;overflow:hidden;">
        ${cover ? `<div style="position:absolute;inset:-40px;background:url('${escapeAttr(cover)}') center/cover;filter:blur(65px) brightness(0.32);z-index:0;"></div>` : ''}
        <div style="position:relative;z-index:1;display:flex;align-items:center;justify-content:space-between;padding:18px 24px;padding-right:122px;">
          <div style="display:flex;align-items:center;gap:12px;">
            <button class="circle-icon-btn" id="aud-back" aria-label="返回">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <span style="font-size:15px;font-weight:700;">正在播放</span>
          </div>
          <div style="display:flex;gap:8px;">
            <button class="chip-btn" id="aud-sleep" style="height:34px;">${audioState.sleepLabel || '定时关闭'}</button>
            <button class="chip-btn" id="aud-rate" style="height:34px;">${audioState.rate}x</button>
            <button class="chip-btn ${queueOpen ? 'is-active' : ''}" id="aud-queue-btn" style="height:34px;">队列 (${audioState.queue.length})</button>
          </div>
        </div>

        <div style="position:relative;z-index:1;flex:1;display:flex;align-items:center;justify-content:center;gap:36px;padding:16px 32px 32px;">
          <div style="width:min(440px,100%);display:flex;flex-direction:column;align-items:center;text-align:center;gap:18px;">
            <div style="width:240px;height:240px;border-radius:20px;overflow:hidden;background:var(--bg-surface-2);box-shadow:0 20px 48px rgba(0,0,0,0.55);border:1px solid rgba(255,255,255,0.12);">
              ${cover ? `<img src="${escapeAttr(cover)}" style="width:100%;height:100%;object-fit:cover;" alt="" />` : ''}
            </div>
            <div>
              <h1 style="font-size:20px;font-weight:800;">${escapeHtml(ep.title || item.title || '音频')}</h1>
              <div style="font-size:13px;color:var(--text-secondary);margin-top:4px;">${escapeHtml(item.title || '')}</div>
            </div>

            <div style="width:100%;display:flex;align-items:center;gap:10px;">
              <span id="aud-cur" style="font-size:12px;color:var(--text-secondary);min-width:44px;">${fmt(audioState.currentTime)}</span>
              <input id="aud-seek" class="player-seek" type="range" min="0" max="${audioState.duration || 100}" value="${audioState.currentTime}" step="1" />
              <span id="aud-dur" style="font-size:12px;color:var(--text-secondary);min-width:44px;">${audioState.duration ? fmt(audioState.duration) : 'LIVE'}</span>
            </div>

            <div style="display:flex;align-items:center;gap:18px;">
              <button class="circle-icon-btn" id="aud-rew" title="快退15秒">-15s</button>
              <button class="circle-icon-btn" id="aud-prev" title="上一首">⏮</button>
              <button class="circle-icon-btn" id="aud-toggle" style="width:58px;height:58px;background:var(--accent-primary);color:var(--accent-primary-text);font-size:20px;">${audioState.playing ? '⏸' : '▶'}</button>
              <button class="circle-icon-btn" id="aud-next" title="下一首">⏭</button>
              <button class="circle-icon-btn" id="aud-fwd" title="快进15秒">+15s</button>
            </div>
          </div>

          ${queueOpen ? `
            <div class="grouped-card" style="width:320px;max-height:420px;overflow-y:auto;">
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
      onAudioViewUpdate = null;
      popRoute();
    });
    root.querySelector('#aud-toggle')?.addEventListener('click', () => {
      if (audioEl.paused) audioEl.play();
      else audioEl.pause();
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
    if (cur) cur.textContent = fmt(audioState.currentTime);
    if (dur) dur.textContent = audioState.duration ? fmt(audioState.duration) : 'LIVE';
    if (seek && audioState.duration > 0) {
      seek.max = String(audioState.duration);
      seek.value = String(audioState.currentTime);
    }
    if (tog) tog.textContent = audioState.playing ? '⏸' : '▶';
  };

  draw();
}

export function updateMiniBar() {
  let bar = document.getElementById('mini-audio-bar');
  const shouldShow = !!audioState.item && state.route?.name !== 'audio' && state.route?.name !== 'player';

  if (!shouldShow) {
    bar?.remove();
    return;
  }

  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'mini-audio-bar';
    bar.style.cssText = 'position:fixed;left:50%;bottom:78px;transform:translateX(-50%);z-index:490;display:flex;align-items:center;gap:10px;padding:6px 12px 6px 8px;border-radius:999px;background:rgba(22,25,33,0.92);backdrop-filter:blur(20px);border:1px solid rgba(255,255,255,0.14);box-shadow:0 10px 28px rgba(0,0,0,0.45);cursor:pointer;max-width:340px;';
    document.getElementById('app')?.appendChild(bar);
  }

  const ep = audioState.queue[audioState.index] || {};
  const cover = ep.poster || audioState.item.poster || '';
  bar.innerHTML = `
    ${cover ? `<img src="${escapeAttr(cover)}" style="width:30px;height:30px;border-radius:50%;object-fit:cover;" />` : ''}
    <span style="font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;">${escapeHtml(ep.title || audioState.item.title)}</span>
    <button id="mini-aud-tog" class="circle-icon-btn" style="width:28px;height:28px;font-size:12px;">${audioState.playing ? '⏸' : '▶'}</button>
    <button id="mini-aud-cls" class="circle-icon-btn" style="width:26px;height:26px;font-size:11px;">✕</button>
  `;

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
}

function fmt(sec) {
  const s = Math.floor(sec || 0);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

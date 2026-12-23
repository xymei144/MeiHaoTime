(function () {
  'use strict';
  var name = __MH_CHANNEL__, token = __MH_TOKEN__, bridge = window[name];
  if (!bridge || !bridge.postMessage) return;
  try { delete window[name]; } catch (_) { try { window[name] = undefined; } catch (__) {} }
  var sent = Object.create(null), total = 0, pending = false, started = new WeakSet(), starts = 0;
  function report(value, kind, video) {
    if (!value || total >= 32) return;
    try {
      var url = new URL(value, location.href).href;
      if (!/^https?:\/\//i.test(url) || url.length > 8192) return;
      var ready = video ? video.readyState || 0 : 0;
      var key = kind + ':' + url + ':' + (ready >= 1);
      if (sent[key]) return;
      sent[key] = true; total++;
      var page = /^https?:/i.test(location.href) ? location.href : document.referrer;
      bridge.postMessage(JSON.stringify({token:token, url:url, page:page, kind:kind,
        ready:ready, duration:video && Number.isFinite(video.duration) ? video.duration : 0}));
    } catch (_) {}
  }
  function inspect(video) {
    if (total >= 32) return;
    report(video.currentSrc || video.src, 'element', video);
    try { if (!started.has(video) && starts < 4) { started.add(video); starts++; video.muted = true; var p = video.play(); if (p && p.catch) p.catch(function () {}); } } catch (_) {}
  }
  function scan() {
    pending = false;
    try { document.querySelectorAll('video').forEach(inspect); } catch (_) {}
  }
  function schedule() { if (!pending) { pending = true; setTimeout(scan, 60); } }
  ['loadedmetadata','durationchange','loadstart','playing'].forEach(function (event) {
    document.addEventListener(event, function (e) { if (e.target && e.target.tagName === 'VIDEO') inspect(e.target); }, true);
  });
  document.addEventListener('DOMContentLoaded', scan, {once:true});
  new MutationObserver(schedule).observe(document, {childList:true, subtree:true, attributes:true, attributeFilter:['src']});
  function manifest(url, type) { if (/mpegurl|dash\+xml/i.test(type || '')) report(url, 'manifest'); }
  if (window.fetch) {
    var fetch = window.fetch;
    window.fetch = function () { return fetch.apply(this, arguments).then(function (response) {
      try { manifest(response.url, response.headers.get('content-type')); } catch (_) {}
      return response;
    }); };
  }
  if (window.XMLHttpRequest) {
    var open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function () {
      this.addEventListener('load', function () { try { manifest(this.responseURL, this.getResponseHeader('Content-Type')); } catch (_) {} }, {once:true});
      return open.apply(this, arguments);
    };
  }
  scan();
})();

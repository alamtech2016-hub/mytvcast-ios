/**
 * JavaScript injected into every page (and iframe) of the in-app browser. It reports candidate video URLs to the app:
 *  - <video>/<source> elements (incl. blob: ones, with resolution and duration),
 *  - XHR/fetch requests for media files and playlists (players like hls.js),
 *  - Resource Timing entries (media loaded by the browser itself).
 * Nothing here changes the page. Messages go through window.ReactNativeWebView.postMessage.
 */
export const INJECTED_JS = `
(function () {
  if (window.__tvcast) return;
  window.__tvcast = true;
  var seen = {};
  var MEDIA = /\\.(m3u8?|mpd|mp4|m4v|mkv|webm|mov|avi|mpg|mpeg|wmv|flv)(\\?|#|$)/i;

  function post(o) { try { window.ReactNativeWebView.postMessage(JSON.stringify(o)); } catch (e) {} }

  function report(url, via, extra) {
    if (!url || typeof url !== 'string') return;
    try { url = new URL(url, location.href).href; } catch (e) { return; }
    var key = via + '|' + url;
    if (seen[key]) return;
    seen[key] = 1;
    var m = { type: 'video', url: url, via: via, pageUrl: location.href, title: document.title || '', cookie: document.cookie || '', ua: navigator.userAgent };
    if (extra) for (var k in extra) m[k] = extra[k];
    post(m);
  }

  // requests made by players (hls.js, dash.js, custom loaders)
  var xo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try { if (MEDIA.test(String(url))) report(String(url), 'xhr'); } catch (e) {}
    return xo.apply(this, arguments);
  };
  var of = window.fetch;
  if (of) {
    window.fetch = function (input) {
      try { var u = typeof input === 'string' ? input : (input && input.url); if (u && MEDIA.test(String(u))) report(String(u), 'fetch'); } catch (e) {}
      return of.apply(this, arguments);
    };
  }

  // media the browser itself loaded
  try {
    new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (e) { if (MEDIA.test(e.name) || e.initiatorType === 'video') report(e.name, 'perf'); });
    }).observe({ entryTypes: ['resource'] });
    performance.getEntriesByType('resource').forEach(function (e) { if (MEDIA.test(e.name)) report(e.name, 'perf'); });
  } catch (e) {}

  // <video> elements
  function scan() {
    document.querySelectorAll('video').forEach(function (v) {
      var srcs = [v.currentSrc, v.src];
      v.querySelectorAll('source[src]').forEach(function (s) { srcs.push(s.src); });
      srcs.forEach(function (s) {
        if (s) report(s, 'dom', { width: v.videoWidth || 0, height: v.videoHeight || 0, duration: isFinite(v.duration) ? v.duration : 0 });
      });
    });
  }
  document.addEventListener('loadedmetadata', scan, true);
  document.addEventListener('play', scan, true);
  try { new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] }); } catch (e) {}
  setInterval(scan, 2000);
  scan();
})();
true;
`;

/** A mobile Chrome user agent: many sites serve a different (or no) player to an Android "wv" WebView. */
export const BROWSER_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { INJECTED_JS } from '../src/browserScript.ts';

/** Run the injected script against a tiny fake page and collect what it posts to the app. */
function runPage(videos: any[] = []) {
  const posts: any[] = [];
  const calls: string[] = [];
  const timers: Array<() => void> = [];
  const doc = {
    title: 'Demo page', cookie: 'sid=1',
    documentElement: {},
    querySelectorAll: (sel: string) => (sel === 'video' ? videos : []),
    addEventListener: () => {},
  };
  class XHR { open(_m: string, u: string) { calls.push('xhr-open ' + u); } }
  const ctx: any = {
    window: {} as any, document: doc, location: { href: 'https://site.example/watch/1' }, navigator: { userAgent: 'TestUA' },
    XMLHttpRequest: XHR, URL, JSON, isFinite, Object, String,
    MutationObserver: class { observe() {} },
    PerformanceObserver: class { observe() {} },
    performance: { getEntriesByType: () => [] },
    setInterval: (f: () => void) => { timers.push(f); return 1; },
  };
  ctx.window = ctx;
  ctx.fetch = async (u: any) => { calls.push('fetch ' + (typeof u === 'string' ? u : u.url)); return {}; };
  ctx.window.ReactNativeWebView = { postMessage: (s: string) => posts.push(JSON.parse(s)) };
  vm.createContext(ctx);
  vm.runInContext(INJECTED_JS, ctx);
  return { ctx, posts, calls, timers };
}

const video = (over: object) => ({ currentSrc: '', src: '', videoWidth: 0, videoHeight: 0, duration: NaN, querySelectorAll: () => [], ...over });

test('the injected script is valid JavaScript and reports <video> sources with resolution, duration, page, UA and cookie', () => {
  const { posts } = runPage([video({ currentSrc: 'https://cdn.site.example/v/movie.mp4', videoWidth: 1920, videoHeight: 1080, duration: 3600 })]);
  assert.equal(posts.length, 1);
  assert.deepEqual(
    { ...posts[0] },
    { type: 'video', url: 'https://cdn.site.example/v/movie.mp4', via: 'dom', pageUrl: 'https://site.example/watch/1', title: 'Demo page', cookie: 'sid=1', ua: 'TestUA', width: 1920, height: 1080, duration: 3600 },
  );
});

test('blob: sources and relative URLs are reported absolute / as blob', () => {
  const { posts } = runPage([video({ currentSrc: 'blob:https://site.example/1234' }), video({ src: '/media/clip.mp4' })]);
  assert.deepEqual(posts.map((p) => p.url), ['blob:https://site.example/1234', 'https://site.example/media/clip.mp4']);
});

test('player requests (XHR/fetch) for playlists and media files are reported; other requests are ignored and the originals still run', async () => {
  const { ctx, posts, calls } = runPage();
  const x = new ctx.XMLHttpRequest();
  x.open('GET', 'https://cdn.site.example/live/master.m3u8?token=abc');
  x.open('GET', 'https://cdn.site.example/api/user.json');
  await ctx.fetch('https://cdn.site.example/v/seg.mp4');
  await ctx.fetch('https://cdn.site.example/track.js');
  assert.deepEqual(posts.map((p) => [p.via, p.url]), [['xhr', 'https://cdn.site.example/live/master.m3u8?token=abc'], ['fetch', 'https://cdn.site.example/v/seg.mp4']]);
  assert.equal(calls.length, 4, 'the wrapped XHR/fetch must still call through');
});

test('the same URL is reported once per source, even if the page rescans every 2 seconds', () => {
  const { posts, timers } = runPage([video({ currentSrc: 'https://c.example/a.mp4' })]);
  timers.forEach((t) => { t(); t(); });
  assert.equal(posts.length, 1);
});

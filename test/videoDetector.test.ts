import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, looksLikeVideoUrl as looksLikeVideoRequest, makeItem, mergeItem, dedupeKey, titleFromUrl, isSecondaryPlaylist, visibleItems, headersForPage } from '../src/core/videoDetector.ts';

test('direct MP4 is castable; no note', () => {
  const c = classify('https://cdn.example.com/media/movie.mp4?token=abc');
  assert.deepEqual([c.kind, c.format, c.castable, c.note], ['direct', 'MP4', true, '']);
});

test('MKV and TS files are castable (advertised by the TV)', () => {
  assert.equal(classify('http://nas/film.mkv').castable, true);
  assert.equal(classify('http://nas/rec.m2ts').format, 'MPEG-TS');
});

test('WebM/MOV are castable but flagged as unlisted', () => {
  const c = classify('http://x/clip.webm');
  assert.equal(c.castable, true);
  assert.match(c.note, /not in the TV's advertised/);
});

test('HLS is castable (relayed); DASH is detected but not castable yet', () => {
  assert.deepEqual([classify('https://x/live/master.m3u8').kind, classify('https://x/live/master.m3u8').castable], ['hls', true]);
  assert.equal(classify('https://x/a', 'application/vnd.apple.mpegurl').kind, 'hls');
  assert.equal(classify('https://x/a.mpd').kind, 'dash');
  assert.equal(classify('https://x/a.mpd').castable, false);
});

test('secondary (per-quality/audio) playlists are told apart from the master', () => {
  const sec = ['https://c/v/prog_index.m3u8', 'https://c/stream/720p/index.m3u8', 'https://c/chunklist_w123.m3u8', 'https://c/media_1.m3u8', 'https://c/video_1080p.m3u8', 'https://c/audio/en.m3u8'];
  const pri = ['https://c/master.m3u8', 'https://c/hls/index.m3u8', 'https://c/live/playlist.m3u8', 'https://c/v/abc123.m3u8'];
  for (const u of sec) assert.equal(isSecondaryPlaylist(u), true, u);
  for (const u of pri) assert.equal(isSecondaryPlaylist(u), false, u);
  assert.equal(makeItem('https://c/v/prog_index.m3u8', {}).secondary, true);
  assert.equal(makeItem('https://c/movie.mp4', {}).secondary, false);
});

test('blob: and non-http URLs are never castable', () => {
  const b = classify('blob:https://site.com/1234-5678');
  assert.deepEqual([b.kind, b.castable], ['blob', false]);
  assert.equal(classify('data:video/mp4;base64,AAAA').castable, false);
});

test('content-type wins over a misleading extension', () => {
  assert.equal(classify('https://x/download.php', 'video/mp4').kind, 'direct');
  assert.equal(classify('https://x/video.bin', 'video/x-matroska').format, 'MKV');
});

test('network sniffer ignores HLS segments, images and tiny clips but keeps manifests', () => {
  assert.equal(looksLikeVideoRequest('https://x/seg-001.ts', 'video/mp2t'), false);
  assert.equal(looksLikeVideoRequest('https://x/frag.m4s', 'video/mp4'), false);
  assert.equal(looksLikeVideoRequest('https://x/thumb.jpg', 'image/jpeg'), false);
  assert.equal(looksLikeVideoRequest('https://x/ad.mp4', 'video/mp4', 50_000), false);
  assert.equal(looksLikeVideoRequest('https://x/movie.mp4', 'video/mp4', 50_000_000), true);
  assert.equal(looksLikeVideoRequest('https://x/master.m3u8', 'application/x-mpegURL', 400), true);
  assert.equal(looksLikeVideoRequest('https://x/page.html', 'text/html'), false);
});

test('merge: same stream with different tokens collapses; fresh URL and richer metadata win', () => {
  const net = makeItem('https://cdn.x/v/movie.mp4?token=old', { size: 5_000_000, contentType: 'video/mp4', title: 'movie' });
  const dom = makeItem('https://cdn.x/v/movie.mp4?token=new', { title: 'My Movie - Site', width: 1920, height: 1080, duration: 3600 });
  const merged = mergeItem(mergeItem([], net), dom);
  assert.equal(merged.length, 1);
  const m = merged[0];
  assert.equal(m.url, 'https://cdn.x/v/movie.mp4?token=new');
  assert.equal(m.title, 'My Movie - Site');
  assert.equal(m.size, 5_000_000);
  assert.equal(m.height, 1080);
  assert.equal(dedupeKey(net.url), dedupeKey(dom.url));
});

test('merge caps the list size', () => {
  let list: ReturnType<typeof mergeItem> = [];
  for (let i = 0; i < 60; i++) list = mergeItem(list, makeItem(`https://x/v${i}.mp4`, {}), 40);
  assert.equal(list.length, 40);
});


test('captured request headers survive a later DOM report that only guesses a Referer', () => {
  const net = makeItem('https://cdn.x/v/movie.mp4?t=1', { size: 9e6, headers: { referer: 'https://site/p', cookie: 'a=b', 'user-agent': 'UA' } });
  const dom = makeItem('https://cdn.x/v/movie.mp4?t=1', { headers: { referer: 'https://site/p' } });
  const m = mergeItem(mergeItem([], net), dom)[0];
  assert.deepEqual(Object.keys(m.headers ?? {}).sort(), ['cookie', 'referer', 'user-agent']);
  assert.equal(makeItem('https://x/a.mp4', { headers: {} }).headers, null);
});

test('only the master playlist is listed when it is present; secondary ones show up if it is not', () => {
  const master = makeItem('https://c/live/master.m3u8', {});
  const v720 = makeItem('https://c/live/720p/index.m3u8', {});
  const audio = makeItem('https://c/live/audio/en.m3u8', {});
  assert.deepEqual(visibleItems([v720, audio, master]).map((i) => i.url), ['https://c/live/master.m3u8']);
  assert.equal(visibleItems([v720, audio]).length, 2);
});

test('headers for a page: Referer + UA always, cookie only for the same site, Origin for HLS', () => {
  const same = headersForPage('https://www.site.com/watch/1', 'https://cdn.site.com/v/master.m3u8', 'a=b', 'UA');
  assert.deepEqual(same, { referer: 'https://www.site.com/watch/1', 'user-agent': 'UA', cookie: 'a=b', origin: 'https://www.site.com' });
  const cross = headersForPage('https://www.site.com/watch/1', 'https://other-cdn.net/v.mp4', 'a=b', 'UA');
  assert.deepEqual(cross, { referer: 'https://www.site.com/watch/1', 'user-agent': 'UA' });
  assert.deepEqual(headersForPage('about:blank', 'https://x/v.mp4', '', ''), {});
});

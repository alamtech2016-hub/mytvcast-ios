/**
 * Cast flow when the phone relay is involved: https, browser headers, "route through phone", HLS and the LG quirks.
 * (The relay server itself is Kotlin and has its own end-to-end test over real HTTP.)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeRenderer, startMediaServer } from './fakeRenderer.ts';
import { fetchDevice } from '../src/core/discovery.ts';
import { DlnaRenderer } from '../src/core/renderer.ts';
import { castUrl, getStatus, HLS_MIME, type RelayPort, type RelayStats } from '../src/core/cast.ts';
import { CastError } from '../src/core/urlCheck.ts';

class FakeRelay implements RelayPort {
  published: any[] = [];
  s: RelayStats = { hits: 0, segHits: 0, lastSegAt: 0 };
  async publish(o: any) {
    this.published.push(o);
    const token = `tok${this.published.length}`;
    return { url: `http://192.168.0.2:38918/r/${token}/${o.kind === 'hls' ? 'index.m3u8' : 'video.mp4'}`, token };
  }
  async stats() { return this.s; }
}

let fake: FakeRenderer;
let media: Awaited<ReturnType<typeof startMediaServer>>;
let tv: DlnaRenderer;
let relay: FakeRelay;
const mk = (extra: object = {}) => ({ checkFetch: fetch as any, allowLocal: true, tvIp: '192.168.0.50', relay, sleep: async () => {}, ...extra });

// a stand-in for an https origin (no real network in tests)
const httpsStub = (async (u: string) => ({ status: 200, url: u, headers: { get: (n: string) => (n === 'content-type' ? 'video/mp4' : n === 'accept-ranges' ? 'bytes' : null) }, text: async () => '' })) as any;

test.before(async () => {
  fake = await new FakeRenderer().start();
  media = await startMediaServer();
  const device = await fetchDevice(fake.location);
  tv = new DlnaRenderer(device!.avTransport, undefined, 400);
});
test.after(async () => { media.server.close(); await fake.stop(); });
test.beforeEach(() => {
  fake.calls.length = 0;
  fake.opts = { rejectMetadata: false, failPlayback: false, play701Times: 0, stallState: 0, rejectMime: '', lgHls: false };
  relay = new FakeRelay();
});

test('https video: the TV is given the relay URL, never the https URL', async () => {
  const r = await castUrl(tv, { url: 'https://cdn.example.com/a/movie.mp4?tok=1', title: 'Movie' }, mk({ checkFetch: httpsStub }));
  assert.equal(r.via, 'relay');
  assert.equal(r.state, 'playing');
  assert.equal(relay.published[0].url, 'https://cdn.example.com/a/movie.mp4?tok=1');
  assert.equal(relay.published[0].kind, 'file');
  assert.equal(relay.published[0].tvIp, '192.168.0.50');
  const set = fake.callsOf('SetAVTransportURI')[0];
  assert.equal(set.args.CurrentURI, 'http://192.168.0.2:38918/r/tok1/video.mp4');
  assert.ok(!set.args.CurrentURIMetaData.includes('cdn.example.com'));
});

test('browser headers go to the relay (allow-listed), and NEVER to the TV', async () => {
  const r = await castUrl(tv, { url: `${media.base}/video.mp4`, headers: { Referer: 'https://site.example/p', Cookie: 'sid=secret', 'X-Evil': 'x', 'user-agent': 'UA' } }, mk());
  assert.equal(r.via, 'relay');
  assert.deepEqual(relay.published[0].headers, { referer: 'https://site.example/p', cookie: 'sid=secret', 'user-agent': 'UA' });
  assert.ok(!JSON.stringify(fake.calls).includes('secret'));
});

test('"route through phone" sends even a plain http video through the relay; off keeps it direct', async () => {
  const on = await castUrl(tv, { url: `${media.base}/video.mp4`, routeThroughPhone: true }, mk());
  assert.equal(on.via, 'relay');
  fake.calls.length = 0;
  const off = await castUrl(tv, { url: `${media.base}/video.mp4` }, mk());
  assert.equal(off.via, 'direct');
  assert.equal(fake.callsOf('SetAVTransportURI')[0].args.CurrentURI, `${media.base}/video.mp4`);
});

test('without a relay (iPhone) a source that needs it is refused clearly, before the TV is touched', async () => {
  await assert.rejects(castUrl(tv, { url: 'https://cdn.example.com/v.mp4' }, mk({ checkFetch: httpsStub, relay: undefined })), (e: any) => e.code === 'RELAY_UNAVAILABLE');
  assert.equal(fake.calls.length, 0);
});

test('HLS on the LG: Play refused (701), state stuck at TRANSITIONING -> playing is inferred from segment downloads', async () => {
  fake.opts.lgHls = true;
  relay.s = { hits: 5, segHits: 3, lastSegAt: Date.now() };
  const r = await castUrl(tv, { url: `${media.base}/master.m3u8`, headers: { referer: 'https://site.example/' } }, mk());
  assert.equal(r.kind, 'hls');
  assert.equal(r.via, 'relay');
  assert.equal(r.state, 'playing');
  assert.equal(r.inferred, true);
  assert.equal(relay.published[0].kind, 'hls');
  assert.equal(relay.published[0].mime, HLS_MIME);
  assert.equal(fake.callsOf('SetAVTransportURI').length, 1);
  const set = fake.callsOf('SetAVTransportURI')[0];
  assert.match(set.args.CurrentURI, /index\.m3u8$/);
  assert.match(set.args.CurrentURIMetaData, /protocolInfo="http-get:\*:application\/vnd\.apple\.mpegurl:DLNA\.ORG_OP=00/);

  const st = await getStatus(tv, { relay, token: r.token! });
  assert.deepEqual([st.state, st.inferred], ['playing', true]);
  relay.s.lastSegAt = Date.now() - 60_000; // the TV stopped downloading
  assert.equal((await getStatus(tv, { relay, token: r.token! })).state, 'buffering');
});

test('HLS: DRM, non-playlists and DASH are refused before the TV is touched; live gets a warning', async () => {
  await assert.rejects(castUrl(tv, { url: `${media.base}/drm.m3u8` }, mk()), (e: any) => e.code === 'HLS_DRM');
  await assert.rejects(castUrl(tv, { url: `${media.base}/badlist.m3u8` }, mk()), (e: any) => e.code === 'HLS_INVALID');
  await assert.rejects(castUrl(tv, { url: `${media.base}/manifest.mpd` }, mk()), (e: any) => e.code === 'UNSUPPORTED_FORMAT');
  assert.equal(fake.calls.length, 0);
  fake.opts.lgHls = true;
  relay.s = { hits: 3, segHits: 2, lastSegAt: Date.now() };
  const live = await castUrl(tv, { url: `${media.base}/live.m3u8` }, mk());
  assert.ok(live.warnings.some((w) => /Live stream/.test(w)));
});

test('a TV that rejects the first HLS MIME gets the alternative spelling', async () => {
  fake.opts.rejectMime = 'application/vnd.apple.mpegurl';
  relay.s = { hits: 3, segHits: 2, lastSegAt: Date.now() };
  fake.opts.lgHls = true;
  const r = await castUrl(tv, { url: `${media.base}/master.m3u8` }, mk());
  assert.equal(r.method, 'metadata-x-mpegurl');
});

test('TV never contacts the relay -> clear "cannot reach the phone" error; if it did, it is a plain playback failure', async () => {
  fake.opts.failPlayback = true;
  await assert.rejects(castUrl(tv, { url: `${media.base}/video.mp4`, routeThroughPhone: true }, mk()), (e: any) => e instanceof CastError && e.code === 'TV_CANNOT_REACH_PHONE' && /isolat/i.test(e.message));
  relay = new FakeRelay();
  relay.s = { hits: 4, segHits: 0, lastSegAt: 0 };
  await assert.rejects(castUrl(tv, { url: `${media.base}/video.mp4`, routeThroughPhone: true }, mk()), (e: any) => e.code === 'PLAYBACK_FAILED');
});

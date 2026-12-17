import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeRenderer, startMediaServer } from './fakeRenderer.ts';
import { fetchDevice } from '../src/core/discovery.ts';
import { DlnaRenderer } from '../src/core/renderer.ts';
import { castUrl, getStatus } from '../src/core/cast.ts';
import { CastError } from '../src/core/urlCheck.ts';

let fake: FakeRenderer;
let media: Awaited<ReturnType<typeof startMediaServer>>;
let tv: DlnaRenderer;

const deps = { checkFetch: fetch as any, allowLocal: true };

test.before(async () => {
  fake = await new FakeRenderer().start();
  media = await startMediaServer();
  const device = await fetchDevice(fake.location);
  assert.ok(device, 'fake TV must be recognised as a renderer');
  tv = new DlnaRenderer(device.avTransport, undefined, 400);
});
test.after(async () => { media.server.close(); await fake.stop(); });
test.beforeEach(() => { fake.calls.length = 0; fake.opts = { rejectMetadata: false, failPlayback: false, play701Times: 0, stallState: 0 }; });

test('cast MP4: exact SOAP sequence Stop -> SetAVTransportURI(+DIDL) -> Play, then playing', async () => {
  const r = await castUrl(tv, { url: `${media.base}/video.mp4?a=1&b=2`, title: 'Tom & Jerry' }, deps);
  assert.equal(r.state, 'playing');
  assert.equal(r.method, 'metadata');
  assert.equal(r.mime, 'video/mp4');
  assert.deepEqual(fake.calls.map((c) => c.action).slice(0, 3), ['Stop', 'SetAVTransportURI', 'Play']);
  const set = fake.callsOf('SetAVTransportURI')[0];
  assert.equal(set.args.CurrentURI, `${media.base}/video.mp4?a=1&b=2`);
  assert.match(set.args.CurrentURIMetaData, /<dc:title>Tom &amp; Jerry<\/dc:title>/);
  assert.match(set.args.CurrentURIMetaData, /protocolInfo="http-get:\*:video\/mp4:DLNA\.ORG_OP=01/);
});

test('TV rejecting DIDL metadata -> automatic retry without metadata', async () => {
  fake.opts.rejectMetadata = true;
  const r = await castUrl(tv, { url: `${media.base}/video.mp4` }, deps);
  assert.equal(r.method, 'no-metadata');
  assert.equal(r.state, 'playing');
  assert.equal(fake.callsOf('SetAVTransportURI').length, 2);
});

test('TV answering 701 (not ready) on Play is retried', async () => {
  fake.opts.play701Times = 2;
  const r = await castUrl(tv, { url: `${media.base}/video.mp4` }, deps);
  assert.equal(r.state, 'playing');
  assert.equal(fake.callsOf('Play').length, 3);
});

test('TV that accepts the URL but never plays is a failure, not a success', async () => {
  fake.opts.failPlayback = true;
  await assert.rejects(castUrl(tv, { url: `${media.base}/video.mp4` }, deps), (e: any) => e instanceof CastError && e.code === 'PLAYBACK_FAILED');
});

test('a TV that stops answering while opening the stream is waited for, and the cast is NOT restarted', async () => {
  fake.opts.stallState = 2;
  const r = await castUrl(tv, { url: `${media.base}/video.mp4` }, deps);
  assert.equal(r.state, 'playing');
  assert.equal(fake.callsOf('SetAVTransportURI').length, 1);
});

test('URL problems fail BEFORE the TV is touched, with specific codes', async () => {
  const cases: Array<[string, string]> = [
    ['blob:https://x.com/1', 'URL_BLOB'], ['ftp://x.com/a.mp4', 'URL_INVALID'], ['not a url', 'URL_INVALID'],
    [`${media.base}/forbidden.mp4`, 'URL_FORBIDDEN'], [`${media.base}/gone.mp4`, 'URL_NOT_FOUND'], [`${media.base}/page`, 'URL_NOT_VIDEO'],
  ];
  for (const [url, code] of cases) {
    await assert.rejects(castUrl(tv, { url }, deps), (e: any) => e.code === code, `${url} should give ${code}`);
  }
  assert.equal(fake.calls.length, 0);
});

test('localhost URLs are refused (the TV cannot reach the phone itself)', async () => {
  await assert.rejects(castUrl(tv, { url: `${media.base}/video.mp4` }, { checkFetch: fetch as any }), (e: any) => e.code === 'URL_LOOPBACK');
});

test('sources that need the relay are refused honestly for now (https, HLS, browser headers)', async () => {
  const noTv = async (url: string, headers?: Record<string, string>) => castUrl(tv, { url, headers }, { checkFetch: (async (u: string) => ({ status: 200, url: u, headers: { get: (n: string) => (n === 'content-type' ? 'video/mp4' : null) }, text: async () => '' })) as any, allowLocal: true });
  await assert.rejects(noTv('https://cdn.example.com/v.mp4'), (e: any) => e.code === 'NEEDS_RELAY' && /https/.test(e.message));
  await assert.rejects(noTv('http://cdn.example.com/live/master.m3u8'), (e: any) => e.code === 'NEEDS_RELAY' && /HLS/.test(e.message));
  await assert.rejects(noTv('http://cdn.example.com/v.mp4', { referer: 'http://site/' }), (e: any) => e.code === 'NEEDS_RELAY' && /headers/.test(e.message));
  assert.equal(fake.calls.length, 0);
});

test('status: playing with position/duration; unreachable (no throw) when the TV is gone', async () => {
  await castUrl(tv, { url: `${media.base}/video.mp4` }, deps);
  const s = await getStatus(tv);
  assert.deepEqual([s.state, s.position, s.duration], ['playing', 65, 600]);
  await fake.stop();
  const gone = await getStatus(tv);
  assert.equal(gone.state, 'unreachable');
  assert.ok(gone.error);
  fake = await new FakeRenderer().start(); // keep after() happy
});

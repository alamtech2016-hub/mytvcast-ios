import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeRenderer } from './fakeRenderer.ts';
import { discover, relocate, subnetScan, type NativeNet } from '../src/core/discovery.ts';

let fake: FakeRenderer;
test.before(async () => { fake = await new FakeRenderer().start(); });
test.after(async () => { await fake.stop(); });

/** A scripted stand-in for the Kotlin module. */
function native(over: Partial<NativeNet> = {}): NativeNet {
  return {
    ssdpSearch: async () => [],
    tcpProbe: async () => [],
    findOpenHosts: async () => [],
    wifiIp: async () => '127.0.0.9',
    ...over,
  };
}

test('SSDP scan: finds the TV, ignores non-renderers, one entry per physical TV (several responders)', async () => {
  const devices = await discover(native({
    ssdpSearch: async () => [
      { ip: '127.0.0.1', location: fake.location },
      { ip: '127.0.0.1', location: fake.location }, // same TV answering twice
      { ip: '127.0.0.1', location: 'http://127.0.0.1:1/' }, // dead / not a renderer
    ],
  }));
  assert.equal(devices.length, 1);
  assert.equal(devices[0].name, '[LG] webOS TV FAKE');
  assert.equal(devices[0].isLG, true);
  assert.equal(devices[0].id, 'uuid:fake-phone-test');
  assert.equal(devices[0].avTransport.controlURL, `${fake.location}AVTransport/control.xml`);
});

test('multicast blocked: falls back to scanning the subnet for webOS hosts, then probing ports for the UPnP description', async () => {
  const messages: string[] = [];
  const devices = await discover(native({
    findOpenHosts: async (prefix, port) => { assert.equal(prefix, '127.0.0'); assert.equal(port, 3001); return ['127.0.0.1', '127.0.0.9']; },
    tcpProbe: async (host, from, to) => { assert.deepEqual([from, to], [1024, 9999]); return host === '127.0.0.1' ? [22, fake.port] : []; },
  }), undefined, (m) => messages.push(m));
  assert.equal(devices.length, 1);
  assert.equal(devices[0].ip, '127.0.0.1');
  assert.ok(messages.some((m) => /scanning/i.test(m)));
});

test('no Wi-Fi: a clear error instead of a silent empty result', async () => {
  await assert.rejects(subnetScan(native({ wifiIp: async () => null })), /not connected to Wi-Fi/);
});

test('platforms without the native module explain what to do', async () => {
  await assert.rejects(discover(null), /manually/);
});

test('relocate: the saved address is stale (TV restarted: new port/IP) -> found again by its UDN via SSDP', async () => {
  const found = await relocate({ id: 'uuid:fake-phone-test', ip: '192.168.100.29' }, native({
    ssdpSearch: async () => [{ ip: '127.0.0.1', location: fake.location }],
  }));
  assert.equal(found?.location, fake.location);
});

test('relocate without multicast: same IP, new port -> found by probing that host', async () => {
  const found = await relocate({ id: 'uuid:fake-phone-test', ip: '127.0.0.1' }, native({ tcpProbe: async () => [fake.port] }));
  assert.equal(found?.id, 'uuid:fake-phone-test');
});

test('relocate gives up cleanly (null) when the TV is not on the network', async () => {
  assert.equal(await relocate({ id: 'uuid:nobody', ip: '10.9.9.9' }, native()), null);
});

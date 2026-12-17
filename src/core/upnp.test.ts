import test from 'node:test';
import assert from 'node:assert/strict';
import { esc, unesc, tag, parseDescription, soapCall, UpnpError, normalizeDescriptionUrl } from './upnp.ts';

const DESC = `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>[LG] webOS TV &amp; Co</friendlyName>
<manufacturer>LG Electronics.</manufacturer><modelName>LG TV</modelName><modelNumber>1.0</modelNumber><UDN>uuid:abc</UDN>
<serviceList>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/AVTransport/abc/control.xml</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/RenderingControl/abc/control.xml</controlURL></service>
</serviceList></device></root>`;

test('escaping round-trips and does not double-decode', () => {
  assert.equal(esc(`a&b<c>"d"'e'`), 'a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;');
  assert.equal(unesc('&amp;lt;'), '&lt;');
  assert.equal(tag('<a:x>1 &amp; 2</a:x>', 'x'), '1 & 2');
});

test('parseDescription resolves relative control URLs against the description location', () => {
  const d = parseDescription(DESC, 'http://192.168.100.29:1233/');
  assert.equal(d.friendlyName, '[LG] webOS TV & Co');
  assert.equal(d.UDN, 'uuid:abc');
  assert.equal(d.avTransport?.controlURL, 'http://192.168.100.29:1233/AVTransport/abc/control.xml');
  assert.equal(d.renderingControl?.serviceType, 'urn:schemas-upnp-org:service:RenderingControl:1');
});

const svc = { serviceType: 'urn:schemas-upnp-org:service:AVTransport:1', controlURL: 'http://tv/c' };

test('soapCall sends the exact SOAP request and parses the response', async () => {
  let seen: any;
  const out = await soapCall(svc, 'GetTransportInfo', { InstanceID: 0 }, 1000, async (url, init) => {
    seen = { url, init };
    return { status: 200, text: async () => '<s:Envelope><s:Body><u:GetTransportInfoResponse xmlns:u="x"><CurrentTransportState>NO_MEDIA_PRESENT</CurrentTransportState><CurrentTransportStatus>OK</CurrentTransportStatus></u:GetTransportInfoResponse></s:Body></s:Envelope>' };
  });
  assert.equal(out.CurrentTransportState, 'NO_MEDIA_PRESENT');
  assert.equal(seen.url, 'http://tv/c');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers.SOAPACTION, '"urn:schemas-upnp-org:service:AVTransport:1#GetTransportInfo"');
  assert.match(seen.init.body, /<InstanceID>0<\/InstanceID>/);
});

test('soapCall escapes argument values and surfaces UPnP faults with their code', async () => {
  let body = '';
  await assert.rejects(
    soapCall(svc, 'SetAVTransportURI', { CurrentURI: 'http://x/a?b=1&c=2' }, 1000, async (_u, init) => {
      body = init.body;
      return { status: 500, text: async () => '<s:Fault><detail><UPnPError><errorCode>716</errorCode><errorDescription>Resource not found</errorDescription></UPnPError></detail></s:Fault>' };
    }),
    (e: any) => e instanceof UpnpError && e.code === 716 && /716/.test(e.message),
  );
  assert.ok(body.includes('b=1&amp;c=2'));
});

test('soapCall times out instead of hanging (the LG stalls while opening a stream)', async () => {
  await assert.rejects(
    soapCall(svc, 'GetTransportInfo', {}, 50, (_u, init) => new Promise((_res, rej) => { init.signal.addEventListener('abort', () => rej(new Error('aborted'))); })),
    /aborted/,
  );
});

test('normalizeDescriptionUrl accepts ip:port and full URLs, rejects a bare IP', () => {
  assert.equal(normalizeDescriptionUrl('192.168.1.5:1233'), 'http://192.168.1.5:1233/');
  assert.equal(normalizeDescriptionUrl(' http://10.0.0.2:5000/desc.xml '), 'http://10.0.0.2:5000/desc.xml');
  assert.throws(() => normalizeDescriptionUrl('192.168.1.5'), /port/);
  assert.throws(() => normalizeDescriptionUrl('   '), /Enter/);
});

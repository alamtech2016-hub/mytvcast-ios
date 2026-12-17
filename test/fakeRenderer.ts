/**
 * Fake LG-like UPnP MediaRenderer + a Range-capable media server, for testing the phone app's core logic in Node.
 * Behaviours mirror what the real LG 50NANO776RA did: DIDL/URL handling, 701 "not ready", stalls while opening a stream.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const NS = 'urn:schemas-upnp-org:service:AVTransport:1';
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const field = (xml: string, name: string) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? unesc(m[1]) : null;
};

export interface Call { action: string; args: Record<string, string> }

export class FakeRenderer {
  calls: Call[] = [];
  state = 'NO_MEDIA_PRESENT';
  uri = '';
  udn = 'uuid:fake-phone-test';
  opts = { rejectMetadata: false, failPlayback: false, play701Times: 0, stallState: 0, rejectMime: '', lgHls: false };
  server!: http.Server;
  port = 0;

  get location() { return `http://127.0.0.1:${this.port}/`; }
  callsOf(action: string) { return this.calls.filter((c) => c.action === action); }

  start(): Promise<this> {
    return new Promise((resolve) => {
      this.server = http.createServer((req, res) => this.handle(req, res));
      this.server.listen(0, '127.0.0.1', () => { this.port = (this.server.address() as AddressInfo).port; resolve(this); });
    });
  }
  stop(): Promise<void> {
    return new Promise((r) => { this.server.closeAllConnections?.(); this.server.close(() => r()); });
  }

  private description() {
    return '<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>' +
      '<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>[LG] webOS TV FAKE</friendlyName>' +
      `<manufacturer>LG Electronics.</manufacturer><modelName>LG TV</modelName><UDN>${this.udn}</UDN><serviceList>` +
      `<service><serviceType>${NS}</serviceType><controlURL>/AVTransport/control.xml</controlURL></service>` +
      '</serviceList></device></root>';
  }

  private fault(res: http.ServerResponse, code: number, desc: string) {
    res.writeHead(500, { 'Content-Type': 'text/xml' });
    res.end(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><detail><UPnPError><errorCode>${code}</errorCode><errorDescription>${desc}</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>`);
  }
  private ok(res: http.ServerResponse, action: string, fields = '') {
    res.writeHead(200, { 'Content-Type': 'text/xml' });
    res.end(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action}Response xmlns:u="${NS}">${fields}</u:${action}Response></s:Body></s:Envelope>`);
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/xml' }); return res.end(this.description()); }
    if (req.method !== 'POST' || !req.url?.startsWith('/AVTransport/control')) { res.writeHead(404); return res.end(); }
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const action = /#(\w+)"?$/.exec(String(req.headers.soapaction ?? ''))?.[1] ?? '';
      const args: Record<string, string> = {};
      for (const k of ['InstanceID', 'CurrentURI', 'CurrentURIMetaData', 'Speed']) { const v = field(body, k); if (v !== null) args[k] = v; }
      this.calls.push({ action, args });
      switch (action) {
        case 'SetAVTransportURI':
          if (this.opts.rejectMetadata && args.CurrentURIMetaData) return this.fault(res, 714, 'Illegal MIME-Type');
          if (this.opts.rejectMime && (args.CurrentURIMetaData || '').includes(this.opts.rejectMime)) return this.fault(res, 714, 'Illegal MIME-Type');
          this.uri = args.CurrentURI;
          // real LG behaviour with HLS: it starts by itself and its DLNA state stays at TRANSITIONING
          this.state = this.opts.lgHls && /\.m3u8$/.test(args.CurrentURI) ? 'TRANSITIONING' : 'STOPPED';
          return this.ok(res, action);
        case 'Play':
          if (this.opts.lgHls && /\.m3u8$/.test(this.uri)) return this.fault(res, 701, 'Transition not available');
          if (this.opts.play701Times > 0) { this.opts.play701Times--; return this.fault(res, 701, 'Transition not available'); }
          this.state = this.opts.failPlayback ? 'STOPPED' : 'PLAYING';
          return this.ok(res, action);
        case 'Pause': this.state = 'PAUSED_PLAYBACK'; return this.ok(res, action);
        case 'Stop': this.state = 'STOPPED'; return this.ok(res, action);
        case 'GetTransportInfo':
          if (this.opts.stallState > 0) { this.opts.stallState--; return void setTimeout(() => res.destroy(), 1500); } // TV busy opening a stream: no answer
          return this.ok(res, action, `<CurrentTransportState>${this.state}</CurrentTransportState><CurrentTransportStatus>OK</CurrentTransportStatus>`);
        case 'GetPositionInfo':
          return this.ok(res, action, '<TrackDuration>00:10:00</TrackDuration><TrackURI></TrackURI><RelTime>00:01:05</RelTime>');
        default: return this.fault(res, 401, 'Invalid Action');
      }
    });
  }
}

/** A tiny "internet": a video with Range support plus failure URLs. */
export function startMediaServer(): Promise<{ server: http.Server; base: string }> {
  const data = Buffer.alloc(200_000, 7);
  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    // HLS fixtures: playlists served as text/plain on purpose
    const pl = (body: string) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(body); };
    if (url.startsWith('/master.m3u8')) return pl('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"\nv/360.m3u8\n');
    if (url.startsWith('/live.m3u8')) return pl('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg.ts\n');
    if (url.startsWith('/drm.m3u8')) return pl('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"\n#EXTINF:6,\na.ts\n#EXT-X-ENDLIST\n');
    if (url.startsWith('/badlist.m3u8')) return pl('<html>not a playlist</html>');
    if (url.startsWith('/forbidden')) { res.writeHead(403); return res.end(); }
    if (url.startsWith('/gone')) { res.writeHead(404); return res.end(); }
    if (url.startsWith('/page')) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html></html>'); }
    const m = /bytes=(\d+)-(\d*)/.exec(String(req.headers.range ?? ''));
    if (m) {
      const s = +m[1]; const e = m[2] ? +m[2] : data.length - 1;
      res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${s}-${e}/${data.length}`, 'Content-Length': e - s + 1, 'Accept-Ranges': 'bytes' });
      return res.end(req.method === 'HEAD' ? undefined : data.subarray(s, e + 1));
    }
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': data.length, 'Accept-Ranges': 'bytes' });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

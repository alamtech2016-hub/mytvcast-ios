/**
 * DIDL-Lite metadata for SetAVTransportURI plus MIME helpers (port of companion/src/services/didl.js).
 *
 * The URL is XML-escaped once inside the DIDL document; soapCall() escapes the whole DIDL string again when it
 * puts it in the SOAP argument.
 */
import { esc } from './upnp.ts';

// Formats the LG webOS renderer advertised in the PC probe (ConnectionManager.GetProtocolInfo).
const EXT_MIME: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', mkv: 'video/x-matroska',
  ts: 'video/mp2t', m2ts: 'video/mp2t', mts: 'video/mp2t',
  avi: 'video/x-msvideo', mpg: 'video/mpeg', mpeg: 'video/mpeg', wmv: 'video/x-ms-wmv',
};

export function extensionOf(urlStr: string): string {
  try {
    const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(urlStr).pathname);
    return m ? m[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

/** Best MIME for the TV: a specific video/* Content-Type, else the file extension, else MP4 (flagged as assumed). */
export function guessMime(urlStr: string, contentType = ''): { mime: string; source: 'content-type' | 'extension' | 'assumed' } {
  const ct = String(contentType).split(';')[0].trim().toLowerCase();
  if (ct.startsWith('video/') && ct !== 'video/quicktime') return { mime: ct, source: 'content-type' };
  const ext = extensionOf(urlStr);
  if (EXT_MIME[ext]) return { mime: EXT_MIME[ext], source: 'extension' };
  return { mime: 'video/mp4', source: 'assumed' };
}

export function buildDidl(o: { title: string; url: string; mime: string; acceptRanges?: boolean }): string {
  const op = o.acceptRanges === false ? '00' : '01'; // 01 = byte-range seeking supported
  const protocolInfo = `http-get:*:${o.mime}:DLNA.ORG_OP=${op};DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000`;
  return (
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/">' +
    `<item id="0" parentID="-1" restricted="1"><dc:title>${esc(o.title || 'My TV Cast')}</dc:title>` +
    '<upnp:class>object.item.videoItem</upnp:class>' +
    `<res protocolInfo="${esc(protocolInfo)}">${esc(o.url)}</res></item></DIDL-Lite>`
  );
}

/**
 * UPnP helpers shared by every screen. Pure TypeScript with NO React Native imports, so the same code
 * is unit-tested in Node (src/core/upnp.test.ts) and runs unchanged on the iPhone.
 *
 * Ported from the PC companion (companion/src/services/upnp.js), which was verified on the real LG TV.
 */

export const esc = (s: string): string =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

// &amp; must be decoded last or "&amp;lt;" would be decoded twice.
export const unesc = (s: string): string =>
  String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** First <name>…</name> (namespace prefix ignored), entity-decoded; null when absent. */
export function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}>`, 'i').exec(xml || '');
  return m ? unesc(m[1].trim()) : null;
}

export interface UpnpService {
  serviceType: string;
  controlURL: string;
}

export interface TvDescription {
  friendlyName: string | null;
  manufacturer: string | null;
  modelName: string | null;
  modelNumber: string | null;
  UDN: string | null;
  deviceType: string | null;
  avTransport: UpnpService | null;
  renderingControl: UpnpService | null;
}

/** Parse a UPnP device description. Relative URLs are resolved against `location` (LG omits URLBase). */
export function parseDescription(xml: string, location: string): TvDescription {
  const services: Array<UpnpService & { id: string }> = [];
  const re = /<service>([\s\S]*?)<\/service>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const serviceType = tag(m[1], 'serviceType');
    const control = tag(m[1], 'controlURL');
    if (serviceType && control) services.push({ id: serviceType, serviceType, controlURL: new URL(control, location).toString() });
  }
  const find = (name: string) => services.find((s) => new RegExp(`:service:${name}:`, 'i').test(s.serviceType)) ?? null;
  const root = /<device>([\s\S]*?)(?:<deviceList>|<\/device>)/i.exec(xml);
  const d = root ? root[1] : xml;
  return {
    friendlyName: tag(d, 'friendlyName'), manufacturer: tag(d, 'manufacturer'), modelName: tag(d, 'modelName'),
    modelNumber: tag(d, 'modelNumber'), UDN: tag(d, 'UDN'), deviceType: tag(d, 'deviceType'),
    avTransport: find('AVTransport'), renderingControl: find('RenderingControl'),
  };
}

/** A SOAP fault from the TV (HTTP 500 + <UPnPError>). `code` is the UPnP error code, e.g. 701, 716. */
export class UpnpError extends Error {
  // explicit fields (not constructor parameter properties): Node's type-stripping test runner rejects those
  action: string;
  code: number | null;
  description: string | null;
  constructor(action: string, code: number | null, description: string | null) {
    super(`TV rejected ${action}${code ? ` (${code}${description ? ' ' + description : ''})` : ''}`);
    this.name = 'UpnpError';
    this.action = action;
    this.code = code;
    this.description = description;
  }
}

export interface FetchResponseLike {
  status: number;
  url?: string;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}
export type FetchLike = (url: string, init?: any) => Promise<FetchResponseLike>;

/** fetch with a hard timeout (the LG can stop answering for several seconds while it opens a stream). */
export async function fetchText(url: string, init: any = {}, timeoutMs = 6000, fetchImpl: FetchLike = fetch as any): Promise<{ status: number; body: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    return { status: res.status, body: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

/** Call one UPnP action; returns the response fields. Throws UpnpError on a SOAP fault. */
export async function soapCall(
  service: UpnpService, action: string, args: Record<string, string | number> = {}, timeoutMs = 6000, fetchImpl: FetchLike = fetch as any,
): Promise<Record<string, string>> {
  const argXml = Object.entries(args).map(([k, v]) => `<${k}>${esc(String(v))}</${k}>`).join('');
  const body =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${service.serviceType}">${argXml}</u:${action}></s:Body></s:Envelope>`;

  const res = await fetchText(service.controlURL, {
    method: 'POST', body,
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"${service.serviceType}#${action}"` },
  }, timeoutMs, fetchImpl);

  if (res.status >= 400 || /<(?:\w+:)?Fault>/i.test(res.body)) {
    const code = tag(res.body, 'errorCode');
    throw new UpnpError(action, code ? Number(code) : null, tag(res.body, 'errorDescription'));
  }
  const inner = new RegExp(`<(?:[\\w.-]+:)?${action}Response[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${action}Response>`, 'i').exec(res.body);
  const out: Record<string, string> = {};
  const fieldRe = /<([A-Za-z0-9_]+)(?:\s[^>]*)?>([^<]*)<\/\1>/g;
  let f: RegExpExecArray | null;
  while (inner && (f = fieldRe.exec(inner[1]))) out[f[1]] = unesc(f[2]);
  return out;
}

/** Turn what the user typed into a description URL: "192.168.1.5:1233", "http://…" both accepted. */
export function normalizeDescriptionUrl(input: string): string {
  let t = input.trim();
  if (!t) throw new Error('Enter the TV address first.');
  if (!/^https?:\/\//i.test(t)) t = 'http://' + t;
  const u = new URL(t);
  if (!u.port) throw new Error('Add the UPnP port, e.g. 192.168.1.50:1233 (port scan for it comes in the next milestone).');
  if (u.pathname === '') u.pathname = '/';
  return u.toString();
}

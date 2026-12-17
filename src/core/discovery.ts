/**
 * Finding the TV. Mirrors the PC companion (deviceRegistry.js), with a phone-side twist:
 *  1. SSDP multicast (native module, Android) - the normal path, ~4 s.
 *  2. Fallback when multicast is blocked: find LG webOS hosts on the /24 (port 3001 open), then probe their
 *     ports 1024-9999 for the UPnP description (the LG renderer's port is dynamic and the TV ignores unicast SSDP).
 *  3. Re-finding a remembered TV by its UDN after its IP/port changed (DHCP lease, TV restart).
 */
import { fetchText, parseDescription, type FetchLike, type TvDescription, type UpnpService } from './upnp.ts';

/** What the native Android module offers (structural type: keeps this file free of React Native imports). */
export interface NativeNet {
  ssdpSearch(timeoutMs: number, st: string): Promise<Array<{ ip: string; location: string }>>;
  tcpProbe(host: string, from: number, to: number, timeoutMs: number): Promise<number[]>;
  findOpenHosts(prefix: string, port: number, timeoutMs: number): Promise<string[]>;
  wifiIp(): Promise<string | null>;
}

export interface TvDevice {
  id: string;            // UPnP UDN: stable across IP/port changes
  name: string;
  ip: string;
  location: string;      // UPnP description URL (host:port changes after a TV restart)
  manufacturer: string | null;
  modelName: string | null;
  isLG: boolean;
  avTransport: UpnpService;
}

export const MEDIA_RENDERER = 'urn:schemas-upnp-org:device:MediaRenderer:1';

/** Read + parse a description URL. Returns null for anything that cannot play cast URLs. */
export async function fetchDevice(location: string, fetchImpl?: FetchLike, timeoutMs = 4000): Promise<TvDevice | null> {
  try {
    const res = await fetchText(location, {}, timeoutMs, fetchImpl);
    if (res.status !== 200) return null;
    return toDevice(parseDescription(res.body, location), location);
  } catch {
    return null;
  }
}

export function toDevice(d: TvDescription, location: string): TvDevice | null {
  if (!d.avTransport) return null;
  const ip = new URL(location).hostname;
  return {
    id: d.UDN || location, name: d.friendlyName || ip, ip, location,
    manufacturer: d.manufacturer, modelName: d.modelName,
    isLG: /\bLG\b|LGE/i.test(`${d.manufacturer} ${d.friendlyName}`),
    avTransport: d.avTransport,
  };
}

const lgFirst = (a: TvDevice, b: TvDevice) => Number(b.isLG) - Number(a.isLG) || a.name.localeCompare(b.name);

async function devicesFromLocations(locations: string[], fetchImpl?: FetchLike): Promise<TvDevice[]> {
  const unique = [...new Set(locations)];
  const found = (await Promise.all(unique.map((l) => fetchDevice(l, fetchImpl)))).filter((d): d is TvDevice => !!d);
  // one physical TV answers for several UPnP "devices" (MediaRenderer, DIAL, ...): keep one entry per UDN
  return [...new Map(found.map((d) => [d.id, d])).values()].sort(lgFirst);
}

/** Probe one host's high ports for a UPnP description with AVTransport. */
export async function findRendererOnHost(host: string, native: NativeNet, fetchImpl?: FetchLike): Promise<TvDevice | null> {
  const ports = await native.tcpProbe(host, 1024, 9999, 400);
  for (const port of ports) {
    const d = await fetchDevice(`http://${host}:${port}/`, fetchImpl, 2500);
    if (d) return d;
  }
  return null;
}

export type Progress = (message: string) => void;

/** Fallback scan: LG webOS TVs on this /24 (port 3001), then find each one's UPnP port. */
export async function subnetScan(native: NativeNet, fetchImpl?: FetchLike, onProgress?: Progress): Promise<TvDevice[]> {
  const ip = await native.wifiIp();
  if (!ip) throw new Error('This phone is not connected to Wi-Fi.');
  const prefix = ip.split('.').slice(0, 3).join('.');
  onProgress?.(`Looking for LG TVs on ${prefix}.x …`);
  const hosts = (await native.findOpenHosts(prefix, 3001, 500)).filter((h) => h !== ip);
  const out: TvDevice[] = [];
  for (const h of hosts) {
    onProgress?.(`Found a webOS device at ${h}, searching its media port …`);
    const d = await findRendererOnHost(h, native, fetchImpl);
    if (d) out.push(d);
  }
  return out.sort(lgFirst);
}

/** Scan for TVs: SSDP first, subnet scan when multicast brings nothing. */
export async function discover(native: NativeNet | null, fetchImpl?: FetchLike, onProgress?: Progress): Promise<TvDevice[]> {
  if (!native) throw new Error('Automatic scan is not available on this platform. Enter the TV address manually.');
  onProgress?.('Searching the network (SSDP) …');
  const hits = await native.ssdpSearch(4000, MEDIA_RENDERER);
  const viaSsdp = await devicesFromLocations(hits.map((h) => h.location), fetchImpl);
  if (viaSsdp.length) return viaSsdp;
  onProgress?.('Nothing answered on multicast; scanning the network …');
  return subnetScan(native, fetchImpl, onProgress);
}

/** Re-find a remembered TV whose address changed. Returns null if it cannot be found. */
export async function relocate(saved: { id: string; ip: string }, native: NativeNet | null, fetchImpl?: FetchLike, onProgress?: Progress): Promise<TvDevice | null> {
  if (!native) return null;
  onProgress?.('The saved address does not answer; searching for the TV …');
  const hits = await native.ssdpSearch(4000, MEDIA_RENDERER);
  const viaSsdp = await devicesFromLocations(hits.map((h) => h.location), fetchImpl);
  const match = viaSsdp.find((d) => d.id === saved.id) ?? viaSsdp.find((d) => d.ip === saved.ip);
  if (match) return match;
  // same IP, new port (multicast blocked)
  const sameIp = await findRendererOnHost(saved.ip, native, fetchImpl);
  if (sameIp && (sameIp.id === saved.id || sameIp.ip === saved.ip)) return sameIp;
  // new IP (DHCP changed it) and multicast blocked
  const scanned = await subnetScan(native, fetchImpl, onProgress).catch(() => [] as TvDevice[]);
  return scanned.find((d) => d.id === saved.id) ?? null;
}

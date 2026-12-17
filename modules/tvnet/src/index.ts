import { Platform } from 'react-native';
import { requireNativeModule } from 'expo';

/** One SSDP response. */
export interface SsdpHit { ip: string; location: string; usn: string; st: string; server: string }

/** The native (Kotlin) LAN helpers. See android/src/main/java/expo/modules/tvnet. */
export interface TvNetNative {
  // ---- discovery ----
  ssdpSearch(timeoutMs: number, st: string): Promise<SsdpHit[]>;
  tcpProbe(host: string, from: number, to: number, timeoutMs: number): Promise<number[]>;
  findOpenHosts(prefix: string, port: number, timeoutMs: number): Promise<string[]>;
  wifiIp(): Promise<string | null>;
  lanIpFor(tvIp: string): Promise<string | null>;
  // ---- relay: the TV downloads from this phone, the phone fetches the real video ----
  relayStart(port: number): Promise<number>;
  relayStop(): Promise<void>;
  relaySetTv(ip: string): Promise<boolean>;
  relayRegister(url: string, mime: string, headers: Record<string, string>, kind: 'file' | 'hls'): Promise<{ token: string; path: string }>;
  relayStats(token: string): Promise<{ hits: number; segHits: number; lastSegAt: number }>;
  relayLog(): Promise<string[]>;
  // ---- keep the relay alive with the screen off (foreground service + wake/Wi-Fi locks) ----
  startKeepAlive(title: string): Promise<void>;
  stopKeepAlive(): Promise<void>;
}

/** null on platforms without the native module (iPhone: manual address only, no relay yet). */
const tvnet: TvNetNative | null = Platform.OS === 'android' ? requireNativeModule<TvNetNative>('TvNet') : null;
export default tvnet;

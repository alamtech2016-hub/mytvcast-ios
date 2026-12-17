import { Platform } from 'react-native';
import { requireNativeModule } from 'expo';

/** One SSDP response. */
export interface SsdpHit { ip: string; location: string; usn: string; st: string; server: string }

/** The native (Kotlin) LAN helpers. See android/src/main/java/expo/modules/tvnet/TvNetModule.kt. */
export interface TvNetNative {
  ssdpSearch(timeoutMs: number, st: string): Promise<SsdpHit[]>;
  tcpProbe(host: string, from: number, to: number, timeoutMs: number): Promise<number[]>;
  findOpenHosts(prefix: string, port: number, timeoutMs: number): Promise<string[]>;
  wifiIp(): Promise<string | null>;
}

/** null on platforms without the native module (iPhone: manual address only). */
const tvnet: TvNetNative | null = Platform.OS === 'android' ? requireNativeModule<TvNetNative>('TvNet') : null;
export default tvnet;

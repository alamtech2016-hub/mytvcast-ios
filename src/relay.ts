/**
 * Adapter between the cast flow (RelayPort) and the Kotlin relay in the native module.
 * Phone-side relay = "route video through the phone": the TV downloads from http://<phone>:<port>/...
 */
import { PermissionsAndroid, Platform } from 'react-native';
import type { TvNetNative } from '../modules/tvnet';
import { CastError } from './core/urlCheck';
import type { RelayPort } from './core/cast';

const PREFERRED_PORT = 38918;

export interface PhoneRelay extends RelayPort {
  /** Keep the relay alive with the screen off (foreground service). Call after a successful relayed cast. */
  keepAlive(title: string): Promise<void>;
  /** Stop the foreground service (playback ended). */
  release(): Promise<void>;
  log(): Promise<string[]>;
}

export function createPhoneRelay(native: TvNetNative): PhoneRelay {
  let port = 0;
  let alive = false;

  async function ensureStarted(): Promise<number> {
    if (port) return port;
    try { port = await native.relayStart(PREFERRED_PORT); }
    catch { port = await native.relayStart(0); } // preferred port busy: any free one
    return port;
  }

  return {
    async publish({ url, mime, headers, kind, tvIp }) {
      const p = await ensureStarted();
      await native.relaySetTv(tvIp); // only this TV (and the phone itself) may download from the relay
      const lan = await native.lanIpFor(tvIp);
      if (!lan) throw new CastError('NO_WIFI', 'This phone has no Wi-Fi address on the TV\'s network, so the TV cannot download from it. Connect to the same Wi-Fi as the TV.');
      const reg = await native.relayRegister(url, mime, headers, kind);
      return { url: `http://${lan}:${p}${reg.path}`, token: reg.token };
    },
    stats: (token) => native.relayStats(token),

    async keepAlive(title) {
      if (alive) return;
      // Android 13+: the ongoing-notification permission. Denied is fine: the service still runs, just without a visible notification.
      if (Platform.OS === 'android' && Platform.Version >= 33) {
        try { await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS' as any); } catch { /* ignore */ }
      }
      try { await native.startKeepAlive(title); alive = true; } catch { /* casting still works while the app is open */ }
    },
    async release() {
      if (!alive) return;
      alive = false;
      try { await native.stopKeepAlive(); } catch { /* ignore */ }
    },
    log: () => native.relayLog(),
  };
}

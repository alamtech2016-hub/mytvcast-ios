import AsyncStorage from '@react-native-async-storage/async-storage';
import type { TvDevice } from './core/discovery';

/** What is remembered about the selected TV. The address inside may be stale; the UDN is what identifies the TV. */
export interface SavedTv { id: string; name: string; ip: string; location: string }

const KEY = 'mytvcast.tv.v1';

export async function loadTv(): Promise<SavedTv | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    return v && typeof v.id === 'string' && typeof v.location === 'string' ? v : null;
  } catch {
    return null; // storage unavailable: behave as "nothing remembered"
  }
}

export interface Settings { routeThroughPhone: boolean }
const SETTINGS_KEY = 'mytvcast.settings.v1';

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    const v = raw ? JSON.parse(raw) : {};
    return { routeThroughPhone: v?.routeThroughPhone === true };
  } catch {
    return { routeThroughPhone: false };
  }
}

export async function saveSettings(s: Settings): Promise<void> {
  try { await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* not fatal */ }
}

export async function saveTv(tv: TvDevice | null): Promise<void> {
  try {
    if (!tv) await AsyncStorage.removeItem(KEY);
    else await AsyncStorage.setItem(KEY, JSON.stringify({ id: tv.id, name: tv.name, ip: tv.ip, location: tv.location } satisfies SavedTv));
  } catch { /* losing the remembered TV is not fatal */ }
}

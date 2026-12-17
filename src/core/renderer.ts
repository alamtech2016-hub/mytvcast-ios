/**
 * DLNA AVTransport renderer (port of companion/src/renderers/dlnaRenderer.js).
 * The cast manager only uses this small interface, so another renderer (e.g. a webOS receiver) can replace it.
 */
import { soapCall, type FetchLike, type UpnpService } from './upnp.ts';

const INSTANCE = { InstanceID: 0 };

export function hmsToSeconds(s: string | undefined): number | null {
  const m = /^(\d+):(\d{2}):(\d{2})(?:\.\d+)?$/.exec(String(s ?? '').trim());
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null; // "NOT_IMPLEMENTED" etc. -> null
}

export type PlayState = 'playing' | 'paused' | 'buffering' | 'stopped' | 'idle' | 'error' | 'unknown';

/** UPnP transport state -> the small vocabulary the UI understands. */
export function normalizeState(raw: string, status: string): PlayState {
  if (status && status !== 'OK') return 'error';
  switch (raw) {
    case 'PLAYING': return 'playing';
    case 'PAUSED_PLAYBACK': case 'PAUSED_RECORDING': return 'paused';
    case 'TRANSITIONING': return 'buffering';
    case 'STOPPED': return 'stopped';
    case 'NO_MEDIA_PRESENT': return 'idle';
    default: return 'unknown';
  }
}

export class DlnaRenderer {
  // explicit fields: Node's type-stripping test runner rejects constructor parameter properties
  private service: UpnpService;
  private fetchImpl?: FetchLike;
  private timeoutMs: number;

  constructor(service: UpnpService, fetchImpl?: FetchLike, timeoutMs = 6000) {
    this.service = service;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  private call(action: string, args: Record<string, string | number> = {}, timeout = this.timeoutMs) {
    return soapCall(this.service, action, { ...INSTANCE, ...args }, timeout, this.fetchImpl);
  }

  load(url: string, didl: string) { return this.call('SetAVTransportURI', { CurrentURI: url, CurrentURIMetaData: didl }, 8000); }
  play() { return this.call('Play', { Speed: '1' }); }
  pause() { return this.call('Pause'); }
  stop() { return this.call('Stop'); }

  async getState(): Promise<{ state: string; status: string }> {
    const r = await this.call('GetTransportInfo');
    return { state: r.CurrentTransportState || 'UNKNOWN', status: r.CurrentTransportStatus || 'OK' };
  }

  async getPosition(): Promise<{ position: number | null; duration: number | null; uri: string }> {
    const r = await this.call('GetPositionInfo');
    return { position: hmsToSeconds(r.RelTime), duration: hmsToSeconds(r.TrackDuration), uri: r.TrackURI || '' };
  }
}

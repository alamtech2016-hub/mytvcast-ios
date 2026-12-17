/**
 * Cast flow + status (port of companion/src/services/castManager.js).
 *
 * Everything the real LG TV taught us is kept:
 *  - Stop first (errors ignored), then SetAVTransportURI with DIDL metadata, retried without metadata.
 *  - After the URI is loaded NEVER restart the cast: the LG stops answering for several seconds while it opens a
 *    stream, so Play is retried and timeouts while polling are waited out.
 *  - "Accepted but never plays" is a failure, not a success.
 */
import { buildDidl, guessMime } from './didl.ts';
import { checkUrl, CastError } from './urlCheck.ts';
import { normalizeState, type DlnaRenderer, type PlayState } from './renderer.ts';
import { UpnpError, type FetchLike } from './upnp.ts';

export interface CastInput { url: string; title?: string; headers?: Record<string, string> }

export interface CastResult {
  state: PlayState;
  method: 'metadata' | 'no-metadata';
  mime: string;
  finalUrl: string;
  warnings: string[];
}

export interface CastDeps {
  /** Streaming fetch used for the URL pre-check (resolves at headers). */
  checkFetch: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Tests only: accept http://127.0.0.1 URLs (a real TV can never fetch those). */
  allowLocal?: boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isNetwork = (e: unknown) => !(e instanceof UpnpError) && !(e instanceof CastError);

/** Pure decision: can this URL be handed to the TV as it is? (Relay-needing sources are added in the next milestone.) */
export function needsRelay(check: { finalUrl: string; contentType: string }, headers: Record<string, string>): string | null {
  if (/\.m3u8?$/i.test(new URL(check.finalUrl).pathname) || /mpegurl/i.test(check.contentType)) return 'HLS streams need the relay (coming in the next milestone).';
  if (/\.mpd$/i.test(new URL(check.finalUrl).pathname) || /dash\+xml/i.test(check.contentType)) return 'DASH streams are not supported.';
  if (check.finalUrl.startsWith('https:')) return 'This TV cannot open https:// URLs directly; https videos need the relay (coming in the next milestone).';
  if (Object.keys(headers).length) return 'This video needs browser headers (Referer/Cookie); that needs the relay (coming in the next milestone).';
  return null;
}

export async function castUrl(tv: DlnaRenderer, input: CastInput, deps: CastDeps): Promise<CastResult> {
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const headers = input.headers ?? {};

  const check = await checkUrl(input.url, deps.checkFetch, { headers, allowLocal: deps.allowLocal });
  const blocked = needsRelay(check, headers);
  if (blocked) throw new CastError('NEEDS_RELAY', blocked);

  const { mime, source } = guessMime(check.finalUrl, check.contentType);
  const warnings = [...check.warnings];
  if (source === 'assumed') warnings.push('Could not identify the video format; assuming MP4. If the TV refuses it, the file is probably another format.');
  const title = (input.title || '').slice(0, 200) || 'My TV Cast';

  await tv.stop().catch(() => { /* clearing a previous item: failure is fine */ });

  let method: CastResult['method'] = 'metadata';
  try {
    await tv.load(check.finalUrl, buildDidl({ title, url: check.finalUrl, mime, acceptRanges: check.acceptRanges }));
  } catch (e) {
    if (!(e instanceof UpnpError)) throw e;
    method = 'no-metadata';
    await tv.load(check.finalUrl, '');
  }

  // 701 = "transition not available": the TV is still opening the URI. It may also not answer at all for a while.
  for (let i = 0; ; i++) {
    try { await tv.play(); break; }
    catch (e) {
      const busy = (e instanceof UpnpError && e.code === 701) || isNetwork(e);
      if (busy && i < 5) { await sleep(500); continue; }
      throw e;
    }
  }

  const started = now();
  let state: PlayState = 'buffering';
  while (now() - started < 12_000) {
    await sleep(500);
    let s;
    try { s = await tv.getState(); }
    catch (e) { if (isNetwork(e)) continue; throw e; } // TV busy opening the stream: keep waiting
    state = normalizeState(s.state, s.status);
    if (state === 'playing') break;
    if (state === 'error') throw new CastError('PLAYBACK_FAILED', 'The TV reported a playback error. The file is probably in a format/codec this TV cannot play.');
    if ((state === 'stopped' || state === 'idle') && now() - started > 3000) {
      throw new CastError('PLAYBACK_FAILED', 'The TV accepted the URL but did not start playing. Likely an unsupported codec/container, or the TV could not download it.');
    }
  }
  if (state !== 'playing') warnings.push('The TV is still buffering; playback should begin shortly.');
  return { state, method, mime, finalUrl: check.finalUrl, warnings };
}

export interface Status {
  state: PlayState | 'unreachable';
  position: number | null;
  duration: number | null;
  error?: string;
}

/** Never throws: the UI polls this, and a TV that is off is a normal state to display. */
export async function getStatus(tv: DlnaRenderer): Promise<Status> {
  try {
    const [s, p] = await Promise.all([tv.getState(), tv.getPosition().catch(() => ({ position: null, duration: null, uri: '' }))]);
    const state = normalizeState(s.state, s.status);
    const active = state === 'playing' || state === 'paused' || state === 'buffering';
    return { state, position: active ? p.position : null, duration: active ? p.duration : null };
  } catch (e) {
    return { state: 'unreachable', position: null, duration: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Cast flow + status (port of companion/src/services/castManager.js + mediaResolver.js).
 *
 * Everything the real LG TV taught us is kept:
 *  - The TV rejects https:// URIs and cannot send Referer/Cookie, so such sources go through the RELAY (the TV
 *    downloads from the phone over plain http, the phone fetches the real URL with the browser's headers).
 *  - HLS: DIDL MIME variants are tried in turn; the LG auto-plays HLS, answers Play with 701 and keeps its DLNA state at
 *    TRANSITIONING, so success is judged by the media segments it downloads from the relay.
 *  - After the URI is loaded NEVER restart the cast: the LG stops answering for several seconds while it opens a stream.
 *  - "Accepted but never plays" is a failure, not a success.
 */
import { buildDidl, guessMime } from './didl.ts';
import { checkUrl, CastError } from './urlCheck.ts';
import { inspectHls } from './hls.ts';
import { sanitizeHeaders } from './headers.ts';
import { normalizeState, type DlnaRenderer, type PlayState } from './renderer.ts';
import { UpnpError, type FetchLike } from './upnp.ts';

export const HLS_MIME = 'application/vnd.apple.mpegurl';

export interface CastInput {
  url: string;
  title?: string;
  /** Headers the browser sent for this video (Referer, Cookie, User-Agent...). Forwarded by the relay, never to the TV. */
  headers?: Record<string, string>;
  /** User setting: send even plain http videos through the phone. */
  routeThroughPhone?: boolean;
}

export interface RelayStats { hits: number; segHits: number; lastSegAt: number }

/** The phone-side relay (Kotlin on Android). */
export interface RelayPort {
  publish(o: { url: string; mime: string; headers: Record<string, string>; kind: 'file' | 'hls'; tvIp: string }): Promise<{ url: string; token: string }>;
  stats(token: string): Promise<RelayStats>;
}

export interface CastResult {
  state: PlayState;
  /** true when "playing" is deduced from the TV's downloads (HLS on this LG reports TRANSITIONING all along) */
  inferred: boolean;
  method: string;
  kind: 'direct' | 'hls';
  via: 'direct' | 'relay';
  mime: string;
  finalUrl: string;
  /** relay token, needed to keep judging an HLS stream's status */
  token: string | null;
  warnings: string[];
}

export interface CastDeps {
  /** Streaming fetch used for the URL pre-check (resolves at headers). */
  checkFetch: FetchLike;
  /** Plain fetch for playlists. */
  fetchImpl?: FetchLike;
  relay?: RelayPort;
  tvIp: string;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Tests only: accept http://127.0.0.1 URLs (a real TV can never fetch those). */
  allowLocal?: boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isNetwork = (e: unknown) => !(e instanceof UpnpError) && !(e instanceof CastError);

const kindOf = (url: string, contentType: string): 'hls' | 'dash' | 'direct' => {
  const path = new URL(url).pathname;
  if (/\.m3u8?$/i.test(path) || /mpegurl/i.test(contentType)) return 'hls';
  if (/\.mpd$/i.test(path) || /dash\+xml/i.test(contentType)) return 'dash';
  return 'direct';
};

export async function castUrl(tv: DlnaRenderer, input: CastInput, deps: CastDeps): Promise<CastResult> {
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const headers = sanitizeHeaders(input.headers);

  const check = await checkUrl(input.url, deps.checkFetch, { headers, allowLocal: deps.allowLocal });
  const kind = kindOf(check.finalUrl, check.contentType);
  if (kind === 'dash') throw new CastError('UNSUPPORTED_FORMAT', 'DASH (.mpd) streams are not supported yet.');

  const warnings = [...check.warnings];
  let mime: string;
  let acceptRanges = check.acceptRanges;
  if (kind === 'hls') {
    const info = await inspectHls(check.finalUrl, headers, deps.fetchImpl); // throws for DRM / not a playlist
    mime = HLS_MIME; acceptRanges = false;
    warnings.push(...info.warnings);
  } else {
    const g = guessMime(check.finalUrl, check.contentType);
    mime = g.mime;
    if (g.source === 'assumed') warnings.push('Could not identify the video format; assuming MP4. If the TV refuses it, the file is probably another format.');
  }

  // The TV can only fetch plain-http files that need no headers. Everything else goes through the phone.
  const needsRelay = kind === 'hls' || check.finalUrl.startsWith('https:') || Object.keys(headers).length > 0 || !!input.routeThroughPhone;
  let tvUrl = check.finalUrl;
  let token: string | null = null;
  if (needsRelay) {
    if (!deps.relay) throw new CastError('RELAY_UNAVAILABLE', 'Routing through the phone is not available here (Android only). This video needs it (https, HLS or browser headers).');
    const p = await deps.relay.publish({ url: check.finalUrl, mime, headers, kind: kind === 'hls' ? 'hls' : 'file', tvIp: deps.tvIp });
    tvUrl = p.url; token = p.token;
  }
  const via = needsRelay ? 'relay' : 'direct';
  const title = (input.title || '').slice(0, 200) || 'My TV Cast';

  /** If the TV never contacted the relay, the cause is the network path, not the video. */
  const diagnose = async (e: unknown): Promise<never> => {
    if (token && deps.relay && (e instanceof CastError ? e.code === 'PLAYBACK_FAILED' : e instanceof UpnpError)) {
      const s = await deps.relay.stats(token).catch(() => null);
      if (s && s.hits === 0) {
        throw new CastError('TV_CANNOT_REACH_PHONE',
          'The TV never connected to this phone. The Wi-Fi may isolate devices from each other ("AP / client isolation", guest networks), or a VPN/hotspot is in the way. The phone and TV must be on the same normal Wi-Fi.');
      }
    }
    throw e;
  };

  await tv.stop().catch(() => { /* clearing a previous item: failure is fine */ });

  // Metadata variants, most standard first; the first the TV accepts wins.
  const didl = (m: string) => buildDidl({ title, url: tvUrl, mime: m, acceptRanges });
  const attempts: Array<[string, string]> = kind === 'hls'
    ? [['metadata', didl(HLS_MIME)], ['metadata-x-mpegurl', didl('application/x-mpegURL')], ['no-metadata', '']]
    : [['metadata', didl(mime)], ['no-metadata', '']];
  let method = '';
  for (const [i, [label, meta]] of attempts.entries()) {
    try { await tv.load(tvUrl, meta); method = label; break; }
    catch (e) {
      if (!(e instanceof UpnpError) || i === attempts.length - 1) return diagnose(e);
    }
  }

  // From here on NEVER restart the cast. 701 = "transition not available" (or no answer at all) while the TV opens it.
  for (let i = 0; ; i++) {
    try { await tv.play(); break; }
    catch (e) {
      const busy = (e instanceof UpnpError && e.code === 701) || isNetwork(e);
      if (busy && i < 5) { await sleep(500); continue; }
      if (busy && kind === 'hls') break; // LG auto-plays HLS and refuses Play: judge by its downloads below
      return diagnose(e);
    }
  }

  const started = now();
  const patience = kind === 'hls' ? 25_000 : 12_000; // HLS buffers several segments before the first frame
  let state: PlayState = 'buffering';
  let inferred = false;
  while (now() - started < patience) {
    await sleep(500);
    let s;
    try { s = await tv.getState(); }
    catch (e) { if (isNetwork(e)) continue; throw e; } // TV busy opening the stream: keep waiting
    state = normalizeState(s.state, s.status);
    if (state === 'playing') break;
    if (state === 'buffering' && kind === 'hls' && token && deps.relay && (await deps.relay.stats(token)).segHits >= 2) {
      state = 'playing'; inferred = true; break;
    }
    if (state === 'error') return diagnose(new CastError('PLAYBACK_FAILED', 'The TV reported a playback error. The file is probably in a format/codec this TV cannot play.'));
    if ((state === 'stopped' || state === 'idle') && now() - started > 3000) {
      return diagnose(new CastError('PLAYBACK_FAILED', 'The TV accepted the URL but did not start playing. Likely an unsupported codec/container, or the TV could not download it.'));
    }
  }
  if (state !== 'playing') warnings.push('The TV is still buffering; playback should begin shortly.');
  if (inferred) warnings.push('This TV does not report HLS progress; "playing" is inferred from its downloads, and the progress bar is unavailable. Pause is refused by the TV for HLS: use Stop or the TV remote.');
  return { state, inferred, method, kind: kind === 'hls' ? 'hls' : 'direct', via, mime, finalUrl: check.finalUrl, token, warnings };
}

export interface Status {
  state: PlayState | 'unreachable';
  position: number | null;
  duration: number | null;
  inferred?: boolean;
  error?: string;
}

/**
 * Never throws: the UI polls this, and a TV that is off is a normal state to display.
 * `hls` = the last cast was an HLS stream through the relay: the LG then stays at TRANSITIONING while it plays, so
 * recent segment downloads decide "playing".
 */
export async function getStatus(tv: DlnaRenderer, hls?: { relay: RelayPort; token: string } | null): Promise<Status> {
  try {
    const [s, p] = await Promise.all([tv.getState(), tv.getPosition().catch(() => ({ position: null, duration: null, uri: '' }))]);
    let state = normalizeState(s.state, s.status);
    let inferred = false;
    if (state === 'buffering' && hls) {
      const st = await hls.relay.stats(hls.token).catch(() => null);
      if (st && Date.now() - st.lastSegAt < 20_000 && st.lastSegAt > 0) { state = 'playing'; inferred = true; }
    }
    const active = state === 'playing' || state === 'paused' || state === 'buffering';
    return { state, inferred, position: active && !inferred ? p.position : null, duration: active && !inferred ? p.duration : null };
  } catch (e) {
    return { state: 'unreachable', position: null, duration: null, error: e instanceof Error ? e.message : String(e) };
  }
}

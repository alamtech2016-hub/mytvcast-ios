/**
 * Inspect an HLS playlist before casting (port of companion/src/services/hls.js `inspect`).
 * The playlist REWRITING lives in the Kotlin relay (relay/Hls.kt); this only decides whether a stream can work.
 */
import { fetchText, type FetchLike } from './upnp.ts';
import { CastError } from './urlCheck.ts';

export interface HlsInfo { master: boolean; live: boolean; encrypted: boolean; variants: Array<{ bandwidth: number; resolution: string | null; codecs: string | null }>; warnings: string[] }

const attr = (line: string, name: string): string | null => {
  const m = new RegExp(`(?:^|[:,])${name}=("([^"]*)"|[^,]*)`, 'i').exec(line);
  return m ? (m[2] !== undefined ? m[2] : m[1]) : null;
};

export async function inspectHls(url: string, headers: Record<string, string>, fetchImpl?: FetchLike): Promise<HlsInfo> {
  let res;
  try {
    res = await fetchText(url, { headers: { 'user-agent': 'MyTVCast/0.3', ...headers } }, 10_000, fetchImpl);
  } catch (e) {
    throw new CastError('URL_UNREACHABLE', `Could not download the HLS playlist (${e instanceof Error ? e.message : e}).`);
  }
  if (res.status >= 400) throw new CastError('URL_HTTP_ERROR', `The HLS playlist request answered HTTP ${res.status}. The link may have expired.`);
  const text = res.body.replace(/^﻿/, '');
  if (!/^\s*#EXTM3U/.test(text)) throw new CastError('HLS_INVALID', 'That URL is not a valid HLS playlist (no #EXTM3U header). The link may have expired.');

  const lines = text.split(/\r?\n/);
  // DRM (SAMPLE-AES / FairPlay / Widevine / PlayReady) cannot be played by relaying bytes.
  const keys = lines.filter((l) => /^#EXT-X-(SESSION-)?KEY:/.test(l));
  for (const k of keys) {
    const method = (attr(k, 'METHOD') || '').toUpperCase();
    const format = (attr(k, 'KEYFORMAT') || 'identity').toLowerCase();
    if ((method && method !== 'NONE' && method !== 'AES-128') || (format && format !== 'identity')) {
      throw new CastError('HLS_DRM', `This stream is DRM-protected (${method || format}). DRM streams cannot be cast.`);
    }
  }

  const master = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
  const variants = lines.filter((l) => l.startsWith('#EXT-X-STREAM-INF')).map((l) => ({
    bandwidth: Number(attr(l, 'BANDWIDTH')) || 0, resolution: attr(l, 'RESOLUTION'), codecs: attr(l, 'CODECS'),
  }));
  const live = !master && !/#EXT-X-ENDLIST/.test(text);
  const warnings: string[] = [];
  if (live) warnings.push('Live stream: no seeking, and playback follows the live edge.');
  if (variants.length && variants.every((v) => /hvc1|hev1|av01|vp09/i.test(v.codecs || '') && !/avc1/i.test(v.codecs || ''))) {
    warnings.push('All qualities use HEVC/AV1/VP9; the TV may not play this stream.');
  }
  return { master, live, encrypted: keys.length > 0, variants, warnings };
}

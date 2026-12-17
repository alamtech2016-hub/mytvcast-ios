/**
 * Pre-flight check of a video URL before it is handed to the TV (port of companion/src/services/urlCheck.js).
 *
 * The TV downloads the URL itself with no cookies/Referer, so a bare request that fails here would fail on
 * the TV too. Passing is necessary but not sufficient (the TV may still dislike the codec).
 */
import type { FetchLike } from './upnp.ts';

export class CastError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CastError';
    this.code = code;
  }
}

export interface UrlCheck {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  size: number | null;
  acceptRanges: boolean;
  warnings: string[];
}

const isLocalHost = (host: string) => /^(localhost|127\.|0\.0\.0\.0|\[?::1\]?$)/i.test(host);

/**
 * `fetchImpl` must resolve at the response HEADERS (streaming fetch, e.g. `expo/fetch`): a body-buffering fetch
 * would download the whole video. A HEAD request is tried first; a 1-byte ranged GET is the fallback.
 */
export async function checkUrl(
  urlStr: string, fetchImpl: FetchLike, opts: { headers?: Record<string, string>; timeoutMs?: number; allowLocal?: boolean } = {},
): Promise<UrlCheck> {
  let u: URL;
  try { u = new URL(urlStr); } catch { throw new CastError('URL_INVALID', 'That is not a valid URL.'); }
  if (u.protocol === 'blob:') throw new CastError('URL_BLOB', 'blob: URLs only exist inside a browser tab; the TV cannot fetch them.');
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new CastError('URL_INVALID', `Unsupported URL scheme "${u.protocol}". Only http/https can be cast.`);
  if (!opts.allowLocal && isLocalHost(u.hostname)) throw new CastError('URL_LOOPBACK', 'That URL points at this phone (localhost). The TV cannot reach it.');

  const timeoutMs = opts.timeoutMs ?? 8000;
  const headers = { 'user-agent': 'MyTVCast/0.2', ...(opts.headers ?? {}) };

  const request = async (method: string, extra: Record<string, string>) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(urlStr.replace(/#.*$/, ''), { method, headers: { ...headers, ...extra }, signal: ctrl.signal, redirect: 'follow' });
      return res;
    } finally {
      clearTimeout(timer);
    }
  };

  let res = null as Awaited<ReturnType<typeof request>> | null;
  try { res = await request('HEAD', {}); } catch { res = null; }
  if (!res || res.status >= 400) {
    try { res = await request('GET', { range: 'bytes=0-0' }); }
    catch (e) { throw new CastError('URL_UNREACHABLE', `The video server is not reachable (${e instanceof Error ? e.message : e}).`); }
  }

  const finalUrl = (res.url || urlStr).replace(/#.*$/, '');
  if (!opts.allowLocal && isLocalHost(new URL(finalUrl).hostname)) throw new CastError('URL_LOOPBACK', 'The URL redirects to this phone (localhost); the TV cannot reach it.');

  if (res.status === 401 || res.status === 403) {
    throw new CastError('URL_FORBIDDEN', `The server refused the request (HTTP ${res.status}). This video needs cookies/headers; open it in the in-app browser so they can be captured.`);
  }
  if (res.status === 404 || res.status === 410) throw new CastError('URL_NOT_FOUND', `The video URL no longer exists (HTTP ${res.status}). It may have expired.`);
  if (res.status >= 400) throw new CastError('URL_HTTP_ERROR', `The video server answered HTTP ${res.status}.`);

  const h = (n: string) => res!.headers?.get(n) ?? '';
  const contentType = h('content-type').split(';')[0].trim().toLowerCase();
  const playlist = /\.m3u8?$/i.test(new URL(finalUrl).pathname) || /mpegurl/i.test(contentType);
  if (!playlist && (/^text\//.test(contentType) || contentType === 'application/json' || contentType === 'application/xhtml+xml')) {
    throw new CastError('URL_NOT_VIDEO', `That URL returns a web page/data (${contentType}), not a video file.`);
  }
  const range = /\/(\d+)$/.exec(h('content-range'));
  const len = h('content-length');
  const size = range ? Number(range[1]) : len ? Number(len) : null;
  const acceptRanges = res.status === 206 || /bytes/i.test(h('accept-ranges'));

  const warnings: string[] = [];
  if (!acceptRanges) warnings.push('Server does not support byte ranges: seeking on the TV may not work.');
  return { url: urlStr, finalUrl, status: res.status, contentType, size, acceptRanges, warnings };
}

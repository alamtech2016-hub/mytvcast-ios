/**
 * Video detection for the in-app browser (port of extension/services/videoDetector.js, same rules).
 * Pure TypeScript: unit-tested in Node. `castable` only says "worth trying"; the cast flow still pre-flights the URL.
 */

// Progressive files a DLNA TV can fetch. Based on the formats the LG TV advertised in the probe.
const DIRECT_LISTED: Record<string, string> = { mp4: 'MP4', m4v: 'MP4', mkv: 'MKV', ts: 'MPEG-TS', m2ts: 'MPEG-TS', avi: 'AVI', mpg: 'MPEG', mpeg: 'MPEG', wmv: 'WMV' };
// Real video files, but NOT in the TV's advertised list: allowed, flagged as risky.
const DIRECT_UNLISTED: Record<string, string> = { webm: 'WebM', mov: 'MOV', ogv: 'OGV', flv: 'FLV' };
const MIME_FORMAT: Record<string, string> = {
  'video/mp4': 'MP4', 'video/x-matroska': 'MKV', 'video/mp2t': 'MPEG-TS', 'video/mpeg': 'MPEG',
  'video/x-msvideo': 'AVI', 'video/x-ms-wmv': 'WMV', 'video/webm': 'WebM', 'video/quicktime': 'MOV',
};
const MIME_KIND: Array<[RegExp, Kind]> = [
  [/mpegurl/i, 'hls'],
  [/dash\+xml/i, 'dash'],
  [/^video\/(mp4|x-matroska|mpeg|x-msvideo|x-ms-wmv|mp2t)$/i, 'direct'],
  [/^video\/(webm|quicktime|ogg|x-flv)$/i, 'direct'],
];

export type Kind = 'direct' | 'hls' | 'dash' | 'blob' | 'unknown';

export interface Classification { kind: Kind; format: string; castable: boolean; note: string }

export interface VideoItem extends Classification {
  id: string;
  url: string;
  key: string;
  title: string;
  width: number;
  height: number;
  duration: number;
  size: number | null;
  contentType: string;
  /** playlists of a single quality/audio track: hidden when the master playlist is present */
  secondary: boolean;
  /** request headers to repeat when casting (Referer, Cookie...) */
  headers: Record<string, string> | null;
  seenAt: number;
}

export function extensionOf(url: string): string {
  try {
    const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname);
    return m ? m[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

export function classify(url: string, contentType = ''): Classification {
  if (/^blob:/i.test(url)) return { kind: 'blob', format: 'blob', castable: false, note: 'blob: video lives inside the page; a TV cannot fetch it. Look for the stream (.m3u8/.mp4) in the list.' };
  if (!/^https?:/i.test(url)) return { kind: 'unknown', format: '', castable: false, note: 'Unsupported URL scheme.' };

  const ext = extensionOf(url);
  const ct = String(contentType).split(';')[0].trim().toLowerCase();

  let kind: Kind | null = null;
  for (const [re, k] of MIME_KIND) if (re.test(ct)) { kind = k; break; }
  if (!kind) {
    if (ext === 'm3u8' || ext === 'm3u') kind = 'hls';
    else if (ext === 'mpd') kind = 'dash';
    else if (DIRECT_LISTED[ext] || DIRECT_UNLISTED[ext]) kind = 'direct';
  }

  if (kind === 'hls') return { kind, format: 'HLS', castable: true, note: '' }; // streamed through the phone; DRM is rejected on cast
  if (kind === 'dash') return { kind, format: 'DASH', castable: false, note: 'DASH is not supported yet.' };
  if (kind === 'direct') {
    const fmt = MIME_FORMAT[ct] || DIRECT_LISTED[ext] || DIRECT_UNLISTED[ext] || ct.replace(/^video\/(x-)?/, '').toUpperCase();
    const listed = !!DIRECT_LISTED[ext] || /^video\/(mp4|x-matroska|mpeg|x-msvideo|x-ms-wmv|mp2t)$/.test(ct);
    return { kind, format: fmt, castable: true, note: listed ? '' : `${fmt} is not in the TV's advertised format list; it may not play.` };
  }
  return { kind: 'unknown', format: ext.toUpperCase(), castable: true, note: 'Format unverified; it is checked before casting.' };
}

/** Should a network URL be listed as a video? Segments and images never are. */
export function looksLikeVideoUrl(url: string, contentType = '', size: number | null = null): boolean {
  if (!/^https?:/i.test(url)) return false;
  const ext = extensionOf(url);
  if (['ts', 'm4s', 'aac', 'vtt', 'webvtt', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'js', 'css', 'html'].includes(ext)) return false;
  const c = classify(url, contentType);
  if (c.kind === 'unknown') return false;
  if (c.kind === 'direct' && size !== null && size < 300 * 1024) return false; // ads, previews, init segments
  return true;
}

export function idFor(url: string): string {
  let h = 5381;
  for (let i = 0; i < url.length; i++) h = ((h << 5) + h + url.charCodeAt(i)) | 0;
  return 'v' + (h >>> 0).toString(36);
}

/** The same stream with different tokens/ranges collapses into one row. */
export function dedupeKey(url: string): string {
  try { const u = new URL(url); return u.origin + u.pathname; } catch { return url; }
}

export function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

/** Players request a master playlist plus one per quality/audio/subtitle track; only the master is worth showing. */
export function isSecondaryPlaylist(url: string): boolean {
  let p = '';
  try { p = new URL(url).pathname; } catch { return false; }
  if (!/\.m3u8?$/i.test(p)) return false;
  if (/(^|\/)(master|index|playlist|manifest|main|stream)\.m3u8?$/i.test(p) && !/(\d{3,4}p|chunklist|media_)/i.test(p)) return false;
  return /(chunklist|prog_index|media_\d|variant|iframe|\/audio|\/subs?|\/\d{3,4}p?\/|[_.-]\d{3,4}p?\.m3u8|[_.-]\d{5,}\.m3u8|\d+k\.m3u8)/i.test(p);
}

export function titleFromUrl(url: string): string {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
    return last.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').trim() || hostOf(url);
  } catch { return url; }
}

export interface ItemExtra {
  title?: string; width?: number; height?: number; duration?: number; size?: number | null; contentType?: string;
  headers?: Record<string, string> | null;
}

export function makeItem(url: string, extra: ItemExtra = {}): VideoItem {
  const c = classify(url, extra.contentType);
  return {
    ...c, id: idFor(url), url, key: dedupeKey(url),
    title: extra.title || '', width: extra.width || 0, height: extra.height || 0,
    duration: Number.isFinite(extra.duration) ? (extra.duration as number) : 0,
    size: extra.size ?? null, contentType: extra.contentType || '',
    secondary: c.kind === 'hls' && isSecondaryPlaylist(url),
    headers: extra.headers && Object.keys(extra.headers).length ? extra.headers : null,
    seenAt: Date.now(),
  };
}

const richerHeaders = (a: Record<string, string> | null, b: Record<string, string> | null) => {
  const n = (h: Record<string, string> | null) => (h ? Object.keys(h).length : 0);
  return n(b) >= n(a) ? (b || a || null) : a;
};

/** Merge `item` into `list` by dedupe key, enriching rather than duplicating. Returns a new list (newest first). */
export function mergeItem(list: VideoItem[], item: VideoItem, max = 40): VideoItem[] {
  const out = list.slice();
  const i = out.findIndex((x) => x.key === item.key);
  if (i === -1) out.unshift(item);
  else {
    const old = out[i];
    out[i] = {
      ...old, ...item,
      title: item.title || old.title,
      width: item.width || old.width, height: item.height || old.height, duration: item.duration || old.duration,
      size: item.size ?? old.size, contentType: item.contentType || old.contentType,
      headers: richerHeaders(old.headers, item.headers), // the freshest/richest headers win
      id: item.id, url: item.url,                         // the freshest URL wins (signed URLs expire)
    };
  }
  return out.slice(0, max);
}

/** Hide per-quality playlists when a master playlist of the same page is present. */
export function visibleItems(list: VideoItem[]): VideoItem[] {
  const hasMaster = list.some((v) => v.kind === 'hls' && !v.secondary);
  return list.filter((v) => !(hasMaster && v.kind === 'hls' && v.secondary));
}

/**
 * Headers to repeat when casting a video found on `pageUrl`: what a browser would send. Cookies only for the
 * same site as the page (we cannot see which cookies a cross-site CDN request really carried).
 */
export function headersForPage(pageUrl: string, videoUrl: string, cookie: string, userAgent: string): Record<string, string> {
  const h: Record<string, string> = {};
  if (/^https?:/i.test(pageUrl)) h.referer = pageUrl;
  if (userAgent) h['user-agent'] = userAgent;
  const site = (u: string) => { try { return new URL(u).hostname.split('.').slice(-2).join('.'); } catch { return ''; } };
  if (cookie && site(pageUrl) && site(pageUrl) === site(videoUrl)) h.cookie = cookie;
  if (/^https?:/i.test(pageUrl) && extensionOf(videoUrl) === 'm3u8') { try { h.origin = new URL(pageUrl).origin; } catch { /* ignore */ } }
  return h;
}

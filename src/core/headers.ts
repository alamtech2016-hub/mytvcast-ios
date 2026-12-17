/**
 * Request headers forwarded to the video server (what the browser itself sent for the video).
 * Strict allow-list; port of companion/src/services/headers.js. The Kotlin relay filters again on its side.
 */
const ALLOWED = new Set(['referer', 'origin', 'cookie', 'user-agent', 'authorization', 'accept-language']);

export function sanitizeHeaders(input: unknown): Record<string, string> {
  if (input == null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('"headers" must be an object');
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const key = k.toLowerCase();
    if (!ALLOWED.has(key) || typeof v !== 'string') continue;
    const clean = v.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 8192); // no header injection
    if (clean) out[key] = clean;
  }
  return out;
}

/** Header NAMES only: cookies are secrets and must never reach logs or the UI. */
export const headerNames = (h: Record<string, string>) => Object.keys(h).join(',') || 'none';

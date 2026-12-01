import { CRAWL_LIMITS } from '../config/defaults.js';
import type { CrawlScope } from '../config/types.js';

/**
 * URL helpers used by the crawler and for target deduplication.
 */

/** Query parameters that only carry tracking information. */
export const TRACKING_PARAMS: ReadonlySet<string> = new Set([
  'gclid',
  'gclsrc',
  'dclid',
  'gbraid',
  'wbraid',
  'fbclid',
  'msclkid',
  'yclid',
  'twclid',
  'ttclid',
  'li_fat_id',
  'igshid',
  'mc_cid',
  'mc_eid',
  '_ga',
  '_gl',
  '_hsenc',
  '_hsmi',
  'mkt_tok',
  'vero_id',
  'oly_anon_id',
  'oly_enc_id',
]);

function isTrackingParam(name: string): boolean {
  const key = name.toLowerCase();
  return key.startsWith('utm_') || TRACKING_PARAMS.has(key);
}

/**
 * Deterministic normalization:
 * - scheme and host lowercased, default ports and dot segments removed (WHATWG URL)
 * - fragment removed
 * - known tracking parameters removed; other parameters keep their order and values
 * - an empty query (`?`) is removed
 *
 * Paths are not altered otherwise: `/a` and `/a/`, or `?x=1&y=2` and `?y=2&x=1`, stay distinct.
 * Invalid input is returned unchanged.
 */
export function normalizeUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  parsed.hash = '';
  if (parsed.search) {
    const params = [...parsed.searchParams];
    const kept = params.filter(([name]) => !isTrackingParam(name));
    if (kept.length !== params.length) parsed.search = new URLSearchParams(kept).toString();
  }
  // `new URL('https://e.com/p?')` keeps the bare "?" in href; assigning '' removes it.
  if (!parsed.search) parsed.search = '';
  return parsed.toString();
}

/** Whether `url` is within the crawl scope of `base` (the target after its redirects). */
export function isInScope(url: URL, base: URL, scope: CrawlScope): boolean {
  switch (scope) {
    case 'origin':
      return url.origin === base.origin;
    case 'hostname':
      return url.hostname === base.hostname;
    case 'subdomains':
      return url.hostname === base.hostname || url.hostname.endsWith(`.${base.hostname}`);
  }
}

const patternCache = new Map<string, RegExp>();

function patternToRegExp(pattern: string): RegExp {
  let regex = patternCache.get(pattern);
  if (!regex) {
    let source = '';
    for (let i = 0; i < pattern.length; i++) {
      const char = pattern[i]!;
      if (char === '*') {
        if (pattern[i + 1] === '*') {
          source += '.*';
          i++;
        } else {
          source += '[^/]*';
        }
      } else {
        source += char.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
      }
    }
    regex = new RegExp(`^${source}$`);
    if (patternCache.size > 1000) patternCache.clear();
    patternCache.set(pattern, regex);
  }
  return regex;
}

/**
 * Matches a URL path against a path pattern.
 * - Without `*`: segment-boundary prefix (`/blog` matches `/blog`, `/blog/`, `/blog/post`,
 *   but not `/blogger`; `/` matches everything).
 * - With `*`: full-path glob; `*` stays within a segment, `**` spans segments.
 */
export function matchesPathPattern(pathname: string, pattern: string): boolean {
  if (pattern.includes('*')) return patternToRegExp(pattern).test(pathname);
  const prefix = pattern.endsWith('/') ? pattern : `${pattern}/`;
  return pathname === pattern || pathname.startsWith(prefix);
}

/** `allowedPaths` (empty = all) and `excludedPaths` combined. */
export function passesPathFilters(
  pathname: string,
  allowedPaths: readonly string[],
  excludedPaths: readonly string[]
): boolean {
  if (allowedPaths.length > 0 && !allowedPaths.some((p) => matchesPathPattern(pathname, p))) {
    return false;
  }
  return !excludedPaths.some((p) => matchesPathPattern(pathname, p));
}

/** Heuristics against crawl traps: very long URLs, very deep paths, repeating segments. */
export function isLikelyTrap(url: URL): boolean {
  if (url.href.length > CRAWL_LIMITS.maxUrlLength) return true;
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length > CRAWL_LIMITS.maxPathSegments) return true;
  const counts = new Map<string, number>();
  for (const segment of segments) {
    const count = (counts.get(segment) ?? 0) + 1;
    if (count >= CRAWL_LIMITS.maxRepeatedSegment) return true;
    counts.set(segment, count);
  }
  return false;
}

const NON_HTML_EXTENSIONS = new Set(
  (
    'pdf zip gz tgz bz2 xz 7z rar tar dmg exe msi apk iso bin ' +
    'jpg jpeg png gif webp avif svg ico bmp tif tiff heic ' +
    'mp3 mp4 m4a m4v wav ogg oga ogv webm mov avi mkv flac ' +
    'css js mjs map json xml rss atom txt csv tsv ics ' +
    'woff woff2 ttf otf eot doc docx xls xlsx ppt pptx odt ods odp'
  ).split(' ')
);

/** True when the path ends with an extension of a non-HTML resource (skipped without navigating). */
export function hasNonHtmlExtension(url: URL): boolean {
  const last = url.pathname.split('/').pop() ?? '';
  const dot = last.lastIndexOf('.');
  return dot > 0 && NON_HTML_EXTENSIONS.has(last.slice(dot + 1).toLowerCase());
}

export function isHtmlContentType(contentType: string): boolean {
  const type = contentType.split(';')[0]!.trim().toLowerCase();
  return type === 'text/html' || type === 'application/xhtml+xml';
}

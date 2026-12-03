import { createHash } from 'node:crypto';
import type { ColorScheme, ImageFormat, Viewport } from '../config/types.js';

/**
 * Deterministic output layout:
 *
 *   <output>/<host>/<path>/<viewport>-<width>x<height>[@<dpr>x][-viewport][-dark].<format>
 *
 * - `<host>`: hostname, `http_` prefix for plain HTTP, `_<port>` for non-default ports.
 * - `<path>`: one directory per path segment; `index` for the root path.
 * - Segments are lowercase `[a-z0-9._-]`. Whenever the URL cannot be represented exactly
 *   (query string, trailing slash, characters that had to be replaced, uppercase letters,
 *   reserved or over-long names), the last directory gets `~<hash>` — a stable hash of the
 *   normalized URL. `~` is never produced otherwise, so hashed and plain names cannot collide.
 * - The file name encodes viewport, CSS size, pixel density (when not 1), viewport-only mode
 *   and dark color scheme, so different captures never share a file.
 *
 * Names are safe on macOS, Linux and Windows (no reserved characters or device names,
 * no trailing dots, case-insensitive uniqueness, bounded length).
 */

const SEGMENT_MAX = 60;
const PATH_MAX = 160;
const HASH_LENGTH = 10;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
/** Segments that look like our output files get a `~` so they never clash with a file. */
const OUTPUT_LIKE = /\.(png|webp|avif|json|tmp)$/i;

export function urlHash(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, HASH_LENGTH);
}

interface Segment {
  value: string;
  exact: boolean;
}

/** Maps a raw (percent-encoded) URL component to a safe directory name. */
export function sanitizeSegment(raw: string): Segment {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Keep malformed escapes as they are.
  }
  let value = decoded
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '');
  let exact = value === raw;

  if (!value) {
    value = 'segment';
    exact = false;
  }
  if (WINDOWS_RESERVED.test(value.split('.')[0]!)) {
    value = `_${value}`;
    exact = false;
  }
  if (value.length > SEGMENT_MAX) {
    value = value.slice(0, SEGMENT_MAX).replace(/[._-]+$/, '');
    exact = false;
  }
  if (OUTPUT_LIKE.test(value)) {
    value = `${value}~`;
    exact = false;
  }
  return { value, exact };
}

/** `example.com`, `http_example.com`, `example.com_8443`, `http_127.0.0.1_3000`, `ipv6_--1`. */
export function hostDirectory(url: URL): Segment {
  const prefix = url.protocol === 'http:' ? 'http_' : '';
  const port = url.port ? `_${url.port}` : '';
  if (url.hostname.startsWith('[')) {
    const address = url.hostname.slice(1, -1).replace(/:/g, '-');
    return { value: `${prefix}ipv6_${address}${port}`, exact: true };
  }
  const host = sanitizeSegment(url.hostname);
  return { value: `${prefix}${host.value}${port}`, exact: host.exact };
}

/** Directory segments (relative to the output root) for a page URL. */
export function pageDirectory(url: URL): string[] {
  const host = hostDirectory(url);
  const raw = url.pathname.split('/').slice(1);
  const isRoot = url.pathname === '/';
  const trailingSlash = !isRoot && raw.at(-1) === '';
  let exact = host.exact && !url.search && !trailingSlash;

  const segments: string[] = [];
  if (isRoot) {
    segments.push('index');
  } else {
    const parts = trailingSlash ? raw.slice(0, -1) : raw;
    for (const part of parts) {
      const segment = sanitizeSegment(part);
      exact &&= segment.exact;
      segments.push(segment.value);
    }
    // "/index" would share the root page's directory.
    if (segments.length === 1 && segments[0] === 'index') exact = false;
  }

  // Bound the total length, keeping the leading segments.
  let length = host.value.length;
  let kept = 0;
  while (kept < segments.length && length + segments[kept]!.length + 1 <= PATH_MAX) {
    length += segments[kept]!.length + 1;
    kept++;
  }
  if (kept < segments.length) {
    segments.length = Math.max(kept, 1);
    segments[segments.length - 1] = segments.at(-1)!.slice(0, SEGMENT_MAX);
    exact = false;
  }

  if (!exact) {
    segments[segments.length - 1] = `${segments.at(-1)}~${urlHash(url.href)}`;
  }
  return [host.value, ...segments];
}

export interface CaptureVariant {
  viewport: Pick<Viewport, 'name' | 'width' | 'height' | 'deviceScaleFactor'>;
  fullPage: boolean;
  colorScheme: ColorScheme;
}

/** `desktop-1440x900`, `retina-800x600@2x`, `mobile-420x932-viewport`, `wide-1920x1080-dark`. */
export function captureBaseName(variant: CaptureVariant): string {
  const { viewport } = variant;
  const scale = viewport.deviceScaleFactor === 1 ? '' : `@${viewport.deviceScaleFactor}x`;
  const mode = variant.fullPage ? '' : '-viewport';
  const scheme = variant.colorScheme === 'dark' ? '-dark' : '';
  return `${viewport.name.toLowerCase()}-${viewport.width}x${viewport.height}${scale}${mode}${scheme}`;
}

export interface OutputPlan {
  /** Directory segments relative to the output root. */
  directory: string[];
  /** File name without extension. */
  baseName: string;
  /** Relative path (forward slashes) per format. */
  files: Partial<Record<ImageFormat, string>>;
  /** True when the run registry had to add a suffix (should not happen with distinct URLs). */
  collided: boolean;
}

/**
 * Reserves output paths for one run. Paths are compared case-insensitively; a duplicate
 * (only possible on a hash collision) gets a numeric suffix instead of overwriting.
 */
export class OutputRegistry {
  readonly #used = new Set<string>();

  plan(url: string, variant: CaptureVariant, formats: readonly ImageFormat[]): OutputPlan {
    const directory = pageDirectory(new URL(url));
    const base = captureBaseName(variant);
    let baseName = base;
    for (let n = 2; this.#used.has(`${directory.join('/')}/${baseName}`.toLowerCase()); n++) {
      baseName = `${base}-${n}`;
    }
    this.#used.add(`${directory.join('/')}/${baseName}`.toLowerCase());

    const files: OutputPlan['files'] = {};
    for (const format of formats) files[format] = [...directory, `${baseName}.${format}`].join('/');
    return { directory, baseName, files, collided: baseName !== base };
  }
}

import { FORMAT_EXTENSIONS } from '../config/defaults.js';
import type { ColorScheme, ImageFormat, Viewport } from '../config/types.js';

/**
 * Deterministic output layout:
 *
 *   <output>/<host>/<path>/<viewport>-<width>x<height>[@<dpr>x][-out<scale>x][-viewport][-dark].<ext>
 *
 * - `<host>`: hostname, `http_` prefix for plain HTTP, `_<port>` for non-default ports.
 * - `<path>`: one directory per path segment; `index` for the root path.
 * - Segments are lowercase `[a-z0-9._-]`; characters outside it are replaced by `-`. The
 *   hierarchy follows the route, with no hash or marker: `/sobre` -> `<host>/sobre/`.
 * - Different URLs can map to the same directory (`/about`, `/about/`, `/About`, `?page=2`).
 *   That is never resolved silently: {@link OutputRegistry} detects when a file name is already
 *   taken in the run and gives it a numeric suffix (`-2`, `-3`, ...), reported as a
 *   `FILENAME_COLLISION` warning, so nothing is overwritten.
 * - The file name encodes viewport, CSS size, capture scale (when not 1), output scale (when
 *   downscaled), viewport-only mode and dark color scheme, so different captures never share a file.
 *
 * Names are safe on macOS, Linux and Windows (no reserved characters or device names,
 * no trailing dots, case-insensitive uniqueness, bounded length).
 */

const SEGMENT_MAX = 60;
const PATH_MAX = 160;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
/** Segments that look like our output files get a trailing `_` so they never clash with a file. */
const OUTPUT_LIKE = /\.(png|webp|avif|jpe?g|json|tmp)$/i;

/** Maps a raw (percent-encoded) URL component to a safe directory name. */
export function sanitizeSegment(raw: string): string {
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

  if (!value) value = 'segment';
  if (WINDOWS_RESERVED.test(value.split('.')[0]!)) {
    value = `_${value}`;
  }
  if (value.length > SEGMENT_MAX) {
    value = value.slice(0, SEGMENT_MAX).replace(/[._-]+$/, '');
  }
  if (OUTPUT_LIKE.test(value)) {
    value = `${value}_`;
  }
  return value;
}

/** `example.com`, `http_example.com`, `example.com_8443`, `http_127.0.0.1_3000`, `ipv6_--1`. */
export function hostDirectory(url: URL): string {
  const prefix = url.protocol === 'http:' ? 'http_' : '';
  const port = url.port ? `_${url.port}` : '';
  if (url.hostname.startsWith('[')) {
    const address = url.hostname.slice(1, -1).replace(/:/g, '-');
    return `${prefix}ipv6_${address}${port}`;
  }
  const host = sanitizeSegment(url.hostname);
  return `${prefix}${host}${port}`;
}

/** Directory segments (relative to the output root) for a page URL. */
export function pageDirectory(url: URL): string[] {
  const host = hostDirectory(url);
  const raw = url.pathname.split('/').slice(1);
  const isRoot = url.pathname === '/';
  const trailingSlash = !isRoot && raw.at(-1) === '';

  const segments: string[] = [];
  if (isRoot) {
    segments.push('index');
  } else {
    const parts = trailingSlash ? raw.slice(0, -1) : raw;
    for (const part of parts) {
      segments.push(sanitizeSegment(part));
    }
  }

  // Bound the total length, keeping the leading segments.
  let length = host.length;
  let kept = 0;
  while (kept < segments.length && length + segments[kept]!.length + 1 <= PATH_MAX) {
    length += segments[kept]!.length + 1;
    kept++;
  }
  if (kept < segments.length) {
    segments.length = Math.max(kept, 1);
    segments[segments.length - 1] = segments.at(-1)!.slice(0, SEGMENT_MAX);
  }

  return [host, ...segments];
}

export interface CaptureVariant {
  viewport: Pick<Viewport, 'name' | 'width' | 'height' | 'deviceScaleFactor' | 'outputScaleFactor'>;
  fullPage: boolean;
  colorScheme: ColorScheme;
}

/**
 * `desktop-1440x900@2x`, `og-1200x630`, `desktop-1440x900@2x-out1x`, `mobile-420x932@2x-viewport`,
 * `wide-1920x1080@2x-dark`. `@<n>x` is the capture scale (omitted at 1); `-out<n>x` the output
 * scale when the capture was downscaled.
 */
export function captureBaseName(variant: CaptureVariant): string {
  const { viewport } = variant;
  const capture = viewport.deviceScaleFactor;
  const output = viewport.outputScaleFactor ?? capture;
  const scale =
    (capture === 1 ? '' : `@${capture}x`) + (output === capture ? '' : `-out${output}x`);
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
  /** True when the run registry had to add a suffix (distinct URLs can share a directory). */
  collided: boolean;
}

/**
 * Reserves output paths for one run. Paths are compared case-insensitively; a file name
 * already taken in this run gets a numeric suffix instead of overwriting.
 */
export class OutputRegistry {
  readonly #used = new Set<string>();

  plan(url: string, variant: CaptureVariant, formats: readonly ImageFormat[]): OutputPlan {
    return this.planFile(pageDirectory(new URL(url)), captureBaseName(variant), formats);
  }

  /** Reserves `<directory>/<base>.<format>` for each format, suffixing `base` on a clash. */
  planFile(directory: string[], base: string, formats: readonly ImageFormat[]): OutputPlan {
    let baseName = base;
    for (let n = 2; this.#used.has(`${directory.join('/')}/${baseName}`.toLowerCase()); n++) {
      baseName = `${base}-${n}`;
    }
    this.#used.add(`${directory.join('/')}/${baseName}`.toLowerCase());

    const files: OutputPlan['files'] = {};
    for (const format of formats)
      files[format] = [...directory, `${baseName}.${FORMAT_EXTENSIONS[format]}`].join('/');
    return { directory, baseName, files, collided: baseName !== base };
  }
}

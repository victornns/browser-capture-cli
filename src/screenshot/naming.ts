import { FORMAT_EXTENSIONS, VIEWPORT_NAMES, VIEWPORTS } from '../config/defaults.js';
import type { ColorScheme, ImageFormat, Viewport } from '../config/types.js';

/**
 * Deterministic output layout:
 *
 *   <output>/<host>/<path>/<viewport>-<width>[@<dpr>x][-out<scale>x]-fullpage[-dark].<ext>
 *   <output>/<host>/<path>/<viewport>-<width>x<height>[@<dpr>x][-out<scale>x]-viewport[-dark].<ext>
 *
 * - `<host>`: hostname, `http_` prefix for plain HTTP, `_<port>` for non-default ports.
 * - `<path>`: one directory per path segment; `index` for the root path.
 * - Segments are lowercase `[a-z0-9._-]`; characters outside it are replaced by `-`. The
 *   hierarchy follows the route, with no hash or marker: `/sobre` -> `<host>/sobre/`.
 * - Different URLs can map to the same directory (`/about`, `/about/`, `/About`, `?page=2`).
 *   That is never resolved silently: {@link OutputRegistry} detects when a file name is already
 *   taken in the run and gives it a numeric suffix (`-2`, `-3`, ...), reported as a
 *   `FILENAME_COLLISION` warning, so nothing is overwritten.
 * - The file name encodes viewport, CSS width, capture scale (when not 1), output scale (when
 *   downscaled), capture mode and dark color scheme, so different captures never share a file.
 * - The height is part of the name only when it is the height of the image: a viewport-only
 *   capture (`-viewport`) is exactly `<width>x<height>` CSS pixels, while a full-page capture
 *   (`-fullpage`) is as tall as the page, which is only known after capturing. (The viewport
 *   height of a full-page capture is not in the name; it belongs to the preset and the manifest.)
 *   Names depend on the request only, never on the result, so they are known before the browser
 *   opens: the existing-files policy, collision handling and the manifest rely on that.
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

/** `@<n>x` is the capture scale (omitted at 1); `-out<n>x` the output scale when downscaled. */
function scaleSuffix(capture: number, output: number): string {
  return (capture === 1 ? '' : `@${capture}x`) + (output === capture ? '' : `-out${output}x`);
}

/**
 * Full page: `desktop-1440@2x-fullpage`, `wide-1920@2x-out1x-fullpage-dark`.
 * Viewport only: `mobile-420x932@2x-viewport`, `og-1200x630-viewport`.
 * The height is only in the name of viewport-only captures, where it is the image's (see above).
 */
export function captureBaseName(variant: CaptureVariant): string {
  const { viewport, fullPage } = variant;
  const capture = viewport.deviceScaleFactor;
  const scale = scaleSuffix(capture, viewport.outputScaleFactor ?? capture);
  const size = fullPage ? `${viewport.width}` : `${viewport.width}x${viewport.height}`;
  const mode = fullPage ? '-fullpage' : '-viewport';
  const scheme = variant.colorScheme === 'dark' ? '-dark' : '';
  return `${viewport.name.toLowerCase()}-${size}${scale}${mode}${scheme}`;
}

/**
 * A preset capture name, optionally prefixed (`<prefix>-`); group 2 keeps its mode/scheme markers.
 * The height is optional (full-page names have none) and `-fullpage` may be absent: names written
 * before full-page captures were marked (`desktop-1440x900@2x`) are still recognized.
 */
const CAPTURE_NAME = new RegExp(
  `^(?:(.+?)-)?(?:${VIEWPORT_NAMES.join('|')})-\\d+(?:x\\d+)?(?:@\\d+(?:\\.\\d+)?x)?` +
    '(?:-out\\d+(?:\\.\\d+)?x)?((?:-fullpage|-viewport)?(?:-dark)?)$'
);

/** Preset that an image of `width` physical pixels belongs to: the smallest one that holds it. */
export function viewportForWidth(width: number): Viewport {
  const presets = Object.values(VIEWPORTS);
  return (
    presets.find((preset) => width <= preset.width * preset.deviceScaleFactor) ?? presets.at(-1)!
  );
}

/**
 * File name of a converted image, following the capture convention
 * `<name>-<viewport>-<width>x<height>@2x`, e.g. `hero.png` (2880×1800) → `hero-desktop-1440x900@2x`.
 * The viewport is the smallest preset whose physical width (CSS width × 2) holds the image,
 * or the largest one for wider images. Width and height are CSS pixels at the preset scale: the
 * height is known here, so (as in `-viewport` names) it is the height of the image, and there
 * is no `-fullpage` marker.
 * A source already named like a capture (`desktop-1440@2x-fullpage-dark`) is not prefixed again;
 * its `-viewport` / `-dark` markers are kept, and `-fullpage` is dropped.
 */
export function convertBaseName(stem: string, width: number, height: number): string {
  const { name, deviceScaleFactor } = viewportForWidth(width);
  const match = CAPTURE_NAME.exec(stem);
  const css = {
    width: Math.max(1, Math.round(width / deviceScaleFactor)),
    height: Math.max(1, Math.round(height / deviceScaleFactor)),
  };
  const capture =
    `${name}-${css.width}x${css.height}` + scaleSuffix(deviceScaleFactor, deviceScaleFactor);
  const base = match ? match[1] : stem;
  const markers = match ? match[2]!.replace(/^-fullpage/, '') : '';
  return `${base ? `${base}-` : ''}${capture}${markers}`;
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

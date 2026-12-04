import type {
  ImageFormat,
  MergedTargetSettings,
  ResolvedRunSettings,
  Viewport,
  ViewportName,
} from './types.js';

/**
 * Internal defaults (lowest precedence). All values live here.
 */

/** Capture scale of the presets (sharp text and edges on HiDPI screens). */
export const PRESET_DEVICE_SCALE_FACTOR = 2;

function preset(name: ViewportName, width: number, height: number): Readonly<Viewport> {
  return Object.freeze({
    name,
    width,
    height,
    deviceScaleFactor: PRESET_DEVICE_SCALE_FACTOR,
    emulation: 'responsive',
    isMobile: false,
    hasTouch: false,
  });
}

/** Responsive viewport presets (CSS sizes, captured at scale 2). */
export const VIEWPORTS: Readonly<Record<ViewportName, Readonly<Viewport>>> = Object.freeze({
  mobile: preset('mobile', 420, 932),
  tablet: preset('tablet', 820, 1180),
  desktop: preset('desktop', 1440, 900),
  wide: preset('wide', 1920, 1080),
});

export const VIEWPORT_NAMES = Object.keys(VIEWPORTS) as ViewportName[];

export const IMAGE_FORMATS: readonly ImageFormat[] = Object.freeze(['png', 'webp', 'avif', 'jpeg']);

/** Name of each format in messages. */
export const FORMAT_LABELS: Readonly<Record<ImageFormat, string>> = Object.freeze({
  png: 'PNG',
  webp: 'WebP',
  avif: 'AVIF',
  jpeg: 'JPEG',
});

/** File extension written for each format (`jpeg` files use `.jpg`). */
export const FORMAT_EXTENSIONS: Readonly<Record<ImageFormat, string>> = Object.freeze({
  png: 'png',
  webp: 'webp',
  avif: 'avif',
  jpeg: 'jpg',
});

/** Bounds enforced by validation. */
export const VIEWPORT_BOUNDS = Object.freeze({
  minSize: 100,
  maxSize: 7680,
  minScale: 0.5,
  maxScale: 4,
  maxViewports: 16,
  minOutputScale: 0.25,
});

/**
 * Tallest image (physical pixels) captured in one Chromium screenshot. Taller captures come back
 * corrupted, so full pages beyond it are captured in tiles and stitched.
 */
export const CAPTURE_TILE_MAX_HEIGHT = 16_383;

/** Largest image width/height each format can encode (applied to exported files). */
export const FORMAT_MAX_DIMENSION: Readonly<Record<ImageFormat, number>> = Object.freeze({
  png: 2_147_483_647,
  webp: 16_383,
  avif: 16_383,
  jpeg: 65_535,
});

export const DEFAULT_TARGET_SETTINGS: Readonly<MergedTargetSettings> = deepFreeze({
  viewports: [...VIEWPORT_NAMES],
  deviceScaleFactor: undefined,
  outputScaleFactor: undefined,
  formats: ['png', 'webp'],
  quality: { webp: 'lossless', avif: 85, jpeg: 90 },
  fullPage: true,
  autoScroll: true,
  waitForFonts: true,
  waitForImages: true,
  delay: 500,
  waitForSelector: undefined,
  hideSelectors: [],
  removeSelectors: [],
  animations: 'allow',
  colorScheme: 'light',
  limits: {
    maxHeight: 32_768,
    maxPixels: 100_000_000,
    scrollTimeout: 15_000,
    readyTimeout: 10_000,
  },
  userAgent: undefined,
  navigationTimeout: 60_000,
  timeout: 30_000,
  crawl: {
    enabled: false,
    strategy: 'auto',
    maxDepth: 3,
    maxPages: 50,
    maxDuration: 120_000,
    crawlDelay: 500,
    respectRobotsTxt: true,
    scope: 'origin',
    allowedPaths: [],
    excludedPaths: [],
    maxQueryVariants: 10,
    sitemaps: [],
  },
  network: {
    allowPrivateNetwork: false,
  },
});

export const DEFAULT_RUN_SETTINGS: Readonly<ResolvedRunSettings> = deepFreeze({
  output: 'output',
  concurrency: 2,
  retries: 1,
  retryDelay: 1000,
  existingFiles: 'skip',
  manifest: true,
  failFast: false,
  maxJobs: 1000,
  maxRunDuration: 3_600_000,
  shareSession: false,
  browser: {
    headless: true,
    executablePath: undefined,
    args: ['--disable-dev-shm-usage'],
  },
});

/**
 * Chromium flags always added at launch, after `browser.args`. WebRTC may only use proxied
 * connections, so it cannot open UDP sockets that bypass the network policy proxy.
 */
export const ENFORCED_BROWSER_ARGS: readonly string[] = Object.freeze([
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
]);

/** HTTP statuses of direct captures that are treated as transient (retried). */
export const TRANSIENT_HTTP_STATUSES: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);

/** Bounds for run settings. */
export const RUN_LIMITS = Object.freeze({
  maxConcurrency: 16,
  maxRetries: 5,
  maxRetryDelay: 30_000,
  retryBackoffFactor: 2,
});

/** Source extensions `convert` recognizes for each format (lowercase; matched case-insensitively). */
export const SOURCE_EXTENSIONS: Readonly<Record<ImageFormat, readonly string[]>> = Object.freeze({
  png: ['.png'],
  webp: ['.webp'],
  avif: ['.avif'],
  jpeg: ['.jpg', '.jpeg'],
});

/** Default `convert` output directory, inside the run output directory. */
export const CONVERTED_DIR = 'converted';

/** Lossless WebP effort (0-6): slowest setting, smallest files; pixels are identical. */
export const WEBP_LOSSLESS_EFFORT = 6;

/** Manifests directory inside the output root (never produced by host directory names). */
export const MANIFEST_DIR = '_manifests';

/** AVIF chroma subsampling (full chroma resolution keeps text and UI edges sharp). */
export const AVIF_CHROMA_SUBSAMPLING = '4:4:4';

/** JPEG chroma subsampling (same reason as AVIF). */
export const JPEG_CHROMA_SUBSAMPLING = '4:4:4';

/**
 * Resource types the crawler aborts to speed up link discovery.
 * Screenshots load every resource (subject to the network policy).
 */
export const CRAWLER_BLOCKED_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'font',
  'media',
  'websocket',
]);

/**
 * Internal crawler bounds (per target). They keep queues, sitemap processing and
 * robots.txt handling bounded regardless of configuration.
 */
export const CRAWL_LIMITS = Object.freeze({
  /** Distinct URLs ever queued per target = maxPages × this factor (min. `minQueue`). */
  queueFactor: 5,
  minQueue: 100,
  /** URLs longer than this are skipped (crawl-trap guard). */
  maxUrlLength: 2048,
  /** Paths with more segments are skipped. */
  maxPathSegments: 25,
  /** A path segment repeated this many times marks a trap (e.g. /a/b/a/b/a/b). */
  maxRepeatedSegment: 3,
  /** Sitemap files fetched per target (indexes included). */
  maxSitemapFiles: 20,
  /** Nested sitemap index depth. */
  maxSitemapIndexDepth: 2,
  /** URLs read from sitemaps per target (before filtering). */
  maxSitemapUrls: 50_000,
  /** Maximum sitemap size, compressed and decompressed. */
  maxSitemapBytes: 10 * 1024 * 1024,
  /** Maximum robots.txt size (RFC 9309 requires at least 500 KiB). */
  maxRobotsBytes: 512 * 1024,
  /** Timeout for each robots.txt / sitemap request. */
  fetchTimeout: 30_000,
  maxRedirects: 5,
  /** Upper bound for a robots.txt Crawl-delay. */
  maxRobotsCrawlDelay: 10_000,
  /** Detailed `skipped` entries kept per target (counts are always complete). */
  maxSkippedEntries: 500,
});

/** Product token used to match robots.txt groups. */
export const ROBOTS_USER_AGENT_TOKEN = 'browser-capture';

/** Readiness tuning. */
export const READINESS = Object.freeze({
  networkIdleTime: 500,
  networkIdleConcurrency: 2,
  scrollStepDelay: 100,
  stabilitySamples: 3,
  stabilityInterval: 100,
});

/** Maximum time spent resolving a hostname for the network policy. */
export const DNS_LOOKUP_TIMEOUT = 10_000;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

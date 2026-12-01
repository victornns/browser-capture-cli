import type {
  ResolvedRunSettings,
  ResolvedTargetSettings,
  Viewport,
  ViewportName,
} from './types.js';

/**
 * Internal defaults (lowest precedence). All values live here.
 */

export const VIEWPORTS: Readonly<Record<ViewportName, Readonly<Viewport>>> = Object.freeze({
  mobile: Object.freeze({ name: 'mobile', width: 375, height: 667 }),
  tablet: Object.freeze({ name: 'tablet', width: 768, height: 1024 }),
  desktop: Object.freeze({ name: 'desktop', width: 1920, height: 1080 }),
  '4k': Object.freeze({ name: '4k', width: 3840, height: 2160 }),
});

export const VIEWPORT_NAMES = Object.keys(VIEWPORTS) as ViewportName[];

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export const DEFAULT_TARGET_SETTINGS: Readonly<ResolvedTargetSettings> = deepFreeze({
  viewports: ['desktop'],
  userAgent: DEFAULT_USER_AGENT,
  navigationTimeout: 60_000,
  timeout: 30_000,
  crawl: {
    enabled: false,
    maxDepth: 2,
    allowedPaths: [],
    excludedPaths: [],
    delay: 1000,
  },
  network: {
    allowPrivateNetwork: false,
  },
});

export const DEFAULT_RUN_SETTINGS: Readonly<ResolvedRunSettings> = deepFreeze({
  output: 'output/screenshots',
  browser: {
    headless: true,
    executablePath: undefined,
    args: ['--disable-dev-shm-usage'],
  },
});

/** Resource types aborted to speed up page loads. */
export const BLOCKED_RESOURCE_TYPES: ReadonlySet<string> = new Set(['font', 'media', 'websocket']);

/** Maximum time spent resolving a hostname for the network policy. */
export const DNS_LOOKUP_TIMEOUT = 10_000;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

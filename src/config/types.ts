/**
 * Public configuration contracts.
 */

export type ViewportName = 'mobile' | 'tablet' | 'desktop' | '4k';

export interface Viewport {
  name: ViewportName;
  width: number;
  height: number;
}

export interface CrawlSettings {
  /** Crawl from each target URL and capture the discovered pages. Default: `false`. */
  enabled?: boolean;
  /** Maximum link depth from the target URL (the target itself is depth 0). Default: `2`. */
  maxDepth?: number;
  /** Only follow links whose path starts with one of these prefixes. Default: `[]` (all). */
  allowedPaths?: string[];
  /** Never follow links whose path starts with one of these prefixes. Default: `[]`. */
  excludedPaths?: string[];
  /** Delay in milliseconds between crawled pages. Default: `1000`. */
  delay?: number;
}

export interface NetworkSettings {
  /**
   * Allow navigation, redirects and subresource requests to localhost, private,
   * link-local and other reserved addresses. Default: `false`.
   * Intended for local development only.
   */
  allowPrivateNetwork?: boolean;
}

/**
 * Settings that can be set globally, per domain, per URL or per execution.
 */
export interface TargetSettings {
  /** Viewport presets to capture. Default: `['desktop']`. */
  viewports?: ViewportName[];
  /** User agent sent by the browser. */
  userAgent?: string;
  /** Navigation timeout in milliseconds. Default: `60000`. */
  navigationTimeout?: number;
  /** Default timeout for other page operations in milliseconds. Default: `30000`. */
  timeout?: number;
  /** `true` is shorthand for `{ enabled: true }`. Crawling is disabled by default. */
  crawl?: boolean | CrawlSettings;
  network?: NetworkSettings;
}

export interface UrlConfig extends TargetSettings {
  url: string;
}

export interface BrowserSettings {
  /** Default: `true`. */
  headless?: boolean;
  /** Use a specific Chrome/Chromium executable instead of the Puppeteer-managed one. */
  executablePath?: string;
  /**
   * Extra Chromium arguments. Replaces the defaults. Flags that weaken Chromium security
   * (e.g. `--no-sandbox`) are never added by default and are the caller's responsibility.
   */
  args?: string[];
}

export interface BrowserCaptureConfig extends TargetSettings {
  /** Screenshot output directory, resolved against the current working directory. */
  output?: string;
  browser?: BrowserSettings;
  /** Settings per hostname (exact, case-insensitive match), e.g. `{ 'example.com': { ... } }`. */
  domains?: Record<string, TargetSettings>;
  /** URLs to process when none are passed explicitly, optionally with per-URL settings. */
  urls?: Array<string | UrlConfig>;
}

export interface ResolvedCrawlSettings {
  enabled: boolean;
  maxDepth: number;
  allowedPaths: string[];
  excludedPaths: string[];
  delay: number;
}

export interface ResolvedTargetSettings {
  viewports: ViewportName[];
  userAgent: string;
  navigationTimeout: number;
  timeout: number;
  crawl: ResolvedCrawlSettings;
  network: Required<NetworkSettings>;
}

export interface ResolvedBrowserSettings {
  headless: boolean;
  executablePath: string | undefined;
  args: string[];
}

export interface ResolvedRunSettings {
  output: string;
  browser: ResolvedBrowserSettings;
}

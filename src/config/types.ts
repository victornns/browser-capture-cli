/**
 * Public configuration contracts.
 */

export type ViewportName = 'mobile' | 'tablet' | 'desktop' | 'wide';

/** Responsive viewport: only the window size and pixel density change. */
export interface CustomViewport {
  /** Used in file names: letters, digits, `-` and `_` (max. 32 characters). */
  name: string;
  width: number;
  height: number;
  /** Capture scale (physical pixels per CSS pixel). Default: the global `deviceScaleFactor`, else `1`. */
  deviceScaleFactor?: number;
}

/**
 * Real device emulation using a Puppeteer device descriptor (e.g. `'iPhone 15 Pro'`):
 * viewport, pixel density, mobile meta viewport, touch events and the device user agent.
 */
export interface DeviceViewport {
  name: string;
  device: string;
}

export type ViewportInput = ViewportName | CustomViewport | DeviceViewport;

/** A resolved viewport. */
export interface Viewport {
  name: string;
  width: number;
  height: number;
  /** Capture scale: physical pixels per CSS pixel rendered by Chromium. */
  deviceScaleFactor: number;
  /**
   * Output scale: pixels per CSS pixel in the exported files (`≤ deviceScaleFactor`). Lower values
   * downscale the capture with Lanczos3 (supersampling). Set on resolved viewports; when absent,
   * equal to `deviceScaleFactor`.
   */
  outputScaleFactor?: number;
  /** `responsive`: window size only. `device`: full device emulation. */
  emulation: 'responsive' | 'device';
  isMobile: boolean;
  hasTouch: boolean;
  /** Puppeteer device name when `emulation` is `device`. */
  device?: string;
  /** Device user agent when `emulation` is `device`. */
  userAgent?: string;
}

export type ImageFormat = 'png' | 'webp' | 'avif' | 'jpeg';

/**
 * Proportional resize. With both measures the image fits inside the box (aspect ratio kept).
 * Without measures the original dimensions are preserved.
 */
export interface ResizeSettings {
  /** Maximum width in pixels. */
  width?: number;
  /** Maximum height in pixels. */
  height?: number;
  /** Allow enlarging images smaller than the requested size. Default: `false`. */
  upscale?: boolean;
}

/** WebP encoding mode: `'lossless'` or a lossy quality from 1 to 100. */
export type WebpQuality = number | 'lossless';

export interface QualitySettings {
  /**
   * `'lossless'` (default) keeps every pixel exactly; 1–100 selects lossy WebP.
   */
  webp?: WebpQuality;
  /** 1–100. Default: `85` (chroma subsampling 4:4:4). */
  avif?: number;
  /** 1–100. Default: `90` (chroma subsampling 4:4:4). JPEG has no alpha: transparency is flattened onto white. */
  jpeg?: number;
}

export interface CaptureLimits {
  /**
   * Maximum captured height in physical pixels (CSS height × deviceScaleFactor), a memory
   * protection. Taller pages are truncated with a `PAGE_TRUNCATED` warning. Pages taller than
   * a single Chromium capture allows are captured in tiles and stitched. Default: `32768`
   * (16384 CSS pixels at scale 2). Format limits (e.g. 16383 px for WebP/AVIF) apply separately
   * to each exported file.
   */
  maxHeight?: number;
  /** Maximum captured image area in physical pixels (memory protection). Default: `100_000_000`. */
  maxPixels?: number;
  /** Maximum time spent auto-scrolling, in milliseconds. Default: `15000`. */
  scrollTimeout?: number;
  /**
   * Time budget for readiness checks after load (network idle, selector, fonts, images,
   * layout stability), in milliseconds. Default: `10000`.
   */
  readyTimeout?: number;
}

export type AnimationMode = 'allow' | 'disable';
export type ColorScheme = 'light' | 'dark';

/**
 * - `links`: breadth-first link discovery from the target.
 * - `sitemap`: the target plus the URLs listed in its sitemaps (no link following).
 * - `auto`: sitemap URLs and link discovery combined; links only when there is no sitemap.
 */
export type CrawlStrategy = 'auto' | 'links' | 'sitemap';

/**
 * - `origin`: same scheme, host and port as the target (after its redirects).
 * - `hostname`: same hostname, any scheme or port.
 * - `subdomains`: the target's hostname and its subdomains.
 */
export type CrawlScope = 'origin' | 'hostname' | 'subdomains';

export interface CrawlSettings {
  /** Crawl from each target URL and capture the discovered pages. Default: `false`. */
  enabled?: boolean;
  /** Default: `'auto'`. */
  strategy?: CrawlStrategy;
  /**
   * Maximum depth. The target is depth 0, sitemap URLs are depth 1, and each followed link adds 1.
   * `0` crawls only the target. Default: `3`.
   */
  maxDepth?: number;
  /** Maximum number of valid pages per target (the target included). Default: `50`. */
  maxPages?: number;
  /** Maximum crawl time per target, in milliseconds. Default: `120000`. */
  maxDuration?: number;
  /** Delay between page navigations, in milliseconds. Default: `500`. */
  crawlDelay?: number;
  /** @deprecated Use `crawlDelay`. */
  delay?: number;
  /** Honour robots.txt rules for discovered URLs (and its Crawl-delay). Default: `true`. */
  respectRobotsTxt?: boolean;
  /** Which discovered URLs are in scope. Default: `'origin'`. */
  scope?: CrawlScope;
  /**
   * Only follow URLs whose path matches one of these. A plain path matches on segment
   * boundaries (`/blog` matches `/blog` and `/blog/x`, not `/blogger`); `*` matches within a
   * segment and `**` across segments (`/docs/**`). Default: `[]` (all).
   */
  allowedPaths?: string[];
  /** Never follow URLs whose path matches one of these (same syntax). Default: `[]`. */
  excludedPaths?: string[];
  /** Maximum distinct query strings followed per path. Default: `10`. */
  maxQueryVariants?: number;
  /** Additional sitemap URLs (besides robots.txt and `/sitemap.xml`). Default: `[]`. */
  sitemaps?: string[];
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
  /** Viewports to capture. Default: `['mobile', 'tablet', 'desktop', 'wide']`. */
  viewports?: ViewportInput[];
  /**
   * Capture scale for preset viewports and custom viewports without their own
   * `deviceScaleFactor` (device viewports keep the descriptor's). Default: presets `2`, custom `1`.
   */
  deviceScaleFactor?: number;
  /**
   * Output scale in pixels per CSS pixel; must not exceed the capture scale of any viewport.
   * E.g. `deviceScaleFactor: 2, outputScaleFactor: 1` renders at 2× and exports 1× files
   * (supersampling). Default: the capture scale (no resampling).
   */
  outputScaleFactor?: number;
  /** Output formats, all derived from a single PNG capture. Default: `['png', 'webp']` (both lossless). */
  formats?: ImageFormat[];
  quality?: QualitySettings;
  /** Capture the full scrollable page instead of the viewport only. Default: `true`. */
  fullPage?: boolean;
  /** Scroll through the page before a full-page capture to trigger lazy loading. Default: `true`. */
  autoScroll?: boolean;
  /** Wait for web fonts. Default: `true`. */
  waitForFonts?: boolean;
  /** Wait for images to finish loading. Default: `true`. */
  waitForImages?: boolean;
  /** Extra delay before capturing, in milliseconds. Default: `500`. */
  delay?: number;
  /** Wait for this selector before capturing; missing elements fail the screenshot. */
  waitForSelector?: string;
  /** Hide matching elements (`visibility: hidden`). Default: `[]`. */
  hideSelectors?: string[];
  /** Remove matching elements from the DOM before capturing. Default: `[]`. */
  removeSelectors?: string[];
  /** `allow` keeps animations; `disable` stops CSS animations and transitions. Default: `allow`. */
  animations?: AnimationMode;
  /** Emulated `prefers-color-scheme`. Default: `light`. */
  colorScheme?: ColorScheme;
  limits?: CaptureLimits;
  /** User agent override. Default: the installed Chromium's user agent (without "Headless"). */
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
   * Extra Chromium arguments. Replaces the defaults (`['--disable-dev-shm-usage']`). Flags that
   * weaken Chromium security (e.g. `--no-sandbox`) are never added by default and are the
   * caller's responsibility. `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` is
   * always appended.
   */
  args?: string[];
}

/** What to do when an output file already exists. */
export type ExistingFilesPolicy = 'skip' | 'overwrite' | 'error';

/**
 * Execution-wide settings (global config or explicit options; not per domain/URL).
 */
export interface RunSettings {
  /** Output root, resolved against the current working directory. Default: `'output'`. */
  output?: string;
  /** Screenshot jobs (URL × viewport) processed in parallel. Default: `2`. */
  concurrency?: number;
  /** Additional attempts for transient failures (network errors, timeouts, crashes). Default: `1`. */
  retries?: number;
  /** Initial retry backoff in milliseconds, doubled per attempt (max. 30 s). Default: `1000`. */
  retryDelay?: number;
  /** Default: `'skip'` (existing files are kept and reported as skipped). */
  existingFiles?: ExistingFilesPolicy;
  /** Write a JSON manifest for each run under `<output>/_manifests/`. Default: `true`. */
  manifest?: boolean;
  /** Stop the run after the first failed screenshot. Default: `false`. */
  failFast?: boolean;
  /** Maximum screenshot jobs per run; extra jobs are not run. Default: `1000`. */
  maxJobs?: number;
  /** Maximum run duration in milliseconds (crawling included). Default: `3600000`. */
  maxRunDuration?: number;
  /**
   * Share one browser session (cookies, storage, cache) between all screenshot jobs of a run.
   * By default every job runs in its own isolated browser context. Default: `false`.
   */
  shareSession?: boolean;
}

export interface BrowserCaptureConfig extends TargetSettings, RunSettings {
  browser?: BrowserSettings;
  /** Settings per hostname (exact, case-insensitive match), e.g. `{ 'example.com': { ... } }`. */
  domains?: Record<string, TargetSettings>;
  /** URLs to process when none are passed explicitly, optionally with per-URL settings. */
  urls?: Array<string | UrlConfig>;
}

export interface ResolvedCrawlSettings {
  enabled: boolean;
  strategy: CrawlStrategy;
  maxDepth: number;
  maxPages: number;
  maxDuration: number;
  crawlDelay: number;
  respectRobotsTxt: boolean;
  scope: CrawlScope;
  allowedPaths: string[];
  excludedPaths: string[];
  maxQueryVariants: number;
  sitemaps: string[];
}

/** Settings after merging all layers, before viewports are resolved. */
export interface MergedTargetSettings {
  viewports: ViewportInput[];
  deviceScaleFactor: number | undefined;
  outputScaleFactor: number | undefined;
  formats: ImageFormat[];
  quality: Required<QualitySettings>;
  fullPage: boolean;
  autoScroll: boolean;
  waitForFonts: boolean;
  waitForImages: boolean;
  delay: number;
  waitForSelector: string | undefined;
  hideSelectors: string[];
  removeSelectors: string[];
  animations: AnimationMode;
  colorScheme: ColorScheme;
  limits: Required<CaptureLimits>;
  userAgent: string | undefined;
  navigationTimeout: number;
  timeout: number;
  crawl: ResolvedCrawlSettings;
  network: Required<NetworkSettings>;
}

export interface ResolvedTargetSettings extends Omit<MergedTargetSettings, 'viewports'> {
  viewports: Viewport[];
}

/** Settings of `convert()` after merging all layers. */
export interface ResolvedConvertSettings {
  /** Output formats. */
  formats: ImageFormat[];
  /** Source formats to convert, recognized by file extension (default: all). */
  sourceFormats: ImageFormat[];
  quality: Required<QualitySettings>;
  resize: ResizeSettings;
  recursive: boolean;
  /** Output directory (default: `<output>/converted`). */
  output: string;
  concurrency: number;
  existingFiles: ExistingFilesPolicy;
  manifest: boolean;
}

export interface ResolvedBrowserSettings {
  headless: boolean;
  executablePath: string | undefined;
  args: string[];
}

export interface ResolvedRunSettings extends Required<RunSettings> {
  browser: ResolvedBrowserSettings;
}

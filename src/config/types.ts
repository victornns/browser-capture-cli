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
  /** Default: `1`. */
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
  deviceScaleFactor: number;
  /** `responsive`: window size only. `device`: full device emulation. */
  emulation: 'responsive' | 'device';
  isMobile: boolean;
  hasTouch: boolean;
  /** Puppeteer device name when `emulation` is `device`. */
  device?: string;
  /** Device user agent when `emulation` is `device`. */
  userAgent?: string;
}

export type ImageFormat = 'png' | 'webp' | 'avif';

export interface QualitySettings {
  /** 1–100. Default: `90`. */
  webp?: number;
  /** 1–100. Default: `80` (chroma subsampling 4:4:4). */
  avif?: number;
}

export interface CaptureLimits {
  /**
   * Maximum image height in physical pixels (CSS height × deviceScaleFactor). Taller pages are
   * truncated with a warning. Default: `16383` (the largest height WebP and AVIF can encode).
   */
  maxHeight?: number;
  /** Maximum image area in physical pixels. Default: `50_000_000`. */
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
  /** Viewports to capture. Default: `['mobile', 'tablet', 'desktop', 'wide']`. */
  viewports?: ViewportInput[];
  /** Output formats, all derived from a single PNG capture. Default: `['png']`. */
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

/** Settings after merging all layers, before viewports are resolved. */
export interface MergedTargetSettings {
  viewports: ViewportInput[];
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

export interface ResolvedBrowserSettings {
  headless: boolean;
  executablePath: string | undefined;
  args: string[];
}

export interface ResolvedRunSettings {
  output: string;
  browser: ResolvedBrowserSettings;
}

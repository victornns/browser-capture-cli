import type { Browser } from 'puppeteer';
import type {
  BrowserCaptureConfig,
  BrowserSettings,
  TargetSettings,
  UrlConfig,
} from '../config/types.js';
import type { CrawledPage, CrawlFailure } from '../crawler/crawler.js';
import type { OperationError } from '../errors.js';
import type { FileResult } from '../screenshot/export.js';
import type { ScreenshotOutcome } from '../screenshot/screenshot.js';

/** A URL, or a URL with its own settings. */
export type Target = string | URL | UrlConfig;

export type ProgressEvent =
  | { type: 'target:rejected'; rejection: TargetRejection }
  | { type: 'crawl:page'; page: CrawledPage }
  | { type: 'crawl:error'; failure: CrawlFailure }
  | { type: 'screenshot'; result: ScreenshotOutcome; index: number; total: number };

/**
 * Explicit execution options (highest precedence). Target-level keys override
 * per-URL, domain and global configuration.
 */
export interface RunOptions extends TargetSettings {
  /** Global configuration (e.g. from `loadConfig()` or `defineConfig()`). */
  config?: BrowserCaptureConfig;
  /** Browser launch settings; override `config.browser`. Ignored when `browser` is given. */
  launch?: BrowserSettings;
  /** Reuse an existing Puppeteer browser. It is not closed; an isolated context is used. */
  browser?: Browser;
  /** Aborts the run; open pages and the browser context are closed. */
  signal?: AbortSignal;
  onProgress?: (event: ProgressEvent) => void;
}

export interface CaptureOptions extends RunOptions {
  /** Output directory; overrides `config.output`. Default: `output/screenshots`. */
  output?: string;
}

export type CrawlOptions = RunOptions;

/** An input that was rejected before any navigation (invalid or blocked URL). */
export interface TargetRejection {
  input: string;
  error: OperationError;
}

export interface CrawlResult {
  /** `true` when no input was rejected and no page failed. */
  ok: boolean;
  /** Discovered pages, deduplicated across targets, in discovery order. */
  pages: CrawledPage[];
  errors: CrawlFailure[];
  rejected: TargetRejection[];
  startedAt: string;
  durationMs: number;
}

export interface CaptureStats {
  /** Accepted target URLs. */
  targets: number;
  /** Distinct pages captured (targets, or discovered pages when crawling). */
  pages: number;
  /** URL × viewport captures. */
  screenshots: number;
  /** Captures with every format exported. */
  succeeded: number;
  /** Captures that failed or exported only some formats (`partial`). */
  failed: number;
  /** Captures that exported some, but not all, formats. */
  partial: number;
  rejected: number;
  /** Files requested (captures × formats). */
  files: number;
  filesWritten: number;
  filesFailed: number;
  /** Captures with at least one warning. */
  warnings: number;
}

export interface CaptureResult {
  /** `true` when nothing was rejected, no crawl page failed and every file was written. */
  ok: boolean;
  /** Absolute output directory. */
  outputDir: string;
  screenshots: ScreenshotOutcome[];
  /** Every requested file (URL × viewport × format), in order. */
  files: FileResult[];
  rejected: TargetRejection[];
  /** Present when crawling was enabled for at least one target. */
  crawl?: { pages: CrawledPage[]; errors: CrawlFailure[] };
  stats: CaptureStats;
  startedAt: string;
  durationMs: number;
}

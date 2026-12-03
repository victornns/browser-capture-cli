import type { Browser } from 'puppeteer';
import type {
  BrowserCaptureConfig,
  BrowserSettings,
  RunSettings,
  TargetSettings,
  UrlConfig,
} from '../config/types.js';
import type {
  CrawledPage,
  CrawlFailure,
  CrawlSkip,
  CrawlWarning,
  SeedCrawlSummary,
  SkipReason,
} from '../crawler/crawler.js';
import type { OperationError } from '../errors.js';
import type { FileResult } from '../screenshot/export.js';
import type { ScreenshotOutcome } from '../screenshot/screenshot.js';

/** A URL, or a URL with its own settings. */
export type Target = string | URL | UrlConfig;

export type ProgressEvent =
  | { type: 'target:rejected'; rejection: TargetRejection }
  | { type: 'crawl:page'; page: CrawledPage }
  | { type: 'crawl:error'; failure: CrawlFailure }
  | { type: 'crawl:warning'; warning: CrawlWarning }
  | { type: 'crawl:done'; summary: SeedCrawlSummary }
  | {
      type: 'screenshot';
      result: ScreenshotOutcome;
      /** Completed screenshots so far (1-based), for progress display. */
      index: number;
      total: number;
      /** Position of this job in `CaptureResult.screenshots`. */
      jobIndex: number;
    }
  | {
      type: 'retry';
      url: string;
      viewport: string;
      /** The attempt that failed (1-based). */
      attempt: number;
      delayMs: number;
      error: OperationError;
    }
  | { type: 'manifest'; path: string };

/**
 * Explicit execution options (highest precedence). Target-level keys override
 * per-URL, domain and global configuration.
 */
export interface RunOptions extends TargetSettings {
  /** Global configuration (e.g. from `loadConfig()` or `defineConfig()`). */
  config?: BrowserCaptureConfig;
  /** Browser launch settings; override `config.browser`. Ignored when `browser` is given. */
  launch?: BrowserSettings;
  /**
   * Reuse an existing Puppeteer browser. It is never closed; the run works in browser contexts
   * of its own. Without `allowPrivateNetwork`, those contexts use a policy proxy listening on
   * 127.0.0.1, so the browser must run on the same machine (or network namespace).
   */
  browser?: Browser;
  /** Aborts the run; open pages and the browser context are closed. */
  signal?: AbortSignal;
  onProgress?: (event: ProgressEvent) => void;
}

/** Run-level keys (`output`, `concurrency`, `retries`, …) override `config`. */
export interface CaptureOptions extends RunOptions, RunSettings {}

export type CrawlOptions = RunOptions;

/** An input that was rejected before any navigation (invalid or blocked URL). */
export interface TargetRejection {
  input: string;
  error: OperationError;
}

export interface CrawlTotals {
  /** Targets crawled. */
  seeds: number;
  pages: number;
  errors: number;
  navigations: number;
  discovered: number;
  queued: number;
  sitemapUrls: number;
  skipped: Partial<Record<SkipReason, number>>;
  /** Valid pages also found from an earlier target (listed once in `pages`). */
  duplicatesAcrossSeeds: number;
}

/** Crawl outcome shared by `crawl()` and `capture()` with crawling. */
export interface CrawlReport {
  /** Valid pages (2xx HTML, unique final URLs across targets), in discovery order. */
  pages: CrawledPage[];
  /** Navigation failures and non-2xx responses. */
  errors: CrawlFailure[];
  /** URLs deliberately not crawled (robots, non-HTML, redirects out of scope, limits…). */
  skipped: CrawlSkip[];
  warnings: CrawlWarning[];
  /** One summary per target: stop reason, robots.txt status, sitemaps, statistics. */
  seeds: SeedCrawlSummary[];
  stats: CrawlTotals;
}

export interface CrawlResult extends CrawlReport {
  /** `true` when no input was rejected and no page failed (warnings and skips are fine). */
  ok: boolean;
  rejected: TargetRejection[];
  startedAt: string;
  durationMs: number;
}

export interface CaptureStats {
  /** Accepted target URLs. */
  targets: number;
  /** Distinct pages to capture (targets, or discovered pages when crawling). */
  pages: number;
  /** Screenshot jobs (URL × viewport) run or cancelled. */
  jobs: number;
  /** Jobs not created because of `maxJobs`. */
  jobsDropped: number;
  /** Entries in `screenshots` (= `jobs`). */
  screenshots: number;
  /** Captured, every file written (or already present with `skip`). */
  succeeded: number;
  /** Not captured because every file already existed (`existingFiles: 'skip'`). */
  skipped: number;
  /** Not ok: `partial`, `failed` or `cancelled`. */
  failed: number;
  partial: number;
  cancelled: number;
  rejected: number;
  /** Files requested (jobs × formats). */
  files: number;
  filesWritten: number;
  filesSkipped: number;
  filesFailed: number;
  /** Retry attempts made for transient failures. */
  retries: number;
  /** Screenshots with at least one warning. */
  warnings: number;
}

/**
 * - `completed`: every job ran.
 * - `fail-fast`: stopped after a failure (`failFast: true`); remaining jobs are `cancelled`.
 * - `max-run-duration`: `maxRunDuration` elapsed; remaining jobs are `cancelled`.
 * (A user abort rejects with an AbortError; the manifest still records the partial run.)
 */
export type RunStopReason = 'completed' | 'fail-fast' | 'max-run-duration';

export interface RunWarning {
  code: 'JOB_LIMIT' | 'MANIFEST_FAILED';
  message: string;
}

export interface RunInfo {
  /** Unique, sortable run identifier (also the manifest file name). */
  id: string;
  stopReason: RunStopReason;
  warnings: RunWarning[];
}

export interface CaptureResult {
  /**
   * `true` when nothing was rejected, no crawl page failed, the run completed and every
   * screenshot is `success` or `skipped`.
   */
  ok: boolean;
  /** Absolute output root. */
  outputDir: string;
  /** One entry per job, in deterministic job order (not completion order). */
  screenshots: ScreenshotOutcome[];
  /** Every requested file (job × format), in the same order. */
  files: FileResult[];
  rejected: TargetRejection[];
  /** Present when crawling was enabled for at least one target. */
  crawl?: CrawlReport;
  run: RunInfo;
  /** Absolute path of the run manifest (when written). */
  manifestPath?: string;
  stats: CaptureStats;
  startedAt: string;
  durationMs: number;
}

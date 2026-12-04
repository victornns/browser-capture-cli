import type { Browser } from 'puppeteer';
import type {
  BrowserCaptureConfig,
  BrowserSettings,
  ExistingFilesPolicy,
  ImageFormat,
  QualitySettings,
  ResizeSettings,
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
import type { CaptureWarning, OperationError } from '../errors.js';
import type { FileResult } from '../screenshot/export.js';
import type { ScreenshotOutcome } from '../screenshot/screenshot.js';

/** A viewport as configured: its CSS size and the two scales that turn it into pixels. */
export interface ViewportSize {
  /** CSS pixels. */
  width: number;
  height: number;
  /** Capture scale: physical pixels per CSS pixel rendered by Chromium. */
  deviceScaleFactor: number;
  /** Pixels per CSS pixel of the exported files (`≤ deviceScaleFactor`). */
  outputScaleFactor: number;
}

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
      /** The job's viewport as configured: CSS size and scales (`result` reports physical pixels). */
      viewportSize: ViewportSize;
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

/** An input that was rejected before any work (invalid or blocked URL, unusable path). */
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

/** Options of `convert()`. */
export interface ConvertOptions {
  /** Global configuration; `formats`, `quality`, `output`, `concurrency`, … apply as in `capture()`. */
  config?: BrowserCaptureConfig;
  /** Output formats. Default: `['png', 'webp']` (both lossless). */
  formats?: ImageFormat[];
  /**
   * Source formats to convert; other images are ignored in directories and rejected when passed
   * as files. Recognized by file extension (`.jpg` and `.jpeg` are `jpeg`); the content is
   * validated when the image is read. Default: all of `IMAGE_FORMATS`.
   */
  sourceFormats?: ImageFormat[];
  quality?: QualitySettings;
  /** Proportional resize; the original dimensions are kept without it. */
  resize?: ResizeSettings;
  /** Look for images in the subdirectories of directory inputs. Default: `false`. */
  recursive?: boolean;
  /**
   * Output directory. Default: `<output>/converted` (`output` from `config`, else `"output"`).
   * Directory inputs keep their structure below it; file inputs are written directly in it.
   */
  output?: string;
  /** Images converted in parallel. Default: `2`. */
  concurrency?: number;
  /** Default: `skip` (kept only when produced from the same source with the same settings). */
  existingFiles?: ExistingFilesPolicy;
  /** Write a manifest to `<output>/_manifests/<runId>.json`. Default: `true`. */
  manifest?: boolean;
  /** Aborts the run; the call rejects with an AbortError. */
  signal?: AbortSignal;
  onProgress?: (event: ConvertProgressEvent) => void;
}

type WithoutCaptureFields<T> = T extends unknown ? Omit<T, 'url' | 'viewport'> : never;

/** A converted file: a `FileResult` without the capture-only `url` and `viewport`. */
export type ConvertFileResult = WithoutCaptureFields<FileResult>;

export interface ConvertImageResult {
  /** Absolute path of the source image. */
  source: string;
  /** Source dimensions (absent when the image could not be read). */
  width?: number;
  height?: number;
  /** `success`/`skipped`: every file written/kept; `partial`: some failed; `cancelled`: not run. */
  status: 'success' | 'skipped' | 'partial' | 'failed' | 'cancelled';
  ok: boolean;
  error?: OperationError;
  durationMs: number;
  /** One entry per requested format, in `formats` order. */
  files: ConvertFileResult[];
  warnings: CaptureWarning[];
}

export type ConvertProgressEvent =
  | { type: 'input:rejected'; rejection: TargetRejection }
  | { type: 'image'; result: ConvertImageResult; index: number; total: number }
  | { type: 'manifest'; path: string };

export interface ConvertStats {
  images: number;
  succeeded: number;
  skipped: number;
  failed: number;
  partial: number;
  cancelled: number;
  rejected: number;
  files: number;
  filesWritten: number;
  filesSkipped: number;
  filesFailed: number;
  warnings: number;
}

export interface ConvertResult {
  /** `true` when nothing was rejected and every image is `success` or `skipped`. */
  ok: boolean;
  /** Absolute output directory. */
  outputDir: string;
  /** One entry per source image, in input order (directory contents sorted by path). */
  images: ConvertImageResult[];
  files: ConvertFileResult[];
  /** Inputs that are missing, unsupported or empty directories' errors. */
  rejected: TargetRejection[];
  run: { id: string; warnings: RunWarning[] };
  manifestPath?: string;
  stats: ConvertStats;
  startedAt: string;
  durationMs: number;
}

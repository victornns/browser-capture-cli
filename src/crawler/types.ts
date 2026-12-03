import type { CrawlStrategy } from '../config/types.js';
import type { OperationError } from '../errors.js';

/** How a URL was discovered. */
export type DiscoverySource = 'seed' | 'sitemap' | 'link';

export interface CrawledPage {
  /** Final normalized URL after redirects (the page identity used for deduplication). */
  url: string;
  /** Normalized URL that was requested. */
  requestedUrl: string;
  /** HTTP status of the final response (2xx). */
  status: number;
  contentType: string;
  /** 0 for the target, 1 for sitemap URLs, +1 per followed link. */
  depth: number;
  source: DiscoverySource;
  /** Page that linked to it, or the sitemap that listed it. */
  foundOn?: string;
  /** Normalized target URL the crawl started from. */
  seed: string;
  timestamp: number;
}

export interface CrawlFailure {
  /** Normalized URL that was requested. */
  url: string;
  finalUrl?: string;
  status?: number;
  depth: number;
  source: DiscoverySource;
  foundOn?: string;
  seed: string;
  /** `NAVIGATION_FAILED`, `BLOCKED_URL` or `HTTP_ERROR` (4xx/5xx and other non-2xx). */
  error: OperationError;
}

/**
 * Why a URL was not crawled. Every reason is counted in `stats.skipped`; the reasons that
 * explain a decision about a specific URL are also listed in `skipped` (see {@link CrawlSkip}).
 */
export type SkipReason =
  | 'invalid'
  | 'duplicate'
  | 'max-depth'
  | 'out-of-scope'
  | 'path-filter'
  | 'robots'
  | 'non-html'
  | 'query-limit'
  | 'trap'
  | 'queue-limit'
  | 'redirect-out-of-scope'
  | 'redirect-duplicate';

/** Reasons recorded individually in `skipped` (the others are only counted). */
export const LISTED_SKIP_REASONS: ReadonlySet<SkipReason> = new Set<SkipReason>([
  'robots',
  'non-html',
  'query-limit',
  'trap',
  'queue-limit',
  'redirect-out-of-scope',
  'redirect-duplicate',
]);

export interface CrawlSkip {
  url: string;
  finalUrl?: string;
  status?: number;
  depth: number;
  source: DiscoverySource;
  foundOn?: string;
  seed: string;
  reason: SkipReason;
  detail?: string;
}

export type CrawlWarningCode =
  | 'ROBOTS_UNAVAILABLE'
  | 'CRAWL_DELAY_CAPPED'
  | 'SITEMAP_NOT_FOUND'
  | 'SITEMAP_ERROR'
  | 'SITEMAP_LIMIT'
  | 'QUEUE_LIMIT'
  | 'SKIPPED_TRUNCATED';

export interface CrawlWarning {
  code: CrawlWarningCode;
  message: string;
  seed: string;
  url?: string;
}

/**
 * - `completed`: nothing left to crawl.
 * - `max-pages`: `maxPages` valid pages reached with URLs still queued.
 * - `max-duration`: `maxDuration` elapsed.
 * - `interrupted`: the capture run was stopped (`maxRunDuration`, fail-fast) during the crawl;
 *   the pages found so far are kept.
 * (An aborted crawl rejects with an AbortError instead.)
 */
export type CrawlStopReason = 'completed' | 'max-pages' | 'max-duration' | 'interrupted';

/** robots.txt handling for a target: `unavailable` (5xx/network error) disallows discovery. */
export type RobotsStatus = 'found' | 'not-found' | 'unavailable' | 'disabled';

export interface CrawlStats {
  /** Distinct URLs considered (links, sitemap entries, redirect targets). */
  discovered: number;
  /** URLs accepted into the queue. */
  queued: number;
  /** Page navigations performed. */
  navigations: number;
  pages: number;
  errors: number;
  skipped: Partial<Record<SkipReason, number>>;
  /** URLs read from sitemaps (before filtering). */
  sitemapUrls: number;
}

export interface SeedCrawlSummary {
  /** Normalized target URL. */
  seed: string;
  /** Target URL after its redirects; the base for scope, robots.txt and sitemaps. */
  baseUrl: string;
  strategy: CrawlStrategy;
  stopReason: CrawlStopReason;
  robots: RobotsStatus;
  /** Sitemap files that were read. */
  sitemaps: string[];
  stats: CrawlStats;
  durationMs: number;
}

export interface SeedCrawlResult extends SeedCrawlSummary {
  pages: CrawledPage[];
  errors: CrawlFailure[];
  skipped: CrawlSkip[];
  warnings: CrawlWarning[];
}

import { setTimeout as sleep } from 'node:timers/promises';
import type { BrowserContext, Page } from 'puppeteer';
import { isDownloadAbort, navigate, preparePage } from '../browser/page.js';
import { withPage } from '../browser/session.js';
import {
  CRAWL_LIMITS,
  CRAWLER_BLOCKED_RESOURCE_TYPES,
  ROBOTS_USER_AGENT_TOKEN,
} from '../config/defaults.js';
import type { ResolvedTargetSettings } from '../config/types.js';
import { errorMessage, type OperationError, toOperationError } from '../errors.js';
import { fetchResource, type FetchOptions, type FetchResponse } from '../security/http.js';
import type { NetworkGuard } from '../security/network.js';
import { ALLOWED_PROTOCOLS } from '../security/url.js';
import { VERSION } from '../version.js';
import { Frontier, type QueueItem } from './frontier.js';
import { ALLOW_ALL, DISALLOW_ALL, parseRobotsTxt, type RobotsRules } from './robots.js';
import { discoverSitemaps, type SitemapCandidate } from './sitemap.js';
import {
  type CrawledPage,
  type CrawlFailure,
  type CrawlSkip,
  type CrawlStopReason,
  type CrawlWarning,
  type CrawlWarningCode,
  LISTED_SKIP_REASONS,
  type RobotsStatus,
  type SeedCrawlResult,
  type SkipReason,
} from './types.js';
import {
  hasNonHtmlExtension,
  isHtmlContentType,
  isInScope,
  isLikelyTrap,
  normalizeUrl,
  passesPathFilters,
} from './url.js';

export type * from './types.js';

/**
 * Crawls from one target URL.
 *
 * 1. The target is visited first (depth 0); its final URL after redirects becomes the base
 *    for scope, robots.txt and sitemap discovery.
 * 2. robots.txt is loaded (unless disabled). It applies to discovered URLs, never to the target.
 * 3. Depending on the strategy, the target's links and/or sitemap URLs are queued.
 * 4. The queue is processed breadth-first until it is empty, `maxPages` valid pages were found
 *    or `maxDuration` elapsed.
 *
 * Only 2xx HTML responses are pages. Per-URL problems are recorded; they never stop the crawl.
 */

export interface CrawlFromOptions {
  context: BrowserContext;
  guard: NetworkGuard;
  /** Aborts the crawl: it rejects with the abort reason. */
  signal?: AbortSignal;
  /**
   * Stops the crawl early: the page in flight is interrupted and the result gathered so far
   * is returned with `stopReason: 'interrupted'`.
   */
  stopSignal?: AbortSignal;
  onPage?: (page: CrawledPage) => void;
  onError?: (failure: CrawlFailure) => void;
  onWarning?: (warning: CrawlWarning) => void;
  /** Override for robots.txt/sitemap requests (tests). */
  fetch?: (url: string, options: FetchOptions) => Promise<FetchResponse>;
}

const MAX_LINKS_PER_PAGE = 1000;
const FETCH_USER_AGENT = `Mozilla/5.0 (compatible; ${ROBOTS_USER_AGENT_TOKEN}/${VERSION})`;

type Visit =
  | { kind: 'page'; status: number; finalUrl: string; contentType: string; links: string[] }
  | { kind: 'skip'; reason: SkipReason; status?: number; finalUrl?: string; detail?: string }
  | { kind: 'error'; error: OperationError; status?: number; finalUrl?: string };

async function collectLinks(page: Page): Promise<string[]> {
  const hrefs = await page.$$eval('a[href], area[href]', (elements) =>
    elements.map((element) => (element as HTMLAnchorElement).href)
  );
  return hrefs.slice(0, MAX_LINKS_PER_PAGE);
}

export async function crawlFrom(
  seed: URL,
  settings: ResolvedTargetSettings,
  options: CrawlFromOptions
): Promise<SeedCrawlResult> {
  const crawl = settings.crawl;
  const { signal, stopSignal } = options;
  /** Cancels in-flight work on abort or stop. */
  const workSignal =
    signal && stopSignal ? AbortSignal.any([signal, stopSignal]) : (signal ?? stopSignal);
  /** Rethrows an abort; `true` when the crawl was stopped early. */
  const halted = () => {
    signal?.throwIfAborted();
    return stopSignal?.aborted === true;
  };
  const startedAt = Date.now();
  const deadline = startedAt + crawl.maxDuration;
  const remaining = () => deadline - Date.now();

  const seedUrl = normalizeUrl(seed.href);
  const capacity = Math.max(CRAWL_LIMITS.minQueue, crawl.maxPages * CRAWL_LIMITS.queueFactor);
  const frontier = new Frontier(capacity, crawl.maxQueryVariants);
  const followLinks = crawl.strategy !== 'sitemap';

  const pages: CrawledPage[] = [];
  const errors: CrawlFailure[] = [];
  const skipped: CrawlSkip[] = [];
  const warnings: CrawlWarning[] = [];
  const skipCounts: Partial<Record<SkipReason, number>> = {};
  const validUrls = new Set<string>();
  let navigations = 0;
  let sitemapUrls = 0;
  let sitemapsRead: string[] = [];
  let base = new URL(seedUrl);
  let robots: RobotsRules = ALLOW_ALL;
  let robotsStatus: RobotsStatus = crawl.respectRobotsTxt ? 'not-found' : 'disabled';
  let delay = crawl.crawlDelay;
  const warned = new Set<CrawlWarningCode>();

  const warn = (code: CrawlWarningCode, message: string, url?: string, once = false) => {
    if (once && warned.has(code)) return;
    warned.add(code);
    const warning: CrawlWarning = { code, message, seed: seedUrl, ...(url ? { url } : {}) };
    warnings.push(warning);
    options.onWarning?.(warning);
  };

  const skip = (
    item: QueueItem,
    reason: SkipReason,
    extra: Pick<CrawlSkip, 'finalUrl' | 'status' | 'detail'> = {}
  ) => {
    skipCounts[reason] = (skipCounts[reason] ?? 0) + 1;
    if (!LISTED_SKIP_REASONS.has(reason)) return;
    if (skipped.length >= CRAWL_LIMITS.maxSkippedEntries) {
      warn(
        'SKIPPED_TRUNCATED',
        `Only the first ${CRAWL_LIMITS.maxSkippedEntries} skipped URLs are listed`,
        undefined,
        true
      );
      return;
    }
    skipped.push({ ...item, seed: seedUrl, reason, ...extra });
  };

  const fail = (
    item: QueueItem,
    error: OperationError,
    extra: { status?: number; finalUrl?: string } = {}
  ) => {
    const failure: CrawlFailure = { ...item, seed: seedUrl, error, ...extra };
    errors.push(failure);
    options.onError?.(failure);
  };

  /** Applies every discovery rule to a candidate URL and queues it when accepted. */
  const consider = (raw: string, depth: number, source: QueueItem['source'], foundOn?: string) => {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      skipCounts.invalid = (skipCounts.invalid ?? 0) + 1;
      return;
    }
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol) || parsed.username || parsed.password) {
      skipCounts.invalid = (skipCounts.invalid ?? 0) + 1;
      return;
    }
    const url = normalizeUrl(parsed.href);
    if (!frontier.markSeen(url)) {
      skipCounts.duplicate = (skipCounts.duplicate ?? 0) + 1;
      return;
    }
    parsed = new URL(url);
    const item: QueueItem = { url, depth, source, ...(foundOn ? { foundOn } : {}) };

    if (depth > crawl.maxDepth) return skip(item, 'max-depth');
    if (!isInScope(parsed, base, crawl.scope)) return skip(item, 'out-of-scope');
    if (!passesPathFilters(parsed.pathname, crawl.allowedPaths, crawl.excludedPaths)) {
      return skip(item, 'path-filter');
    }
    if (isLikelyTrap(parsed)) return skip(item, 'trap');
    if (hasNonHtmlExtension(parsed)) return skip(item, 'non-html', { detail: 'file extension' });
    if (!robots.isAllowed(parsed)) return skip(item, 'robots');

    const rejected = frontier.enqueue(item, parsed);
    if (rejected) {
      skip(item, rejected);
      if (rejected === 'queue-limit') {
        warn(
          'QUEUE_LIMIT',
          `Queue limit of ${capacity} URLs reached; further URLs were dropped`,
          undefined,
          true
        );
      }
    }
  };

  const visit = (item: QueueItem, extractLinks: boolean): Promise<Visit> => {
    navigations++;
    const pageSettings = {
      ...settings,
      navigationTimeout: Math.max(1000, Math.min(settings.navigationTimeout, remaining())),
    };
    return withPage(
      options.context,
      async (page) => {
        const diagnostics = await preparePage(page, pageSettings, options.guard, {
          blockedResourceTypes: CRAWLER_BLOCKED_RESOURCE_TYPES,
        });
        let response;
        try {
          response = await navigate(page, item.url, diagnostics);
        } catch (error) {
          if (isDownloadAbort(error)) {
            return { kind: 'skip', reason: 'non-html', detail: 'download' } as const;
          }
          throw error;
        }

        const finalUrl = normalizeUrl(page.url());
        const status = response?.status() ?? 0;
        if (status < 200 || status > 299) {
          const message = status ? `HTTP ${status}` : 'No HTTP response';
          return {
            kind: 'error',
            status,
            finalUrl,
            error: { code: 'HTTP_ERROR', message },
          } as const;
        }
        const contentType =
          response?.headers()['content-type'] || (await page.evaluate(() => document.contentType));
        if (!isHtmlContentType(contentType)) {
          return {
            kind: 'skip',
            reason: 'non-html',
            status,
            finalUrl,
            detail: contentType,
          } as const;
        }
        const links = extractLinks ? await collectLinks(page) : [];
        return { kind: 'page', status, finalUrl, contentType, links } as const;
      },
      workSignal
    );
  };

  /** Records a visit and returns the links to follow. */
  const record = (item: QueueItem, outcome: Visit): string[] => {
    if (outcome.kind === 'error') {
      fail(item, outcome.error, { status: outcome.status, finalUrl: outcome.finalUrl });
      return [];
    }
    if (outcome.kind === 'skip') {
      skip(item, outcome.reason, {
        status: outcome.status,
        finalUrl: outcome.finalUrl,
        detail: outcome.detail,
      });
      return [];
    }

    const final = new URL(outcome.finalUrl);
    if (item.source !== 'seed') {
      const extra = { finalUrl: outcome.finalUrl, status: outcome.status };
      if (!isInScope(final, base, crawl.scope)) {
        skip(item, 'redirect-out-of-scope', extra);
        return [];
      }
      if (validUrls.has(outcome.finalUrl)) {
        skip(item, 'redirect-duplicate', extra);
        return [];
      }
      if (outcome.finalUrl !== item.url && !robots.isAllowed(final)) {
        skip(item, 'robots', extra);
        return [];
      }
    }

    frontier.markSeen(outcome.finalUrl);
    validUrls.add(outcome.finalUrl);
    const page: CrawledPage = {
      url: outcome.finalUrl,
      requestedUrl: item.url,
      status: outcome.status,
      contentType: outcome.contentType,
      depth: item.depth,
      source: item.source,
      ...(item.foundOn ? { foundOn: item.foundOn } : {}),
      seed: seedUrl,
      timestamp: Date.now(),
    };
    pages.push(page);
    options.onPage?.(page);
    return outcome.links;
  };

  const fetcher = (url: string, maxBytes: number, accept: string) =>
    (options.fetch ?? fetchResource)(url, {
      guard: options.guard,
      policy: settings.network,
      timeout: Math.max(1, Math.min(CRAWL_LIMITS.fetchTimeout, remaining())),
      maxBytes,
      accept,
      userAgent: settings.userAgent ?? FETCH_USER_AGENT,
      maxRedirects: CRAWL_LIMITS.maxRedirects,
      signal: workSignal,
    });

  let stopReason: CrawlStopReason = 'completed';
  const finish = (): SeedCrawlResult => ({
    seed: seedUrl,
    baseUrl: base.href,
    strategy: crawl.strategy,
    stopReason,
    robots: robotsStatus,
    sitemaps: sitemapsRead,
    stats: {
      discovered: frontier.seenCount,
      queued: frontier.queued,
      navigations,
      pages: pages.length,
      errors: errors.length,
      skipped: skipCounts,
      sitemapUrls,
    },
    durationMs: Date.now() - startedAt,
    pages,
    errors,
    skipped,
    warnings,
  });
  const interrupted = () => {
    stopReason = 'interrupted';
    return finish();
  };

  // 1. The target.
  frontier.markSeen(seedUrl);
  const seedItem: QueueItem = { url: seedUrl, depth: 0, source: 'seed' };
  let seedLinks: string[] = [];
  let seedFinal = seedUrl;
  try {
    const outcome = await visit(seedItem, followLinks && crawl.maxDepth > 0);
    if (outcome.finalUrl) {
      seedFinal = outcome.finalUrl;
      base = new URL(outcome.finalUrl);
    }
    seedLinks = record(seedItem, outcome);
  } catch (error) {
    if (halted()) return interrupted();
    fail(seedItem, toOperationError(error, 'NAVIGATION_FAILED'));
  }

  // 2. robots.txt (RFC 9309: 4xx = no rules; 5xx/unreachable = disallow everything).
  if (crawl.respectRobotsTxt) {
    const robotsUrl = new URL('/robots.txt', base.origin).href;
    try {
      const response = await fetcher(
        robotsUrl,
        CRAWL_LIMITS.maxRobotsBytes,
        'text/plain,*/*;q=0.5'
      );
      if (response.status >= 200 && response.status < 300) {
        robots = parseRobotsTxt(response.body.toString('utf8'), ROBOTS_USER_AGENT_TOKEN);
        robotsStatus = 'found';
      } else if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        robotsStatus = 'not-found';
      } else {
        throw new Error(`HTTP ${response.status}`);
      }
    } catch (error) {
      if (halted()) return interrupted();
      robots = DISALLOW_ALL;
      robotsStatus = 'unavailable';
      warn(
        'ROBOTS_UNAVAILABLE',
        `robots.txt is unavailable (${errorMessage(error)}); discovered URLs are treated as disallowed`,
        robotsUrl
      );
    }
    if (robots.crawlDelay !== undefined && robots.crawlDelay > delay) {
      if (robots.crawlDelay > CRAWL_LIMITS.maxRobotsCrawlDelay) {
        warn(
          'CRAWL_DELAY_CAPPED',
          `robots.txt Crawl-delay of ${robots.crawlDelay}ms capped at ${CRAWL_LIMITS.maxRobotsCrawlDelay}ms`
        );
      }
      delay = Math.min(robots.crawlDelay, CRAWL_LIMITS.maxRobotsCrawlDelay);
    }
  }

  // 3. Links of the target.
  for (const link of seedLinks) consider(link, 1, 'link', seedFinal);

  // 4. Sitemaps.
  if (crawl.strategy !== 'links') {
    const candidates: SitemapCandidate[] = [...crawl.sitemaps, ...robots.sitemaps].map((url) => ({
      url,
    }));
    if (candidates.length === 0) {
      candidates.push({ url: new URL('/sitemap.xml', base.origin).href, guessed: true });
    }
    const discovery = await discoverSitemaps(candidates, {
      seed: seedUrl,
      fetch: (url) =>
        fetcher(
          url,
          CRAWL_LIMITS.maxSitemapBytes,
          'application/xml,text/xml,application/gzip,text/plain;q=0.8,*/*;q=0.5'
        ),
      signal: workSignal,
      deadline,
    }).catch((error: unknown) => {
      if (halted()) return undefined;
      throw error;
    });
    if (!discovery) return interrupted();
    for (const warning of discovery.warnings) warn(warning.code, warning.message, warning.url);
    sitemapsRead = discovery.sitemaps;
    sitemapUrls = discovery.entries.length;
    for (const entry of discovery.entries) consider(entry.url, 1, 'sitemap', entry.sitemap);
    if (discovery.entries.length === 0) {
      warn(
        'SITEMAP_NOT_FOUND',
        crawl.strategy === 'auto'
          ? 'No sitemap URLs found; using link discovery only'
          : 'No sitemap URLs found; only the target was crawled'
      );
    }
  }

  // 5. Breadth-first processing.
  for (;;) {
    if (halted()) return interrupted();
    if (frontier.size === 0) {
      // Nothing left, but possibly only because the deadline cut a navigation short.
      if (remaining() <= 0) stopReason = 'max-duration';
      break;
    }
    if (pages.length >= crawl.maxPages) {
      stopReason = 'max-pages';
      break;
    }
    if (remaining() <= 0) {
      stopReason = 'max-duration';
      break;
    }
    if (delay > 0) {
      if (remaining() <= delay) {
        stopReason = 'max-duration';
        break;
      }
      try {
        await sleep(delay, undefined, { signal: workSignal });
      } catch (error) {
        if (halted()) return interrupted();
        throw error;
      }
    }

    const item = frontier.next()!;
    try {
      const outcome = await visit(item, followLinks && item.depth < crawl.maxDepth);
      const links = record(item, outcome);
      const foundOn = outcome.finalUrl ?? item.url;
      for (const link of links) consider(link, item.depth + 1, 'link', foundOn);
    } catch (error) {
      if (halted()) return interrupted();
      fail(item, toOperationError(error, 'NAVIGATION_FAILED'));
    }
  }

  return finish();
}

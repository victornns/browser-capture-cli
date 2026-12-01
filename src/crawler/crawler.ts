import { setTimeout as sleep } from 'node:timers/promises';
import type { BrowserContext, Page } from 'puppeteer';
import { navigate, preparePage } from '../browser/page.js';
import { withPage } from '../browser/session.js';
import { CRAWLER_BLOCKED_RESOURCE_TYPES } from '../config/defaults.js';
import type { ResolvedTargetSettings } from '../config/types.js';
import { type OperationError, toOperationError } from '../errors.js';
import type { NetworkGuard } from '../security/network.js';
import { validateTargetUrl } from '../security/url.js';
import { isAllowedPath, isExcludedPath, isSameDomain, normalizeUrl } from './url.js';

/**
 * Breadth-first crawler: follows same-host links up to `maxDepth`,
 * honouring allowed/excluded path prefixes and the delay between pages.
 */

export interface CrawledPage {
  url: string;
  depth: number;
  /** Normalized target URL the crawl started from. */
  seed: string;
  timestamp: number;
}

export interface CrawlFailure {
  url: string;
  depth: number;
  seed: string;
  error: OperationError;
}

export interface CrawlFromOptions {
  context: BrowserContext;
  guard: NetworkGuard;
  signal?: AbortSignal;
  onPage?: (page: CrawledPage) => void;
  onError?: (failure: CrawlFailure) => void;
}

export async function crawlFrom(
  seed: URL,
  settings: ResolvedTargetSettings,
  options: CrawlFromOptions
): Promise<{ pages: CrawledPage[]; errors: CrawlFailure[] }> {
  const { maxDepth, allowedPaths, excludedPaths, delay } = settings.crawl;
  const seedUrl = normalizeUrl(seed.href);
  const visited = new Set<string>();
  const queue: Array<{ url: string; depth: number }> = [{ url: seedUrl, depth: 0 }];
  const pages: CrawledPage[] = [];
  const errors: CrawlFailure[] = [];

  const shouldCrawl = (link: string): boolean =>
    validateTargetUrl(link).ok &&
    isSameDomain(link, seedUrl) &&
    !visited.has(link) &&
    isAllowedPath(link, allowedPaths) &&
    !isExcludedPath(link, excludedPaths);

  while (queue.length > 0) {
    options.signal?.throwIfAborted();
    const { url, depth } = queue.shift()!;
    const normalized = normalizeUrl(url);

    if (visited.has(normalized) || depth > maxDepth) continue;
    visited.add(normalized);

    try {
      const links = await withPage(options.context, async (page) => {
        const diagnostics = await preparePage(page, settings, options.guard, {
          blockedResourceTypes: CRAWLER_BLOCKED_RESOURCE_TYPES,
        });
        await navigate(page, normalized, diagnostics);

        const crawled: CrawledPage = {
          url: normalized,
          depth,
          seed: seedUrl,
          timestamp: Date.now(),
        };
        pages.push(crawled);
        options.onPage?.(crawled);

        return depth < maxDepth ? extractLinks(page) : [];
      });

      for (const link of links) {
        if (shouldCrawl(link)) queue.push({ url: link, depth: depth + 1 });
      }

      if (delay > 0 && queue.length > 0) {
        await sleep(delay, undefined, { signal: options.signal });
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      const failure: CrawlFailure = {
        url: normalized,
        depth,
        seed: seedUrl,
        error: toOperationError(error, 'NAVIGATION_FAILED'),
      };
      errors.push(failure);
      options.onError?.(failure);
    }
  }

  return { pages, errors };
}

async function extractLinks(page: Page): Promise<string[]> {
  const hrefs = await page.$$eval('a[href]', (anchors) =>
    anchors.map((a) => (a as HTMLAnchorElement).href)
  );
  return hrefs.map(normalizeUrl);
}

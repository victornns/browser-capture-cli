import { withSession } from '../browser/session.js';
import { type CrawledPage, type CrawlFailure, crawlFrom } from '../crawler/crawler.js';
import { prepareRun } from './run.js';
import type { CrawlOptions, CrawlResult, Target } from './types.js';

/**
 * Discovers pages by crawling from each target URL. No files are written.
 * Crawling is always performed here, regardless of `crawl.enabled`;
 * the other crawl settings (depth, paths, delay) apply.
 */
export async function crawl(
  targets?: Target | Target[],
  options: CrawlOptions = {}
): Promise<CrawlResult> {
  const startedAt = new Date();
  const run = await prepareRun(targets, options);

  const pages: CrawledPage[] = [];
  const errors: CrawlFailure[] = [];

  if (run.targets.length > 0) {
    await withSession(
      { browser: options.browser, settings: run.runSettings.browser, signal: options.signal },
      async (context) => {
        const seen = new Set<string>();
        for (const target of run.targets) {
          const result = await crawlFrom(target.url, target.settings, {
            context,
            guard: run.guard,
            signal: options.signal,
            onPage: (page) => run.emit({ type: 'crawl:page', page }),
            onError: (failure) => run.emit({ type: 'crawl:error', failure }),
          });
          for (const page of result.pages) {
            if (seen.has(page.url)) continue;
            seen.add(page.url);
            pages.push(page);
          }
          errors.push(...result.errors);
        }
      }
    );
  }

  return {
    ok: run.rejected.length === 0 && errors.length === 0,
    pages,
    errors,
    rejected: run.rejected,
    startedAt: startedAt.toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
  };
}

import type { BrowserContext } from 'puppeteer';
import { crawlFrom } from '../crawler/crawler.js';
import type { PreparedRun, PreparedTarget } from './run.js';
import type { CrawlReport } from './types.js';

export function emptyCrawlReport(): CrawlReport {
  return {
    pages: [],
    errors: [],
    skipped: [],
    warnings: [],
    seeds: [],
    stats: {
      seeds: 0,
      pages: 0,
      errors: 0,
      navigations: 0,
      discovered: 0,
      queued: 0,
      sitemapUrls: 0,
      skipped: {},
      duplicatesAcrossSeeds: 0,
    },
  };
}

/**
 * Crawls the given targets sequentially and merges their results.
 * Pages are deduplicated across targets by final URL (first occurrence wins).
 * @param report filled progressively, so completed targets survive an abort.
 */
export async function crawlTargets(
  targets: PreparedTarget[],
  run: PreparedRun,
  context: BrowserContext,
  signal?: AbortSignal,
  report: CrawlReport = emptyCrawlReport()
): Promise<CrawlReport> {
  const seen = new Set(report.pages.map((page) => page.url));

  for (const target of targets) {
    signal?.throwIfAborted();
    const result = await crawlFrom(target.url, target.settings, {
      context,
      guard: run.guard,
      signal,
      onPage: (page) => run.emit({ type: 'crawl:page', page }),
      onError: (failure) => run.emit({ type: 'crawl:error', failure }),
      onWarning: (warning) => run.emit({ type: 'crawl:warning', warning }),
    });
    const { pages, errors, skipped, warnings, ...summary } = result;
    run.emit({ type: 'crawl:done', summary });

    for (const page of pages) {
      if (seen.has(page.url)) {
        report.stats.duplicatesAcrossSeeds++;
        continue;
      }
      seen.add(page.url);
      report.pages.push(page);
    }
    report.errors.push(...errors);
    report.skipped.push(...skipped);
    report.warnings.push(...warnings);
    report.seeds.push(summary);
    report.stats.pages = report.pages.length;

    const totals = report.stats;
    totals.seeds++;
    totals.errors += summary.stats.errors;
    totals.navigations += summary.stats.navigations;
    totals.discovered += summary.stats.discovered;
    totals.queued += summary.stats.queued;
    totals.sitemapUrls += summary.stats.sitemapUrls;
    for (const [reason, count] of Object.entries(summary.stats.skipped)) {
      const key = reason as keyof typeof totals.skipped;
      totals.skipped[key] = (totals.skipped[key] ?? 0) + (count ?? 0);
    }
  }

  report.stats.pages = report.pages.length;
  return report;
}

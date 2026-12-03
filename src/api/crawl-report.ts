import type { Session } from '../browser/session.js';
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

export interface CrawlTargetsOptions {
  /** Aborts: rejects with the abort reason (the report keeps the targets crawled so far). */
  signal?: AbortSignal;
  /** Stops early: the target in progress returns its partial result and no other is crawled. */
  stopSignal?: AbortSignal;
  /** Filled progressively. */
  report?: CrawlReport;
}

/**
 * Crawls the given targets sequentially, each in its own browser context, and merges their
 * results. Pages are deduplicated across targets by final URL (first occurrence wins).
 */
export async function crawlTargets(
  targets: PreparedTarget[],
  run: PreparedRun,
  session: Session,
  options: CrawlTargetsOptions = {}
): Promise<CrawlReport> {
  const { signal, stopSignal } = options;
  const report = options.report ?? emptyCrawlReport();
  const seen = new Set(report.pages.map((page) => page.url));

  for (const target of targets) {
    signal?.throwIfAborted();
    if (stopSignal?.aborted) break;
    const result = await session.withContext(target.settings.network, (context) =>
      crawlFrom(target.url, target.settings, {
        context,
        guard: run.guard,
        signal,
        stopSignal,
        onPage: (page) => run.emit({ type: 'crawl:page', page }),
        onError: (failure) => run.emit({ type: 'crawl:error', failure }),
        onWarning: (warning) => run.emit({ type: 'crawl:warning', warning }),
      })
    );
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

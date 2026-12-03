import { withSession } from '../browser/session.js';
import { crawlTargets, emptyCrawlReport } from './crawl-report.js';
import { prepareRun } from './run.js';
import type { CrawlOptions, CrawlReport, CrawlResult, Target } from './types.js';

/**
 * Discovers pages by crawling from each target URL. No files are written.
 * Crawling is always performed here, regardless of `crawl.enabled`;
 * the other crawl settings (strategy, limits, scope, filters, robots.txt) apply.
 */
export async function crawl(
  targets?: Target | Target[],
  options: CrawlOptions = {}
): Promise<CrawlResult> {
  const startedAt = new Date();
  const run = await prepareRun(targets, options);

  let report: CrawlReport | undefined;
  if (run.targets.length > 0) {
    report = await withSession(
      { browser: options.browser, settings: run.runSettings.browser, signal: options.signal },
      (session) => crawlTargets(run.targets, run, session, { signal: options.signal })
    );
  }

  report ??= emptyCrawlReport();

  return {
    ok: run.rejected.length === 0 && report.errors.length === 0,
    ...report,
    rejected: run.rejected,
    startedAt: startedAt.toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
  };
}

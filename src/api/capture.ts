import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import { withSession } from '../browser/session.js';
import type { ResolvedTargetSettings } from '../config/types.js';
import { FilenameRegistry } from '../screenshot/filename.js';
import { type ScreenshotOutcome, takeScreenshot } from '../screenshot/screenshot.js';
import { crawlTargets } from './crawl-report.js';
import { prepareRun } from './run.js';
import type { CaptureOptions, CaptureResult, CrawlReport, Target } from './types.js';

interface PageJob {
  url: string;
  settings: ResolvedTargetSettings;
}

/**
 * Captures full-page screenshots of one or more URLs.
 *
 * Without targets, `config.urls` is used. When crawling is enabled for a target
 * (`crawl: true`), the pages discovered from it are captured with its settings.
 *
 * Per-URL problems are reported in the result; only invalid options/config,
 * missing input and browser launch failures throw.
 */
export async function capture(
  targets?: Target | Target[],
  options: CaptureOptions = {}
): Promise<CaptureResult> {
  const startedAt = new Date();
  const run = await prepareRun(targets, options);
  const outputDir = path.resolve(run.runSettings.output);

  const screenshots: ScreenshotOutcome[] = [];
  const crawlEnabled = run.targets.filter((t) => t.settings.crawl.enabled);
  let crawlReport: CrawlReport | undefined;
  let pageCount = 0;

  if (run.targets.length > 0) {
    await mkdir(outputDir, { recursive: true });

    await withSession(
      { browser: options.browser, settings: run.runSettings.browser, signal: options.signal },
      async (context) => {
        if (crawlEnabled.length > 0) {
          crawlReport = await crawlTargets(crawlEnabled, run, context, options.signal);
        }

        // Jobs keep the input order; crawled pages are valid (2xx HTML) and unique by final URL.
        const jobs: PageJob[] = [];
        const queued = new Set<string>();
        const enqueue = (url: string, settings: ResolvedTargetSettings) => {
          if (queued.has(url)) return;
          queued.add(url);
          jobs.push({ url, settings });
        };
        for (const target of run.targets) {
          if (!target.settings.crawl.enabled) {
            enqueue(target.href, target.settings);
            continue;
          }
          for (const page of crawlReport?.pages ?? []) {
            if (page.seed === target.href) enqueue(page.url, target.settings);
          }
        }

        pageCount = jobs.length;
        const total = jobs.reduce((sum, job) => sum + job.settings.viewports.length, 0);
        const registry = new FilenameRegistry();

        for (const job of jobs) {
          for (const viewport of job.settings.viewports) {
            options.signal?.throwIfAborted();
            const result = await takeScreenshot(context, {
              url: job.url,
              viewport,
              settings: job.settings,
              guard: run.guard,
              outputDir,
              registry,
              signal: options.signal,
            });
            screenshots.push(result);
            run.emit({ type: 'screenshot', result, index: screenshots.length, total });
          }
        }
      }
    );
  }

  const succeeded = screenshots.filter((s) => s.ok).length;
  const files = screenshots.flatMap((s) => s.files);
  const filesWritten = files.filter((f) => f.status === 'success').length;

  return {
    ok:
      run.rejected.length === 0 &&
      (crawlReport?.errors.length ?? 0) === 0 &&
      succeeded === screenshots.length,
    outputDir,
    screenshots,
    files,
    rejected: run.rejected,
    ...(crawlReport ? { crawl: crawlReport } : {}),
    stats: {
      targets: run.targets.length,
      pages: pageCount,
      screenshots: screenshots.length,
      succeeded,
      failed: screenshots.length - succeeded,
      partial: screenshots.filter((s) => s.status === 'partial').length,
      rejected: run.rejected.length,
      files: files.length,
      filesWritten,
      filesFailed: files.length - filesWritten,
      warnings: screenshots.filter((s) => s.warnings.length > 0).length,
    },
    startedAt: startedAt.toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
  };
}

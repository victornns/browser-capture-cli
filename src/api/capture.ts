import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import { withSession } from '../browser/session.js';
import type { ResolvedTargetSettings } from '../config/types.js';
import { type CrawledPage, type CrawlFailure, crawlFrom } from '../crawler/crawler.js';
import { FilenameRegistry } from '../screenshot/filename.js';
import { type ScreenshotOutcome, takeScreenshot } from '../screenshot/screenshot.js';
import { prepareRun } from './run.js';
import type { CaptureOptions, CaptureResult, Target } from './types.js';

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
  const crawledPages: CrawledPage[] = [];
  const crawlErrors: CrawlFailure[] = [];
  const crawlUsed = run.targets.some((t) => t.settings.crawl.enabled);
  let pageCount = 0;

  if (run.targets.length > 0) {
    await mkdir(outputDir, { recursive: true });

    await withSession(
      { browser: options.browser, settings: run.runSettings.browser, signal: options.signal },
      async (context) => {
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
          const result = await crawlFrom(target.url, target.settings, {
            context,
            guard: run.guard,
            signal: options.signal,
            onPage: (page) => run.emit({ type: 'crawl:page', page }),
            onError: (failure) => run.emit({ type: 'crawl:error', failure }),
          });
          crawledPages.push(...result.pages);
          crawlErrors.push(...result.errors);
          for (const page of result.pages) enqueue(page.url, target.settings);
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
    ok: run.rejected.length === 0 && crawlErrors.length === 0 && succeeded === screenshots.length,
    outputDir,
    screenshots,
    files,
    rejected: run.rejected,
    ...(crawlUsed ? { crawl: { pages: crawledPages, errors: crawlErrors } } : {}),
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

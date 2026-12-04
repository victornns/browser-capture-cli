import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { BrowserContext } from 'puppeteer';
import { type Session, withSession } from '../browser/session.js';
import type { NetworkSettings, ResolvedTargetSettings, Viewport } from '../config/types.js';
import { outputScale } from '../config/viewports.js';
import { errorMessage, type OperationError } from '../errors.js';
import type { FileResult } from '../screenshot/export.js';
import { OutputRegistry, type OutputPlan } from '../screenshot/naming.js';
import {
  CaptureInterruptedError,
  type ScreenshotOutcome,
  takeScreenshot,
} from '../screenshot/screenshot.js';
import { crawlTargets, emptyCrawlReport } from './crawl-report.js';
import { buildManifest, createRunId, type ManifestStatus, writeManifest } from './manifest.js';
import { runQueue } from './queue.js';
import { isTransientError, retryBackoff } from './retry.js';
import { prepareRun } from './run.js';
import type { CaptureOptions, CaptureResult, RunStopReason, RunWarning, Target } from './types.js';

interface ScreenshotJob {
  url: string;
  viewport: Viewport;
  settings: ResolvedTargetSettings;
  plan: OutputPlan;
}

class RunStoppedError extends Error {
  constructor(readonly reason: Exclude<RunStopReason, 'completed'>) {
    super(`Run stopped: ${reason}`);
    this.name = 'RunStoppedError';
  }
}

/**
 * Captures screenshots of one or more URLs.
 *
 * - Without targets, `config.urls` is used. With crawling enabled for a target, the valid
 *   pages discovered from it are captured with its settings (crawling is sequential).
 * - Each URL × viewport is a job; jobs run in an in-memory queue (`concurrency`) on one
 *   browser, each in its own browser context (or one shared context with `shareSession`),
 *   with retries for transient failures.
 * - Results are in job order. A manifest is written to `<output>/_manifests/<runId>.json`.
 *
 * Per-URL problems are reported in the result; only invalid options/config, missing input
 * and browser launch failures throw. A user abort rejects with an AbortError after the
 * manifest of the partial run has been written.
 */
export async function capture(
  targets?: Target | Target[],
  options: CaptureOptions = {}
): Promise<CaptureResult> {
  const startedAt = new Date();
  const run = await prepareRun(targets, options);
  const settings = run.runSettings;
  const outputDir = path.resolve(settings.output);
  const runId = createRunId(startedAt);
  const userSignal = options.signal;

  // Internal stop (fail-fast, run time limit): cancels jobs without closing the browser.
  const stop = new AbortController();
  let stopReason: RunStopReason = 'completed';
  const stopRun = (reason: Exclude<RunStopReason, 'completed'>) => {
    if (stop.signal.aborted) return;
    stopReason = reason;
    stop.abort(new RunStoppedError(reason));
  };
  const runSignal = userSignal ? AbortSignal.any([userSignal, stop.signal]) : stop.signal;
  const deadline = setTimeout(() => stopRun('max-run-duration'), settings.maxRunDuration);
  deadline.unref();

  const crawlEnabled = run.targets.filter((t) => t.settings.crawl.enabled);
  const crawlReport = crawlEnabled.length > 0 ? emptyCrawlReport() : undefined;
  const runWarnings: RunWarning[] = [];
  let jobs: ScreenshotJob[] = [];
  let outcomes: Array<ScreenshotOutcome | undefined> = [];
  let pageCount = 0;
  let jobsDropped = 0;
  let retries = 0;

  /** A cancelled outcome; `settled` files (kept or written before the interruption) are kept. */
  const cancelled = (
    job: ScreenshotJob,
    attempts: number,
    message: string,
    settled: FileResult[] = []
  ): ScreenshotOutcome => {
    const error: OperationError = { code: 'CANCELLED', message };
    return {
      url: job.url,
      viewport: job.viewport.name,
      durationMs: 0,
      attempts,
      files: job.settings.formats.map((format): FileResult => {
        const known = settled.find((file) => file.format === format);
        if (known) return known;
        const relativePath = job.plan.files[format]!;
        return {
          url: job.url,
          viewport: job.viewport.name,
          format,
          relativePath,
          path: path.join(outputDir, ...relativePath.split('/')),
          status: 'failed',
          error,
        };
      }),
      warnings: [],
      blockedRequests: [],
      ok: false,
      status: 'cancelled',
      error,
    };
  };

  const assemble = (cancelMessage: string): CaptureResult => {
    const screenshots = jobs.map((job, i) => outcomes[i] ?? cancelled(job, 0, cancelMessage));
    const files = screenshots.flatMap((s) => s.files);
    const count = (status: ScreenshotOutcome['status']) =>
      screenshots.filter((s) => s.status === status).length;
    const filesWritten = files.filter((f) => f.status === 'success').length;
    const filesSkipped = files.filter((f) => f.status === 'skipped').length;

    return {
      ok:
        run.rejected.length === 0 &&
        (crawlReport?.errors.length ?? 0) === 0 &&
        stopReason === 'completed' &&
        screenshots.every((s) => s.ok),
      outputDir,
      screenshots,
      files,
      rejected: run.rejected,
      ...(crawlReport ? { crawl: crawlReport } : {}),
      run: { id: runId, stopReason, warnings: runWarnings },
      stats: {
        targets: run.targets.length,
        pages: pageCount,
        jobs: jobs.length,
        jobsDropped,
        screenshots: screenshots.length,
        succeeded: count('success'),
        skipped: count('skipped'),
        failed: screenshots.filter((s) => !s.ok).length,
        partial: count('partial'),
        cancelled: count('cancelled'),
        rejected: run.rejected.length,
        files: files.length,
        filesWritten,
        filesSkipped,
        filesFailed: files.length - filesWritten - filesSkipped,
        retries,
        warnings: screenshots.filter((s) => s.warnings.length > 0).length,
      },
      startedAt: startedAt.toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
    };
  };

  const finalize = async (status: ManifestStatus, error?: unknown): Promise<CaptureResult> => {
    const message =
      status === 'aborted'
        ? 'Not run: the run was aborted'
        : status === 'failed'
          ? `Not run: ${errorMessage(error)}`
          : `Not run: ${stopReason}`;
    const result = assemble(message);
    if (settings.manifest && run.targets.length > 0) {
      try {
        const manifest = buildManifest({
          status,
          result,
          runSettings: settings,
          targets: run.targets,
          jobs,
          finishedAt: new Date(),
          error,
        });
        result.manifestPath = await writeManifest(outputDir, manifest);
        run.emit({ type: 'manifest', path: result.manifestPath });
      } catch (manifestError) {
        runWarnings.push({
          code: 'MANIFEST_FAILED',
          message: `Could not write the manifest: ${errorMessage(manifestError)}`,
        });
      }
    }
    return result;
  };

  /** Contexts shared by all jobs (`shareSession`), one per network policy. */
  const sharedContexts = new Map<boolean, Promise<BrowserContext>>();
  const inContext = <T>(
    session: Session,
    network: Required<NetworkSettings>,
    fn: (context: BrowserContext) => Promise<T>
  ): Promise<T> => {
    if (!settings.shareSession) return session.withContext(network, fn);
    let context = sharedContexts.get(network.allowPrivateNetwork);
    if (!context) {
      context = session.openContext(network);
      sharedContexts.set(network.allowPrivateNetwork, context);
    }
    return context.then(fn);
  };

  const runJob = async (
    session: Session,
    job: ScreenshotJob,
    index: number
  ): Promise<ScreenshotOutcome> => {
    let attempts = 0;
    const interrupted = (error: unknown, attemptsSoFar: number): ScreenshotOutcome => {
      const settled = error instanceof CaptureInterruptedError ? error.files : [];
      const reason = error instanceof CaptureInterruptedError ? error.reason : error;
      if (userSignal?.aborted) {
        // Recorded for the manifest of the aborted run; the abort itself propagates.
        outcomes[index] = cancelled(job, attemptsSoFar, 'Interrupted: aborted', settled);
        throw reason;
      }
      if (!stop.signal.aborted) throw reason;
      return cancelled(job, attemptsSoFar, `Interrupted: ${stopReason}`, settled);
    };

    for (let attempt = 1; ; attempt++) {
      let outcome: ScreenshotOutcome;
      try {
        outcome = await inContext(session, job.settings.network, (context) =>
          takeScreenshot(context, {
            url: job.url,
            viewport: job.viewport,
            settings: job.settings,
            guard: run.guard,
            outputDir,
            plan: job.plan,
            existingFiles: settings.existingFiles,
            signal: runSignal,
          })
        );
      } catch (error) {
        const made = error instanceof CaptureInterruptedError ? error.attempts : 1;
        return interrupted(error, attempts + made);
      }
      attempts += outcome.attempts;

      // Only captures that failed with a transient error are retried (never skips, partial
      // exports, blocked URLs, invalid pages, file conflicts or cancellations).
      if (
        outcome.status !== 'failed' ||
        outcome.attempts === 0 ||
        attempt > settings.retries ||
        !isTransientError(outcome.error)
      ) {
        return { ...outcome, attempts };
      }

      const delayMs = retryBackoff(attempt, settings.retryDelay);
      retries++;
      run.emit({
        type: 'retry',
        url: job.url,
        viewport: job.viewport.name,
        attempt,
        delayMs,
        error: outcome.error,
      });
      try {
        await sleep(delayMs, undefined, { signal: runSignal });
      } catch (error) {
        return interrupted(error, attempts);
      }
    }
  };

  try {
    if (run.targets.length > 0) {
      await mkdir(outputDir, { recursive: true });
      await withSession(
        { browser: options.browser, settings: settings.browser, signal: userSignal },
        async (session) => {
          if (crawlReport) {
            // A stop (time limit) keeps what was crawled so far, including the target in progress.
            await crawlTargets(crawlEnabled, run, session, {
              signal: userSignal,
              stopSignal: stop.signal,
              report: crawlReport,
            });
          }

          // Pages keep the input order; crawled pages are valid (2xx HTML) and unique.
          const pages: Array<{ url: string; settings: ResolvedTargetSettings }> = [];
          const queued = new Set<string>();
          const enqueue = (url: string, pageSettings: ResolvedTargetSettings) => {
            if (queued.has(url)) return;
            queued.add(url);
            pages.push({ url, settings: pageSettings });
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
          pageCount = pages.length;

          const all = pages.flatMap((page) =>
            page.settings.viewports.map((viewport) => ({ ...page, viewport }))
          );
          if (all.length > settings.maxJobs) {
            jobsDropped = all.length - settings.maxJobs;
            runWarnings.push({
              code: 'JOB_LIMIT',
              message: `${jobsDropped} screenshot job(s) not run: maxJobs is ${settings.maxJobs}`,
            });
          }
          const registry = new OutputRegistry();
          jobs = all.slice(0, settings.maxJobs).map((job) => ({
            ...job,
            plan: registry.plan(
              job.url,
              {
                viewport: job.viewport,
                fullPage: job.settings.fullPage,
                colorScheme: job.settings.colorScheme,
              },
              job.settings.formats
            ),
          }));
          outcomes = new Array<ScreenshotOutcome | undefined>(jobs.length).fill(undefined);

          let completed = 0;
          await runQueue(
            jobs,
            {
              concurrency: settings.concurrency,
              signal: userSignal,
              canStart: () => !stop.signal.aborted,
            },
            async (job, index) => {
              const outcome = await runJob(session, job, index);
              outcomes[index] = outcome;
              completed++;
              run.emit({
                type: 'screenshot',
                result: outcome,
                index: completed,
                total: jobs.length,
                jobIndex: index,
                viewportSize: {
                  width: job.viewport.width,
                  height: job.viewport.height,
                  deviceScaleFactor: job.viewport.deviceScaleFactor,
                  outputScaleFactor: outputScale(job.viewport),
                },
              });
              if (settings.failFast && !outcome.ok && outcome.status !== 'cancelled') {
                stopRun('fail-fast');
              }
              return outcome;
            }
          );
        }
      );
    }
  } catch (error) {
    clearTimeout(deadline);
    await finalize(userSignal?.aborted ? 'aborted' : 'failed', error);
    throw error;
  }

  clearTimeout(deadline);
  return finalize(stopReason);
}

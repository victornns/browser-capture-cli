import type { BrowserContext } from 'puppeteer';
import {
  assertHtmlDocument,
  isDownloadAbort,
  navigate,
  type PageDiagnostics,
  preparePage,
} from '../browser/page.js';
import { withPage } from '../browser/session.js';
import type { ExistingFilesPolicy, ResolvedTargetSettings, Viewport } from '../config/types.js';
import {
  BrowserCaptureError,
  type CaptureWarning,
  type OperationError,
  toOperationError,
} from '../errors.js';
import type { NetworkGuard } from '../security/network.js';
import { ensureOutputDirectory, existingFileSize, resolveOutputPath } from '../security/output.js';
import { exportImage, type FileResult, fileExistsError, type PlannedFile } from './export.js';
import { captureFingerprint, readFingerprint } from './fingerprint.js';
import { type CapturedImage, captureImage } from './image.js';
import type { OutputPlan } from './naming.js';
import { waitUntilReady } from './readiness.js';

interface ScreenshotBase {
  /** Requested URL. */
  url: string;
  /** URL after redirects (absent when the page was not loaded). */
  finalUrl?: string;
  viewport: string;
  durationMs: number;
  /** Capture attempts made (0 when every file already existed). */
  attempts: number;
  /** One entry per requested format, in `formats` order. */
  files: FileResult[];
  /** Recoverable conditions encountered while preparing or capturing the page. */
  warnings: CaptureWarning[];
  /** Requests aborted by the network policy while loading the page. */
  blockedRequests: string[];
}

export interface ScreenshotSuccess extends ScreenshotBase {
  ok: true;
  /** Captured; every requested file was written (or already up to date with `skip`). */
  status: 'success';
  /** Path of the first file (in `formats` order). */
  path: string;
  /** Physical pixel dimensions of the capture. */
  width: number;
  height: number;
}

/**
 * Every requested file already existed with the same capture settings
 * (`existingFiles: 'skip'`): nothing was captured.
 */
export interface ScreenshotSkipped extends ScreenshotBase {
  ok: true;
  status: 'skipped';
  path: string;
  width?: undefined;
  height?: undefined;
}

export interface ScreenshotFailure extends ScreenshotBase {
  ok: false;
  /**
   * `partial`: some files written, others failed. `failed`: nothing written.
   * `cancelled`: not run or interrupted (abort, fail-fast or run time limit); files written
   * before the interruption are reported as `success`, the others as failed (`CANCELLED`).
   */
  status: 'partial' | 'failed' | 'cancelled';
  error: OperationError;
  width?: number;
  height?: number;
}

export type ScreenshotOutcome = ScreenshotSuccess | ScreenshotSkipped | ScreenshotFailure;

export interface TakeScreenshotOptions {
  url: string;
  viewport: Viewport;
  settings: ResolvedTargetSettings;
  guard: NetworkGuard;
  /** Absolute output root. */
  outputDir: string;
  plan: OutputPlan;
  existingFiles: ExistingFilesPolicy;
  signal?: AbortSignal;
}

/**
 * Thrown by {@link takeScreenshot} when its signal aborts. Carries the files that were
 * settled before the interruption (kept, written or failed) so they are not misreported.
 */
export class CaptureInterruptedError extends Error {
  constructor(
    readonly files: FileResult[],
    readonly attempts: number,
    readonly reason: unknown
  ) {
    super('Capture interrupted');
    this.name = 'CaptureInterruptedError';
  }
}

function combinedError(failures: FileResult[]): OperationError {
  const errors = failures.flatMap((f) => (f.status === 'failed' ? [f.error] : []));
  const code = errors.every((e) => e.code === errors[0]?.code) ? errors[0]!.code : 'EXPORT_FAILED';
  return { code, message: errors.map((e, i) => `${failures[i]!.format}: ${e.message}`).join('; ') };
}

/**
 * One capture attempt for a URL × viewport: checks existing files, captures once (PNG in
 * memory) and exports the formats that still need writing. Never throws for page, file or
 * export problems (they are returned); throws {@link CaptureInterruptedError} when `signal`
 * aborts.
 */
export async function takeScreenshot(
  context: BrowserContext,
  options: TakeScreenshotOptions
): Promise<ScreenshotOutcome> {
  const { url, viewport, settings, signal, plan } = options;
  const startedAt = performance.now();
  const warnings: CaptureWarning[] = [];
  const warn = (warning: CaptureWarning) => warnings.push(warning);
  let diagnostics: PageDiagnostics | undefined;
  let finalUrl: string | undefined;
  let attempts = 0;

  if (plan.collided) {
    warn({
      code: 'FILENAME_COLLISION',
      message: `Output name already used in this run; saved as "${plan.baseName}"`,
    });
  }

  const base = (files: FileResult[]): ScreenshotBase => ({
    url,
    ...(finalUrl ? { finalUrl } : {}),
    viewport: viewport.name,
    durationMs: Math.round(performance.now() - startedAt),
    attempts,
    files,
    warnings,
    blockedRequests: diagnostics?.blockedRequests ?? [],
  });

  const planned: PlannedFile[] = [];
  const settled: FileResult[] = []; // skipped or failed before capturing
  const failAll = (error: OperationError): ScreenshotOutcome => {
    const files = settings.formats.map((format): FileResult => ({
      url,
      viewport: viewport.name,
      format,
      relativePath: plan.files[format] ?? '',
      path: planned.find((p) => p.format === format)?.path ?? '',
      status: 'failed',
      error,
    }));
    return { ...base(files), ok: false, status: 'failed', error };
  };

  // 1. Resolve paths, create directories and apply the existing-files policy.
  try {
    for (const format of settings.formats) {
      const relativePath = plan.files[format]!;
      planned.push({
        format,
        relativePath,
        path: resolveOutputPath(options.outputDir, relativePath),
        fingerprint: captureFingerprint(url, viewport, settings, format),
      });
    }
    await ensureOutputDirectory(options.outputDir, plan.directory);
  } catch (error) {
    return failAll(toOperationError(error, 'OUTPUT_PATH_REJECTED'));
  }

  const toWrite: PlannedFile[] = [];
  const stale = new Set<PlannedFile>(); // existing files produced with other settings
  for (const file of planned) {
    const { fingerprint: _fingerprint, ...fields } = file;
    const common = { url, viewport: viewport.name, ...fields };
    try {
      const size = await existingFileSize(file.path);
      if (size === undefined || options.existingFiles === 'overwrite') {
        toWrite.push(file);
      } else if (options.existingFiles === 'skip') {
        if ((await readFingerprint(file.path, file.format)) === file.fingerprint) {
          settled.push({ ...common, status: 'skipped', reason: 'exists', bytes: size });
        } else {
          stale.add(file);
          toWrite.push(file);
        }
      } else {
        settled.push({ ...common, status: 'failed', error: fileExistsError(file.relativePath) });
      }
    } catch (error) {
      settled.push({
        ...common,
        status: 'failed',
        error: toOperationError(error, 'OUTPUT_PATH_REJECTED'),
      });
    }
  }

  const ordered = (results: FileResult[]) =>
    settings.formats.map((format) => results.find((r) => r.format === format)!);

  // 2. Nothing to write: no navigation at all.
  if (toWrite.length === 0) {
    const files = ordered(settled);
    const failures = files.filter((f) => f.status === 'failed');
    if (failures.length > 0) {
      return { ...base(files), ok: false, status: 'failed', error: combinedError(failures) };
    }
    return { ...base(files), ok: true, status: 'skipped', path: files[0]!.path };
  }

  // 3. Capture once.
  let image: CapturedImage;
  try {
    signal?.throwIfAborted();
    attempts = 1;
    image = await withPage(
      context,
      async (page) => {
        diagnostics = await preparePage(page, settings, options.guard, {
          viewport,
          colorScheme: settings.colorScheme,
        });
        let response;
        try {
          response = await navigate(page, url, diagnostics, 'load');
        } catch (error) {
          if (!isDownloadAbort(error)) throw error;
          throw new BrowserCaptureError(
            'The URL starts a download instead of rendering an HTML page',
            'UNSUPPORTED_CONTENT_TYPE',
            { cause: error }
          );
        }
        finalUrl = page.url();
        await assertHtmlDocument(page, response);
        await waitUntilReady(page, settings, viewport, { signal, warn });
        return captureImage(page, viewport, settings, warn);
      },
      signal
    );
  } catch (error) {
    if (signal?.aborted) throw new CaptureInterruptedError(settled, attempts, signal.reason);
    const failure = toOperationError(error, 'CAPTURE_FAILED');
    const files = ordered([
      ...settled,
      ...toWrite.map(({ fingerprint: _fingerprint, ...file }): FileResult => ({
        url,
        viewport: viewport.name,
        ...file,
        status: 'failed',
        error: failure,
      })),
    ]);
    return { ...base(files), ok: false, status: 'failed', error: failure };
  }

  // 4. Export the missing formats.
  const exported = await exportImage(image, {
    url,
    viewport: viewport.name,
    files: toWrite,
    quality: settings.quality,
    maxPixels: settings.limits.maxPixels,
    policy: (file) => (stale.has(file) ? 'overwrite' : options.existingFiles),
    signal,
  });
  if (exported.aborted) {
    throw new CaptureInterruptedError([...settled, ...exported.files], attempts, signal?.reason);
  }

  const files = ordered([...settled, ...exported.files]);
  const dimensions = { width: image.width, height: image.height };
  const failures = files.filter((f) => f.status === 'failed');
  const firstKept = files.find((f) => f.status !== 'failed');

  if (failures.length === 0) {
    return { ...base(files), ...dimensions, ok: true, status: 'success', path: firstKept!.path };
  }
  return {
    ...base(files),
    ...dimensions,
    ok: false,
    status: firstKept ? 'partial' : 'failed',
    error: combinedError(failures),
  };
}

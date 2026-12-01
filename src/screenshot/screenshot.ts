import type { BrowserContext } from 'puppeteer';
import { navigate, type PageDiagnostics, preparePage } from '../browser/page.js';
import { withPage } from '../browser/session.js';
import type { ResolvedTargetSettings, Viewport } from '../config/types.js';
import { type CaptureWarning, type OperationError, toOperationError } from '../errors.js';
import type { NetworkGuard } from '../security/network.js';
import { exportImage, type FileResult } from './export.js';
import { FilenameRegistry, screenshotStem } from './filename.js';
import { type CapturedImage, captureImage } from './image.js';
import { waitUntilReady } from './readiness.js';

interface ScreenshotBase {
  url: string;
  viewport: string;
  durationMs: number;
  /** One entry per requested format. */
  files: FileResult[];
  /** Recoverable conditions encountered while preparing or capturing the page. */
  warnings: CaptureWarning[];
  /** Requests aborted by the network policy while loading the page. */
  blockedRequests: string[];
}

export interface ScreenshotSuccess extends ScreenshotBase {
  ok: true;
  status: 'success';
  /** Path of the first exported file (in `formats` order). */
  path: string;
  /** Physical pixel dimensions of the capture. */
  width: number;
  height: number;
}

export interface ScreenshotFailure extends ScreenshotBase {
  ok: false;
  /** `partial`: captured, but some formats failed to export. `failed`: nothing was written. */
  status: 'partial' | 'failed';
  error: OperationError;
  width?: number;
  height?: number;
}

export type ScreenshotOutcome = ScreenshotSuccess | ScreenshotFailure;

export interface TakeScreenshotOptions {
  url: string;
  viewport: Viewport;
  settings: ResolvedTargetSettings;
  guard: NetworkGuard;
  outputDir: string;
  registry: FilenameRegistry;
  signal?: AbortSignal;
}

/**
 * Captures one URL × viewport once (PNG in memory) and exports every requested format.
 * Never throws for page or export problems (they are returned); rethrows when aborted.
 */
export async function takeScreenshot(
  context: BrowserContext,
  options: TakeScreenshotOptions
): Promise<ScreenshotOutcome> {
  const { url, viewport, settings, signal } = options;
  const startedAt = performance.now();
  const warnings: CaptureWarning[] = [];
  const warn = (warning: CaptureWarning) => warnings.push(warning);
  let diagnostics: PageDiagnostics | undefined;

  const reserved = options.registry.reserve(screenshotStem(url, viewport.name));
  if (reserved.collided) {
    warn({
      code: 'FILENAME_COLLISION',
      message: `File name already used in this run; saved as "${reserved.stem}"`,
    });
  }

  const base = (files: FileResult[]): ScreenshotBase => ({
    url,
    viewport: viewport.name,
    durationMs: Math.round(performance.now() - startedAt),
    files,
    warnings,
    blockedRequests: diagnostics?.blockedRequests ?? [],
  });

  let image: CapturedImage;
  try {
    signal?.throwIfAborted();
    image = await withPage(context, async (page) => {
      diagnostics = await preparePage(page, settings, options.guard, {
        viewport,
        colorScheme: settings.colorScheme,
      });
      await navigate(page, url, diagnostics, 'load');
      await waitUntilReady(page, settings, viewport, { signal, warn });
      return captureImage(page, viewport, settings, warn);
    });
  } catch (error) {
    signal?.throwIfAborted();
    const failure = toOperationError(error, 'CAPTURE_FAILED');
    const files = settings.formats.map((format): FileResult => ({
      url,
      viewport: viewport.name,
      format,
      status: 'failed',
      error: failure,
    }));
    return { ...base(files), ok: false, status: 'failed', error: failure };
  }

  const files = await exportImage(image, {
    url,
    viewport: viewport.name,
    formats: settings.formats,
    quality: settings.quality,
    maxPixels: settings.limits.maxPixels,
    outputDir: options.outputDir,
    stem: reserved.stem,
    signal,
  });

  const dimensions = { width: image.width, height: image.height };
  const failed = files.filter((file) => file.status === 'failed');
  const firstSuccess = files.find((file) => file.status === 'success');

  if (failed.length === 0 && firstSuccess) {
    return { ...base(files), ...dimensions, ok: true, status: 'success', path: firstSuccess.path };
  }

  const error: OperationError = {
    code: 'EXPORT_FAILED',
    message: failed
      .map((file) => `${file.format}: ${file.status === 'failed' ? file.error.message : ''}`)
      .join('; '),
  };
  return {
    ...base(files),
    ...dimensions,
    ok: false,
    status: firstSuccess ? 'partial' : 'failed',
    error,
  };
}

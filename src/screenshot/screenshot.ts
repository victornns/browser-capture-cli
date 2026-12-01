import type { BrowserContext } from 'puppeteer';
import { navigate, type PageDiagnostics, preparePage } from '../browser/page.js';
import { withPage } from '../browser/session.js';
import type { ResolvedTargetSettings, Viewport, ViewportName } from '../config/types.js';
import { type OperationError, toOperationError } from '../errors.js';
import type { NetworkGuard } from '../security/network.js';
import { resolveOutputFile } from '../security/output.js';
import { screenshotFilename } from './filename.js';

interface ScreenshotBase {
  url: string;
  viewport: ViewportName;
  durationMs: number;
  /** Requests aborted by the network policy while loading the page. */
  blockedRequests: string[];
}

export interface ScreenshotSuccess extends ScreenshotBase {
  ok: true;
  /** Absolute path of the PNG file. */
  path: string;
}

export interface ScreenshotFailure extends ScreenshotBase {
  ok: false;
  error: OperationError;
}

export type ScreenshotOutcome = ScreenshotSuccess | ScreenshotFailure;

export interface TakeScreenshotOptions {
  url: string;
  viewport: Viewport;
  settings: ResolvedTargetSettings;
  guard: NetworkGuard;
  outputDir: string;
}

/**
 * Captures one full-page PNG. Never throws: failures are returned as outcomes.
 */
export async function takeScreenshot(
  context: BrowserContext,
  options: TakeScreenshotOptions
): Promise<ScreenshotOutcome> {
  const startedAt = performance.now();
  let diagnostics: PageDiagnostics | undefined;
  const base = (): ScreenshotBase => ({
    url: options.url,
    viewport: options.viewport.name,
    durationMs: Math.round(performance.now() - startedAt),
    blockedRequests: diagnostics?.blockedRequests ?? [],
  });

  try {
    const file = await resolveOutputFile(
      options.outputDir,
      screenshotFilename(options.url, options.viewport.name)
    );

    await withPage(context, async (page) => {
      diagnostics = await preparePage(page, options.settings, options.guard, options.viewport);
      await navigate(page, options.url, diagnostics);
      await page.screenshot({ path: file, fullPage: true });
    });

    return { ...base(), ok: true, path: file };
  } catch (error) {
    return { ...base(), ok: false, error: toOperationError(error, 'CAPTURE_FAILED') };
  }
}

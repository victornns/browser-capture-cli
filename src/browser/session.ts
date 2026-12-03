import puppeteer, { type Browser, type BrowserContext, type Page } from 'puppeteer';
import type { ResolvedBrowserSettings } from '../config/types.js';
import { BrowserCaptureError, errorMessage } from '../errors.js';

/**
 * Browser lifecycle. No module-level state: every run owns (or borrows) its browser
 * and always works inside its own isolated browser context.
 */

export async function launchBrowser(settings: ResolvedBrowserSettings): Promise<Browser> {
  try {
    // Chromium keeps its default sandbox, web security and site isolation.
    // Signal handling is left to the host application (the CLI installs its own).
    return await puppeteer.launch({
      headless: settings.headless,
      executablePath: settings.executablePath,
      args: [...settings.args],
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
  } catch (error) {
    throw new BrowserCaptureError(
      `Failed to launch browser: ${errorMessage(error)}`,
      'BROWSER_LAUNCH_FAILED',
      { cause: error }
    );
  }
}

export interface SessionOptions {
  /** Existing browser to use. It is never closed by the session. */
  browser?: Browser;
  settings: ResolvedBrowserSettings;
  signal?: AbortSignal;
}

/**
 * Runs `fn` inside a fresh browser context. The context is always closed, and the
 * browser too when the session launched it — on success, failure or abort.
 * Aborting the signal closes the context, interrupting in-flight page operations.
 */
export async function withSession<T>(
  options: SessionOptions,
  fn: (context: BrowserContext) => Promise<T>
): Promise<T> {
  options.signal?.throwIfAborted();

  const owned = !options.browser;
  const browser = options.browser ?? (await launchBrowser(options.settings));
  let context: BrowserContext | undefined;
  const onAbort = () => {
    void context?.close().catch(() => undefined);
  };

  try {
    context = await browser.createBrowserContext();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const result = await fn(context);
    options.signal?.throwIfAborted();
    return result;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    await context?.close().catch(() => undefined);
    if (owned) await browser.close().catch(() => undefined);
  }
}

/**
 * Opens a page and always closes it. When `signal` aborts, the page is closed immediately,
 * interrupting in-flight operations (e.g. a pending navigation) of this page only.
 */
export async function withPage<T>(
  context: BrowserContext,
  fn: (page: Page) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted();
  const page = await context.newPage();
  const onAbort = () => {
    void page.close().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await fn(page);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await page.close().catch(() => undefined);
  }
}

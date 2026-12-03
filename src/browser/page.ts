import type { Browser, HTTPRequest, HTTPResponse, Page, PuppeteerLifeCycleEvent } from 'puppeteer';
import type { ColorScheme, ResolvedTargetSettings, Viewport } from '../config/types.js';
import { isHtmlContentType } from '../crawler/url.js';
import { BrowserCaptureError, errorMessage } from '../errors.js';
import type { NetworkGuard } from '../security/network.js';

export interface PageDiagnostics {
  /** Requests aborted by the network policy (navigation, redirects, subresources). */
  blockedRequests: string[];
  /** Set when the main-frame navigation (or one of its redirects) was blocked. */
  navigationBlockReason?: string;
}

export type PageSettings = Pick<
  ResolvedTargetSettings,
  'userAgent' | 'navigationTimeout' | 'timeout' | 'network'
>;

export interface PreparePageOptions {
  viewport?: Viewport;
  colorScheme?: ColorScheme;
  /** Resource types to abort (the crawler skips fonts/media; screenshots load everything). */
  blockedResourceTypes?: ReadonlySet<string>;
}

const browserUserAgents = new WeakMap<Browser, Promise<string>>();

/**
 * The installed Chromium's own user agent, without the "Headless" marker,
 * so pages render as they would in the same Chrome version.
 */
export function defaultUserAgent(browser: Browser): Promise<string> {
  let userAgent = browserUserAgents.get(browser);
  if (!userAgent) {
    userAgent = browser.userAgent().then((ua) => ua.replace(/HeadlessChrome\//g, 'Chrome/'));
    browserUserAgents.set(browser, userAgent);
  }
  return userAgent;
}

/**
 * Configures a page and enforces the network policy on every request.
 */
export async function preparePage(
  page: Page,
  settings: PageSettings,
  guard: NetworkGuard,
  options: PreparePageOptions = {}
): Promise<PageDiagnostics> {
  const diagnostics: PageDiagnostics = { blockedRequests: [] };
  const { viewport, colorScheme, blockedResourceTypes } = options;

  const userAgent =
    viewport?.userAgent ?? settings.userAgent ?? (await defaultUserAgent(page.browser()));
  await page.setUserAgent({ userAgent });

  if (viewport) {
    await page.setViewport({
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.deviceScaleFactor,
      isMobile: viewport.isMobile,
      hasTouch: viewport.hasTouch,
    });
  }
  if (colorScheme) {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: colorScheme }]);
  }
  page.setDefaultNavigationTimeout(settings.navigationTimeout);
  page.setDefaultTimeout(settings.timeout);

  // Service workers would answer page requests without request interception seeing them.
  await page.setBypassServiceWorker(true);
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    void handleRequest(page, request, settings, guard, diagnostics, blockedResourceTypes);
  });

  return diagnostics;
}

async function handleRequest(
  page: Page,
  request: HTTPRequest,
  settings: PageSettings,
  guard: NetworkGuard,
  diagnostics: PageDiagnostics,
  blockedResourceTypes: ReadonlySet<string> | undefined
): Promise<void> {
  try {
    if (request.isInterceptResolutionHandled()) return;

    if (blockedResourceTypes?.has(request.resourceType())) {
      await request.abort();
      return;
    }

    const decision = await guard.check(request.url(), settings.network);
    if (request.isInterceptResolutionHandled()) return;

    if (!decision.allowed) {
      diagnostics.blockedRequests.push(request.url());
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        diagnostics.navigationBlockReason = decision.reason;
      }
      await request.abort('blockedbyclient');
      return;
    }

    await request.continue();
  } catch {
    // The page or request was closed while the decision was pending.
  }
}

export async function navigate(
  page: Page,
  url: string,
  diagnostics: PageDiagnostics,
  waitUntil: PuppeteerLifeCycleEvent = 'networkidle2'
): Promise<HTTPResponse | null> {
  let response: HTTPResponse | null;
  try {
    response = await page.goto(url, { waitUntil });
  } catch (error) {
    if (diagnostics.navigationBlockReason) {
      throw new BrowserCaptureError(
        `Blocked by network policy: ${diagnostics.navigationBlockReason}`,
        'BLOCKED_URL',
        { cause: error }
      );
    }
    throw new BrowserCaptureError(
      `Navigation failed: ${errorMessage(error)}`,
      'NAVIGATION_FAILED',
      {
        cause: error,
      }
    );
  }

  if (diagnostics.navigationBlockReason) {
    throw new BrowserCaptureError(
      `Blocked by network policy: ${diagnostics.navigationBlockReason}`,
      'BLOCKED_URL'
    );
  }
  return response;
}

/**
 * Validates the main document of a capture: a 2xx response with an HTML content type.
 * @throws {BrowserCaptureError} `HTTP_ERROR` (with `status`) or `UNSUPPORTED_CONTENT_TYPE`.
 */
export async function assertHtmlDocument(page: Page, response: HTTPResponse | null): Promise<void> {
  if (!response) throw new BrowserCaptureError('No HTTP response for the page', 'HTTP_ERROR');
  const status = response.status();
  if (status < 200 || status > 299) {
    const text = response.statusText();
    throw new BrowserCaptureError(`HTTP ${status}${text ? ` ${text}` : ''}`, 'HTTP_ERROR', {
      status,
    });
  }
  const contentType =
    response.headers()['content-type'] || (await page.evaluate(() => document.contentType));
  if (!isHtmlContentType(contentType)) {
    throw new BrowserCaptureError(
      `Unsupported content type "${contentType}": only HTML pages are captured`,
      'UNSUPPORTED_CONTENT_TYPE'
    );
  }
}

/** Chromium aborts navigations that turn into downloads (attachments, binaries). */
export function isDownloadAbort(error: unknown): boolean {
  return (
    error instanceof BrowserCaptureError &&
    error.code === 'NAVIGATION_FAILED' &&
    /net::ERR_ABORTED/.test(error.message)
  );
}

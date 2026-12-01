import type { HTTPRequest, Page } from 'puppeteer';
import { BLOCKED_RESOURCE_TYPES } from '../config/defaults.js';
import type { ResolvedTargetSettings, Viewport } from '../config/types.js';
import { BrowserCaptureError, errorMessage } from '../errors.js';
import type { NetworkGuard } from '../security/network.js';

export interface PageDiagnostics {
  /** Requests aborted by the network policy (navigation, redirects, subresources). */
  blockedRequests: string[];
  /** Set when the main-frame navigation (or one of its redirects) was blocked. */
  navigationBlockReason?: string;
}

/**
 * Configures a page and enforces the network policy on every request.
 */
export async function preparePage(
  page: Page,
  settings: ResolvedTargetSettings,
  guard: NetworkGuard,
  viewport?: Viewport
): Promise<PageDiagnostics> {
  const diagnostics: PageDiagnostics = { blockedRequests: [] };

  await page.setUserAgent({ userAgent: settings.userAgent });
  if (viewport) {
    await page.setViewport({
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
    });
  }
  page.setDefaultNavigationTimeout(settings.navigationTimeout);
  page.setDefaultTimeout(settings.timeout);

  await page.setRequestInterception(true);
  page.on('request', (request) => {
    void handleRequest(page, request, settings, guard, diagnostics);
  });

  return diagnostics;
}

async function handleRequest(
  page: Page,
  request: HTTPRequest,
  settings: ResolvedTargetSettings,
  guard: NetworkGuard,
  diagnostics: PageDiagnostics
): Promise<void> {
  try {
    if (request.isInterceptResolutionHandled()) return;

    if (BLOCKED_RESOURCE_TYPES.has(request.resourceType())) {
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
  diagnostics: PageDiagnostics
): Promise<void> {
  try {
    await page.goto(url, { waitUntil: 'networkidle2' });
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
}

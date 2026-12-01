import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from 'puppeteer';
import { READINESS } from '../config/defaults.js';
import type { CaptureLimits, ResolvedTargetSettings, Viewport } from '../config/types.js';
import { maxCssHeight } from '../config/viewports.js';
import {
  BrowserCaptureError,
  type CaptureWarning,
  type CaptureWarningCode,
  errorMessage,
} from '../errors.js';
import { puppeteerTimeout, TimeoutError, withDeadline } from './timing.js';

/**
 * Brings a loaded page to a stable, capture-ready state.
 *
 * Definitive failures throw (`SELECTOR_TIMEOUT`, invalid selectors, closed pages).
 * Recoverable conditions (slow network, fonts, images, unstable layout, scroll limits)
 * are reported as warnings and the capture proceeds.
 */

export interface ReadinessContext {
  signal?: AbortSignal;
  warn: (warning: CaptureWarning) => void;
}

const DISABLE_ANIMATIONS_CSS = `*, *::before, *::after {
  animation: none !important;
  transition: none !important;
  caret-color: transparent !important;
  scroll-behavior: auto !important;
}`;

function documentHeightScript(): number {
  return Math.max(
    document.documentElement.scrollHeight,
    document.body ? document.body.scrollHeight : 0,
    window.innerHeight
  );
}

export async function waitUntilReady(
  page: Page,
  settings: ResolvedTargetSettings,
  viewport: Viewport,
  context: ReadinessContext
): Promise<void> {
  const { signal } = context;
  const { readyTimeout } = settings.limits;
  const deadline = Date.now() + readyTimeout;
  const remaining = () => Math.max(0, deadline - Date.now());

  /** Runs a recoverable wait within the shared readiness budget. */
  const soft = async (
    code: CaptureWarningCode,
    message: string,
    task: (timeout: number) => Promise<unknown>
  ) => {
    signal?.throwIfAborted();
    try {
      await task(remaining());
    } catch (error) {
      signal?.throwIfAborted();
      context.warn({ code, message: `${message}: ${errorMessage(error)}` });
    }
  };

  await soft('NETWORK_IDLE_TIMEOUT', 'Network did not become idle', (timeout) =>
    page.waitForNetworkIdle({
      idleTime: READINESS.networkIdleTime,
      concurrency: READINESS.networkIdleConcurrency,
      timeout: puppeteerTimeout(timeout),
      signal,
    })
  );

  const css = [
    ...settings.hideSelectors.map((s) => `${s} { visibility: hidden !important; }`),
    ...(settings.animations === 'disable' ? [DISABLE_ANIMATIONS_CSS] : []),
  ];
  if (css.length > 0) await injectStyles(page, css);

  if (settings.waitForSelector) {
    const selector = settings.waitForSelector;
    try {
      // A required condition: it gets the full readiness timeout of its own.
      await page.waitForSelector(selector, { timeout: puppeteerTimeout(readyTimeout), signal });
    } catch (error) {
      signal?.throwIfAborted();
      throw new BrowserCaptureError(
        `Selector "${selector}" did not appear within ${readyTimeout}ms: ${errorMessage(error)}`,
        'SELECTOR_TIMEOUT',
        { cause: error }
      );
    }
  }

  if (settings.fullPage && settings.autoScroll) {
    await autoScroll(page, viewport, settings.limits, context);
  }

  if (settings.removeSelectors.length > 0) {
    await page.evaluate((selectors: string[]) => {
      for (const selector of selectors) {
        document.querySelectorAll(selector).forEach((element) => element.remove());
      }
    }, settings.removeSelectors);
  }

  if (settings.waitForFonts) {
    await soft('FONTS_TIMEOUT', 'Web fonts did not finish loading', (timeout) =>
      withDeadline(
        page.evaluate(() => document.fonts.ready.then(() => undefined)),
        timeout,
        signal
      )
    );
  }

  if (settings.waitForImages) {
    await soft('IMAGES_TIMEOUT', 'Images did not finish loading', (timeout) =>
      page.waitForFunction(
        () =>
          Array.from(document.images)
            // Lazy images that were never requested would never complete.
            .filter((img) => img.loading !== 'lazy' || img.currentSrc !== '')
            .every((img) => img.complete),
        { timeout: puppeteerTimeout(timeout), polling: 100, signal }
      )
    );
  }

  if (settings.animations === 'disable') {
    await page.evaluate(() => {
      for (const animation of document.getAnimations()) animation.cancel();
    });
  }

  await soft('LAYOUT_UNSTABLE', 'Page height kept changing', (timeout) =>
    waitForStableLayout(page, timeout, signal)
  );

  if (settings.delay > 0) await sleep(settings.delay, undefined, { signal });
}

/** Adds styles through a constructed stylesheet (not subject to the page's CSP style-src). */
async function injectStyles(page: Page, rules: string[]): Promise<void> {
  await page.evaluate((cssRules: string[]) => {
    const sheet = new CSSStyleSheet();
    for (const rule of cssRules) {
      try {
        sheet.insertRule(rule, sheet.cssRules.length);
      } catch {
        throw new Error(`Invalid CSS selector in rule: ${rule.split('{')[0]?.trim()}`);
      }
    }
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }, rules);
}

// Functions passed to page.evaluate must not declare named inner functions: bundlers with
// "keepNames" (esbuild, tsx) wrap them in a `__name()` helper that does not exist in the page.

async function nextFrames(page: Page, count: number): Promise<void> {
  await page.evaluate(async (frames: number) => {
    for (let i = 0; i < frames; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }, count);
}

async function waitForStableLayout(page: Page, timeout: number, signal?: AbortSignal) {
  const end = Date.now() + timeout;
  let previous = -1;
  let stable = 0;
  for (;;) {
    await nextFrames(page, 1);
    const height = await page.evaluate(documentHeightScript);
    stable = height === previous ? stable + 1 : 0;
    previous = height;
    if (stable >= READINESS.stabilitySamples - 1) return;
    if (Date.now() >= end) throw new TimeoutError(timeout);
    await sleep(READINESS.stabilityInterval, undefined, { signal });
  }
}

/**
 * Scrolls down in viewport-sized steps to trigger lazy loading, then returns to the top.
 * Stops at the bottom once the height settles, at the image height limit (infinite scroll)
 * or when `limits.scrollTimeout` elapses.
 */
export async function autoScroll(
  page: Page,
  viewport: Viewport,
  limits: Required<CaptureLimits>,
  context: ReadinessContext
): Promise<void> {
  const { signal } = context;
  const heightLimit = maxCssHeight(viewport, limits);
  const deadline = Date.now() + limits.scrollTimeout;
  let previousHeight = -1;

  for (;;) {
    signal?.throwIfAborted();
    await page.evaluate(() => {
      window.scrollBy({
        top: Math.max(Math.floor(window.innerHeight * 0.9), 100),
        behavior: 'instant',
      });
    });
    await sleep(READINESS.scrollStepDelay, undefined, { signal });

    const { y, viewportHeight, height } = await page.evaluate(() => ({
      y: window.scrollY,
      viewportHeight: window.innerHeight,
      height: Math.max(
        document.documentElement.scrollHeight,
        document.body ? document.body.scrollHeight : 0
      ),
    }));

    const atBottom = y + viewportHeight >= height - 2;
    if (atBottom && height === previousHeight) break;
    previousHeight = height;

    if (y + viewportHeight >= heightLimit) {
      context.warn({
        code: 'AUTOSCROLL_LIMIT',
        message: `Auto-scroll stopped at the height limit (${heightLimit}px)`,
      });
      break;
    }
    if (Date.now() >= deadline) {
      context.warn({
        code: 'AUTOSCROLL_LIMIT',
        message: `Auto-scroll stopped after ${limits.scrollTimeout}ms`,
      });
      break;
    }
  }

  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
  await nextFrames(page, 2);
}

/** Current document height in CSS pixels. */
export function documentHeight(page: Page): Promise<number> {
  return page.evaluate(documentHeightScript);
}

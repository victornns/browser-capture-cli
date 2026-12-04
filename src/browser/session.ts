import puppeteer, { type Browser, type BrowserContext, type Page } from 'puppeteer';
import { ENFORCED_BROWSER_ARGS } from '../config/defaults.js';
import type { NetworkSettings, ResolvedBrowserSettings } from '../config/types.js';
import { BrowserCaptureError, errorMessage } from '../errors.js';
import { type PolicyProxy, type PolicyProxyOptions, startPolicyProxy } from '../security/proxy.js';

/**
 * Browser lifecycle. No module-level state: every run owns (or borrows) its browser and
 * works in browser contexts it creates and always closes.
 */

export async function launchBrowser(settings: ResolvedBrowserSettings): Promise<Browser> {
  try {
    // Chromium keeps its default sandbox, web security and site isolation.
    // Signal handling is left to the host application (the CLI installs its own).
    return await puppeteer.launch({
      headless: settings.headless,
      executablePath: settings.executablePath,
      args: [...settings.args, ...ENFORCED_BROWSER_ARGS],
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
  /** Policy proxy overrides (tests). */
  proxy?: PolicyProxyOptions;
}

export interface Session {
  readonly browser: Browser;
  /**
   * Creates a fresh browser context (own cookies, storage and cache; downloads denied).
   * Without `allowPrivateNetwork`, all of its traffic goes through the policy proxy.
   * Contexts still open when the session ends (or aborts) are closed.
   */
  openContext(network: Required<NetworkSettings>): Promise<BrowserContext>;
  /** Like `openContext`, but the context is closed as soon as `fn` settles. */
  withContext<T>(
    network: Required<NetworkSettings>,
    fn: (context: BrowserContext) => Promise<T>
  ): Promise<T>;
}

/**
 * Runs `fn` with a browser session. Every context it opened is closed, then the browser
 * when the session launched it, then the policy proxy — on success, failure or abort.
 * Aborting the signal closes the open contexts, interrupting in-flight page operations.
 */
export async function withSession<T>(
  options: SessionOptions,
  fn: (session: Session) => Promise<T>
): Promise<T> {
  options.signal?.throwIfAborted();

  const owned = !options.browser;
  const browser = options.browser ?? (await launchBrowser(options.settings));
  const contexts = new Set<BrowserContext>();
  let proxy: Promise<PolicyProxy> | undefined;
  const closeContexts = () =>
    Promise.all([...contexts].map((context) => context.close().catch(() => undefined)));
  const onAbort = () => void closeContexts();

  const session: Session = {
    browser,
    async openContext(network) {
      options.signal?.throwIfAborted();
      let proxyServer: string | undefined;
      if (!network.allowPrivateNetwork) {
        proxy ??= startPolicyProxy(options.proxy);
        proxyServer = (await proxy).url;
      }
      const context = await browser.createBrowserContext({
        downloadBehavior: { policy: 'deny' },
        ...(proxyServer
          ? // `<-loopback>` removes Chromium's implicit proxy bypass for localhost.
            { proxyServer, proxyBypassList: ['<-loopback>'] }
          : {}),
      });
      contexts.add(context);
      if (options.signal?.aborted) {
        await context.close().catch(() => undefined);
        options.signal.throwIfAborted();
      }
      return context;
    },
    async withContext(network, fn) {
      const context = await session.openContext(network);
      try {
        return await fn(context);
      } finally {
        contexts.delete(context);
        await context.close().catch(() => undefined);
      }
    },
  };

  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const result = await fn(session);
    options.signal?.throwIfAborted();
    return result;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    await closeContexts();
    if (owned) await browser.close().catch(() => undefined);
    if (proxy) await (await proxy.catch(() => undefined))?.close();
  }
}

/**
 * Creates a page, giving up as soon as `signal` aborts. Puppeteer's `newPage()` cannot be
 * interrupted: when the context is closed (an abort closes it) while the page target is being
 * created, it waits for a target that never comes, for 30 s. A page that still appears after
 * giving up is closed, so none is left behind.
 */
async function newPage(context: BrowserContext, signal?: AbortSignal): Promise<Page> {
  const creating = context.newPage();
  if (!signal) return creating;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([creating, aborted]);
  } catch (error) {
    creating.then((page) => page.close()).catch(() => undefined);
    throw error;
  } finally {
    signal.removeEventListener('abort', onAbort!);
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
  const page = await newPage(context, signal);
  const onAbort = () => {
    void page.close().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    // The signal may have aborted while the page was being created (the listener would never fire).
    signal?.throwIfAborted();
    return await fn(page);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await page.close().catch(() => undefined);
  }
}

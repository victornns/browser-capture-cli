import type { Browser, BrowserContext } from 'puppeteer';
import { describe, expect, it } from 'vitest';
import { launchBrowser, withPage, withSession } from '../../src/browser/session.js';
import { DEFAULT_RUN_SETTINGS } from '../../src/config/defaults.js';
import { BrowserCaptureError } from '../../src/errors.js';

const settings = DEFAULT_RUN_SETTINGS.browser;

describe('browser session lifecycle', () => {
  it('launches Chromium without flags that weaken its security', async () => {
    const browser = await launchBrowser(settings);
    try {
      const args = browser.process()?.spawnargs ?? [];
      expect(args.length).toBeGreaterThan(0);
      for (const flag of [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-web-security',
        '--disable-features=IsolateOrigins,site-per-process',
      ]) {
        expect(args).not.toContain(flag);
      }
      expect(args).toContain('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
    } finally {
      await browser.close();
    }
  });

  it('closes an owned browser after success and terminates its process', async () => {
    let captured: Browser | undefined;
    const value = await withSession({ settings }, async (session) => {
      captured = session.browser;
      return 42;
    });

    expect(value).toBe(42);
    expect(captured?.connected).toBe(false);
    const proc = captured?.process();
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      await new Promise((resolve) => proc.once('exit', resolve));
    }
    expect(proc?.exitCode !== null || proc?.signalCode !== null).toBe(true);
  });

  it('closes an owned browser when the callback throws', async () => {
    let captured: Browser | undefined;
    await expect(
      withSession({ settings }, async (session) => {
        captured = session.browser;
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    expect(captured?.connected).toBe(false);
  });

  it('closes pages even when the page callback throws', async () => {
    await withSession({ settings }, async (session) => {
      await session.withContext({ allowPrivateNetwork: true }, async (context) => {
        await expect(
          withPage(context, async () => {
            throw new Error('page failure');
          })
        ).rejects.toThrow('page failure');
        expect(await context.pages()).toHaveLength(0);
      });
    });
  });

  it('does not run the page callback when the signal aborts while the page is created', async () => {
    const controller = new AbortController();
    let closed = false;
    const page = { close: async () => void (closed = true) };
    const context = {
      newPage: async () => {
        controller.abort(); // aborts before withPage can listen
        return page;
      },
    } as unknown as BrowserContext;
    let ran = false;
    await expect(
      withPage(
        context,
        async () => {
          ran = true;
        },
        controller.signal
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(ran).toBe(false);
    expect(closed).toBe(true);
  });

  it('gives every context its own storage and closes contexts it opened', async () => {
    await withSession({ settings }, async (session) => {
      const browser = session.browser;
      const before = browser.browserContexts().length;
      const isolated = await session.withContext({ allowPrivateNetwork: true }, async (a) => {
        const b = await session.openContext({ allowPrivateNetwork: false });
        expect(a).not.toBe(b);
        expect(browser.browserContexts().length).toBe(before + 2);
        return b;
      });
      // withContext closed its context; openContext's stays open until the session ends.
      expect(browser.browserContexts()).toContain(isolated);
      expect(browser.browserContexts().length).toBe(before + 1);
    });
  });

  it('closes every open context when the signal aborts', async () => {
    const controller = new AbortController();
    let browser: Browser | undefined;
    const run = withSession({ settings, signal: controller.signal }, async (session) => {
      browser = session.browser;
      await session.openContext({ allowPrivateNetwork: true });
      await session.openContext({ allowPrivateNetwork: false });
      controller.abort();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(browser?.connected).toBe(false);
  });

  it('wraps launch failures in BrowserCaptureError', async () => {
    const error = await launchBrowser({ ...settings, executablePath: '/nonexistent/chrome' }).catch(
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(BrowserCaptureError);
    expect((error as BrowserCaptureError).code).toBe('BROWSER_LAUNCH_FAILED');
  });
});

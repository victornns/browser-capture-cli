import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Browser, BrowserContext } from 'puppeteer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchBrowser } from '../../src/browser/session.js';
import { DEFAULT_RUN_SETTINGS } from '../../src/config/defaults.js';
import { resolveTargetSettings } from '../../src/config/resolve.js';
import { crawlFrom } from '../../src/crawler/crawler.js';
import { OutputRegistry } from '../../src/screenshot/naming.js';
import { takeScreenshot } from '../../src/screenshot/screenshot.js';
import { createNetworkGuard } from '../../src/security/network.js';
import { html, pngSize, startServer, type TestServer } from '../helpers/server.js';
import { removeTempDir } from '../helpers/files.js';

/**
 * Smoke test against a real Chromium instance and a local HTTP server.
 * No external network access is required.
 */

const PAGE_HEIGHT = 2000;

describe('Chromium smoke test', () => {
  let server: TestServer;
  let browser: Browser;
  let context: BrowserContext;
  let outputDir: string;
  const guard = createNetworkGuard();
  const settings = resolveTargetSettings(new URL('http://127.0.0.1/'), {
    explicit: {
      crawl: { maxDepth: 1, delay: 0 },
      network: { allowPrivateNetwork: true },
      formats: ['png'],
      deviceScaleFactor: 1,
      delay: 0,
    },
  });

  beforeAll(async () => {
    server = await startServer({
      '/': html(
        'Home',
        `<div style="height:${PAGE_HEIGHT}px;background:#2a6">
           <a href="/about">About</a>
           <a href="/contact#form">Contact</a>
           <a href="https://external.invalid/">External</a>
         </div>`
      ),
      '/about': html('About', '<a href="/">Home</a>'),
      '/contact': html('Contact', 'Contact'),
    });
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-capture-smoke-'));
    browser = await launchBrowser(DEFAULT_RUN_SETTINGS.browser);
    context = await browser.createBrowserContext();
  });

  afterAll(async () => {
    await browser?.close().catch(() => undefined);
    await server?.close();
    removeTempDir(outputDir);
  });

  it('launches Chromium', async () => {
    expect(browser.connected).toBe(true);
    expect(await browser.version()).toMatch(/Chrome/);
  });

  it('navigates and captures a full-page screenshot', async () => {
    const desktop = settings.viewports.find((v) => v.name === 'desktop')!; // scale 1 (explicit)
    const result = await takeScreenshot(context, {
      url: server.url('/'),
      viewport: desktop,
      settings,
      guard,
      outputDir,
      plan: new OutputRegistry().plan(
        server.url('/'),
        { viewport: desktop, fullPage: true, colorScheme: 'light' },
        ['png']
      ),
      existingFiles: 'skip',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(path.relative(outputDir, result.path).split(path.sep).slice(1)).toEqual([
      'index',
      'desktop-1440-fullpage.png',
    ]);
    expect(server.hits).toContain('/');
    expect(pngSize(fs.readFileSync(result.path))).toEqual({
      width: desktop.width,
      height: PAGE_HEIGHT,
    });
  });

  it('crawls same-domain links from the local server', async () => {
    const { pages, errors } = await crawlFrom(new URL(server.url('/')), settings, {
      context,
      guard,
    });
    expect(errors).toEqual([]);
    expect(pages.map((p) => p.url).sort()).toEqual(
      [server.url('/'), server.url('/about'), server.url('/contact')].sort()
    );
  });

  it('closes Chromium and terminates its process', async () => {
    const proc = browser.process();
    expect(proc).not.toBeNull();

    await browser.close();

    expect(browser.connected).toBe(false);
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      await new Promise((resolve) => proc.once('exit', resolve));
    }
    expect(proc?.exitCode !== null || proc?.signalCode !== null).toBe(true);
  });
});

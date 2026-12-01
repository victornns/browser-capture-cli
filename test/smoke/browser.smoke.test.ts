import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Browser } from 'puppeteer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser, getBrowser, launchBrowser } from '../../src/core/browser';
import { crawlSite } from '../../src/core/crawler';
import { captureScreenshot } from '../../src/core/screenshot';
import { VIEWPORTS } from '../../src/config/viewports';
import { LogLevel, setLogLevel } from '../../src/utils/log';

/**
 * Smoke test against a real Chromium instance and a local HTTP server.
 * No external network access is required.
 */

const PAGE_HEIGHT = 2000;

const PAGES: Record<string, string> = {
  '/': `<!doctype html><html><head><title>Home</title></head>
    <body style="margin:0">
      <div style="height:${PAGE_HEIGHT}px;background:#2a6">
        <a href="/about">About</a>
        <a href="/contact#form">Contact</a>
        <a href="https://external.invalid/">External</a>
      </div>
    </body></html>`,
  '/about': `<!doctype html><html><head><title>About</title></head>
    <body><a href="/">Home</a></body></html>`,
  '/contact': `<!doctype html><html><head><title>Contact</title></head>
    <body>Contact</body></html>`,
};

function readPngSize(file: string): { width: number; height: number } {
  const buffer = fs.readFileSync(file);
  const signature = buffer.subarray(0, 8).toString('hex');
  expect(signature).toBe('89504e470d0a1a0a');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

describe('Chromium smoke test', () => {
  let server: http.Server;
  let baseUrl: string;
  let browser: Browser;
  let outputDir: string;
  const hits: string[] = [];

  beforeAll(async () => {
    setLogLevel(LogLevel.ERROR);

    server = http.createServer((req, res) => {
      const url = req.url ?? '/';
      hits.push(url);
      const body = PAGES[url];
      if (body) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(body);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-capture-smoke-'));
    browser = await launchBrowser();
  }, 60_000);

  afterAll(async () => {
    await closeBrowser();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(outputDir, { recursive: true, force: true });
    setLogLevel(LogLevel.INFO);
  });

  it('launches Chromium without flags that weaken its security', async () => {
    expect(browser.connected).toBe(true);
    expect(await browser.version()).toMatch(/Chrome/);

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
  });

  it('navigates and captures a full-page screenshot', async () => {
    const viewport = VIEWPORTS.desktop;
    const file = await captureScreenshot(browser, { url: baseUrl, viewport, outputDir });

    expect(path.basename(file)).toBe('index-desktop.png');
    expect(hits).toContain('/');

    const size = readPngSize(file);
    expect(size.width).toBe(viewport.width);
    expect(size.height).toBe(PAGE_HEIGHT);
  }, 60_000);

  it('crawls same-domain links from the local server', async () => {
    const results = await crawlSite(browser, {
      name: 'smoke',
      baseUrl,
      maxDepth: 1,
      allowedPaths: ['/'],
      excludedPaths: [],
      crawlDelay: 0,
    });

    const urls = results.map((r) => r.url).sort();
    expect(urls).toEqual([baseUrl, `${baseUrl}about`, `${baseUrl}contact`].sort());
  }, 60_000);

  it('closes Chromium and terminates its process', async () => {
    const proc = browser.process();
    expect(proc).not.toBeNull();

    await closeBrowser();

    expect(browser.connected).toBe(false);
    expect(getBrowser()).toBeNull();
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      await new Promise((resolve) => proc.once('exit', resolve));
    }
    expect(proc?.exitCode !== null || proc?.signalCode !== null).toBe(true);
  }, 30_000);
});

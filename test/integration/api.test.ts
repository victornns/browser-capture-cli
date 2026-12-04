import sharp from 'sharp';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import puppeteer, { type Browser } from 'puppeteer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  capture,
  type CaptureOptions,
  ConfigError,
  crawl,
  InputError,
  type ProgressEvent,
  type ScreenshotSuccess,
} from '../../src/index.js';
import { hostDir, listFiles } from '../helpers/files.js';
import { html, pngSize, startServer, type TestServer } from '../helpers/server.js';

const PRIVATE_NETWORK: CaptureOptions = { network: { allowPrivateNetwork: true } };
/** Most tests capture one viewport without the extra delay to stay fast. */
const LOCAL: CaptureOptions = {
  ...PRIVATE_NETWORK,
  viewports: ['desktop'],
  deviceScaleFactor: 1,
  delay: 0,
};

describe('public API (real Chromium + local server)', () => {
  let server: TestServer;
  let browser: Browser;
  let outputDir: string;

  beforeAll(async () => {
    server = await startServer({
      '/': html(
        'Home',
        '<div style="height:1500px"><a href="/about">About</a> <a href="/contact">Contact</a> <a href="https://external.invalid/">External</a></div>'
      ),
      '/about': html('About', '<a href="/">Home</a> <a href="/about/team">Team</a>'),
      '/about/team': html('Team'),
      '/contact': html('Contact'),
    });
    browser = await puppeteer.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  beforeEach(() => {
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-api-'));
    server.hits.length = 0;
  });

  afterEach(() => fs.rmSync(outputDir, { recursive: true, force: true }));

  describe('capture()', () => {
    it('captures a single URL with the defaults: four presets at 2×, lossless PNG and WebP', async () => {
      const result = await capture(server.url('/'), { ...PRIVATE_NETWORK, output: outputDir });

      expect(result.ok).toBe(true);
      expect(result.outputDir).toBe(path.resolve(outputDir));
      expect(result.stats).toEqual({
        targets: 1,
        pages: 1,
        jobs: 4,
        jobsDropped: 0,
        screenshots: 4,
        succeeded: 4,
        skipped: 0,
        failed: 0,
        partial: 0,
        cancelled: 0,
        rejected: 0,
        files: 8,
        filesWritten: 8,
        filesSkipped: 0,
        filesFailed: 0,
        retries: 0,
        warnings: 0,
      });
      expect(result.run).toMatchObject({ stopReason: 'completed', warnings: [] });
      expect(result.manifestPath).toBe(
        path.join(path.resolve(outputDir), '_manifests', `${result.run.id}.json`)
      );
      expect(result.crawl).toBeUndefined();

      expect(result.screenshots.map((s) => [s.viewport, s.width, s.height])).toEqual([
        ['mobile', 840, 3000],
        ['tablet', 1640, 3000],
        ['desktop', 2880, 3000],
        ['wide', 3840, 3000],
      ]);

      const shot = result.screenshots[2] as ScreenshotSuccess;
      expect(shot).toMatchObject({
        ok: true,
        status: 'success',
        url: server.url('/'),
        viewport: 'desktop',
      });
      expect(shot.path).toBe(
        path.join(
          path.resolve(outputDir),
          hostDir(server.url('/')),
          'index',
          'desktop-1440@2x-fullpage.png'
        )
      );
      expect(shot.finalUrl).toBe(server.url('/'));
      expect(shot.attempts).toBe(1);
      expect(shot.files).toEqual([
        expect.objectContaining({
          status: 'success',
          format: 'png',
          path: shot.path,
          width: 2880,
          height: 3000,
        }),
        expect.objectContaining({
          status: 'success',
          format: 'webp',
          path: shot.path.replace(/\.png$/, '.webp'),
        }),
      ]);
      expect(pngSize(fs.readFileSync(shot.path))).toEqual({ width: 2880, height: 3000 });
      // WebP is lossless: same pixels as the PNG capture.
      const png = await sharp(shot.path).ensureAlpha().raw().toBuffer();
      const webp = await sharp(shot.files[1]!.path).ensureAlpha().raw().toBuffer();
      expect(webp.equals(png)).toBe(true);
      expect(result.files).toHaveLength(8);
      expect(typeof shot.durationMs).toBe('number');
      expect(Date.parse(result.startedAt)).not.toBeNaN();
    });

    it('captures multiple URLs given as strings, URL objects and per-URL configs', async () => {
      const result = await capture(
        [
          server.url('/'),
          new URL(server.url('/about')),
          { url: server.url('/contact'), viewports: ['mobile', 'tablet'] },
          server.url('/#duplicate'),
        ],
        // Per-URL settings override the global config (but not explicit options).
        {
          ...PRIVATE_NETWORK,
          config: { viewports: ['desktop'], deviceScaleFactor: 1, formats: ['png'], delay: 0 },
          output: outputDir,
        }
      );

      expect(result.ok).toBe(true);
      expect(result.screenshots.map((s) => `${new URL(s.url).pathname}:${s.viewport}`)).toEqual([
        '/:desktop',
        '/about:desktop',
        '/contact:mobile',
        '/contact:tablet',
      ]);
      const host = hostDir(server.url('/'));
      expect(listFiles(outputDir)).toEqual([
        `${host}/about/desktop-1440-fullpage.png`,
        `${host}/contact/mobile-420-fullpage.png`,
        `${host}/contact/tablet-820-fullpage.png`,
        `${host}/index/desktop-1440-fullpage.png`,
      ]);
    });

    it('rejects invalid and private URLs by default without launching a browser', async () => {
      const events: ProgressEvent[] = [];
      const result = await capture(['ftp://example.com/', 'not a url', server.url('/')], {
        output: outputDir,
        onProgress: (event) => events.push(event),
      });

      expect(result.ok).toBe(false);
      expect(result.screenshots).toEqual([]);
      expect(result.rejected.map((r) => r.error.code)).toEqual([
        'INVALID_URL',
        'INVALID_URL',
        'BLOCKED_URL',
      ]);
      expect(result.rejected[2]?.error.message).toContain('allowPrivateNetwork');
      expect(events.filter((e) => e.type === 'target:rejected')).toHaveLength(3);
      expect(server.hits).toEqual([]);
    });

    it('reports navigation failures in the result and keeps going', async () => {
      const closed = await startServer({});
      const deadUrl = closed.url('/gone');
      await closed.close();

      const result = await capture([deadUrl, server.url('/')], { ...LOCAL, output: outputDir });

      expect(result.ok).toBe(false);
      expect(result.stats).toMatchObject({ screenshots: 2, succeeded: 1, failed: 1 });
      const failure = result.screenshots[0];
      expect(failure?.ok).toBe(false);
      expect(failure?.ok === false && failure.error.code).toBe('NAVIGATION_FAILED');
      expect(result.screenshots[1]?.ok).toBe(true);
    });

    it('crawls only when enabled and captures the discovered pages', async () => {
      const result = await capture(server.url('/'), {
        ...LOCAL,
        output: outputDir,
        crawl: { enabled: true, maxDepth: 1, delay: 0 },
      });

      expect(result.ok).toBe(true);
      expect(result.crawl?.pages.map((p) => new URL(p.url).pathname).sort()).toEqual([
        '/',
        '/about',
        '/contact',
      ]);
      expect(result.stats).toMatchObject({ targets: 1, pages: 3, screenshots: 3 });
      expect(server.hits).not.toContain('/about/team');
    });

    it('applies domain configuration and lets explicit options override it', async () => {
      const config = { delay: 0, domains: { '127.0.0.1': { viewports: ['mobile' as const] } } };

      const fromDomain = await capture(server.url('/about'), {
        ...PRIVATE_NETWORK,
        config,
        output: outputDir,
      });
      expect(fromDomain.screenshots.map((s) => s.viewport)).toEqual(['mobile']);

      const explicit = await capture(server.url('/about'), {
        ...PRIVATE_NETWORK,
        config,
        viewports: ['tablet'],
        output: outputDir,
      });
      expect(explicit.screenshots.map((s) => s.viewport)).toEqual(['tablet']);
    });

    it('uses config.urls and config.output when no targets or output are passed', async () => {
      const result = await capture(undefined, {
        config: {
          output: outputDir,
          network: { allowPrivateNetwork: true },
          viewports: ['desktop'],
          delay: 0,
          urls: [server.url('/'), { url: server.url('/contact'), viewports: ['mobile'] }],
        },
      });

      expect(result.ok).toBe(true);
      expect(result.outputDir).toBe(path.resolve(outputDir));
      expect(result.screenshots.map((s) => s.viewport)).toEqual(['desktop', 'mobile']);
    });

    it('emits progress events for every screenshot', async () => {
      const events: ProgressEvent[] = [];
      await capture([server.url('/'), server.url('/about')], {
        ...LOCAL,
        output: outputDir,
        onProgress: (event) => events.push(event),
      });
      expect(
        events.map((e) => (e.type === 'screenshot' ? `${e.index}/${e.total}` : e.type))
      ).toEqual(['1/2', '2/2', 'manifest']);
    });

    it('throws InputError when there is nothing to capture', async () => {
      await expect(capture()).rejects.toThrow(InputError);
      await expect(capture([])).rejects.toThrow(InputError);
    });

    it('throws ConfigError for invalid options or configuration', async () => {
      // @ts-expect-error invalid viewport on purpose
      await expect(capture(server.url('/'), { viewports: ['phone'] })).rejects.toThrow(ConfigError);
      await expect(
        // @ts-expect-error unknown key on purpose
        capture(server.url('/'), { config: { outputDir: 'x' } })
      ).rejects.toThrow(ConfigError);
      await expect(capture({ url: server.url('/'), crawl: { maxDepth: -1 } })).rejects.toThrow(
        ConfigError
      );
    });
  });

  describe('crawl()', () => {
    it('discovers same-host pages up to maxDepth without writing files', async () => {
      const result = await crawl(server.url('/'), { ...LOCAL, crawl: { maxDepth: 2, delay: 0 } });

      expect(result.ok).toBe(true);
      expect(result.pages.map((p) => [new URL(p.url).pathname, p.depth])).toEqual([
        ['/', 0],
        ['/about', 1],
        ['/contact', 1],
        ['/about/team', 2],
      ]);
      expect(result.pages.every((p) => p.seed === server.url('/'))).toBe(true);
      expect(listFiles(outputDir, { manifests: true })).toEqual([]);
    });

    it('honours maxDepth 0, excluded paths and deduplicates across targets', async () => {
      const result = await crawl([server.url('/'), server.url('/about')], {
        ...LOCAL,
        crawl: { maxDepth: 1, delay: 0, excludedPaths: ['/contact'] },
      });
      expect(result.pages.map((p) => new URL(p.url).pathname)).toEqual([
        '/',
        '/about',
        '/about/team',
      ]);

      const shallow = await crawl(server.url('/'), { ...LOCAL, crawl: { maxDepth: 0 } });
      expect(shallow.pages).toHaveLength(1);
    });

    it('reports failures and rejected inputs', async () => {
      const result = await crawl([server.url('/missing-page-500'), 'mailto:a@b.c'], {
        ...LOCAL,
        crawl: { maxDepth: 0 },
      });
      // 4xx/5xx responses are errors, not pages.
      expect(result.pages).toEqual([]);
      expect(result.errors.map((e) => [e.error.code, e.status])).toEqual([['HTTP_ERROR', 404]]);
      expect(result.rejected.map((r) => r.error.code)).toEqual(['INVALID_URL']);
      expect(result.ok).toBe(false);
    });
  });

  describe('resource management', () => {
    it('uses an isolated context on a provided browser and never closes it', async () => {
      const contextsBefore = browser.browserContexts().length;
      const pagesBefore = (await browser.pages()).length;

      const result = await capture(server.url('/'), { ...LOCAL, browser, output: outputDir });

      expect(result.ok).toBe(true);
      expect(browser.connected).toBe(true);
      expect(browser.browserContexts()).toHaveLength(contextsBefore);
      expect(await browser.pages()).toHaveLength(pagesBefore);
    });

    it('cleans up the context after failures on a provided browser', async () => {
      const contextsBefore = browser.browserContexts().length;
      const result = await capture(['http://127.0.0.1:1/', server.url('/')], {
        ...LOCAL,
        browser,
        output: outputDir,
      });
      expect(result.stats.failed).toBe(1);
      expect(browser.browserContexts()).toHaveLength(contextsBefore);
    });

    it('rejects with AbortError and cleans up when aborted mid-run', async () => {
      const contextsBefore = browser.browserContexts().length;
      const controller = new AbortController();

      const run = capture([server.url('/'), server.url('/about'), server.url('/contact')], {
        ...LOCAL,
        browser,
        output: outputDir,
        formats: ['png'],
        concurrency: 1,
        signal: controller.signal,
        onProgress: (event) => {
          if (event.type === 'screenshot' && event.index === 1) controller.abort();
        },
      });

      await expect(run).rejects.toMatchObject({ name: 'AbortError' });
      expect(browser.connected).toBe(true);
      expect(browser.browserContexts()).toHaveLength(contextsBefore);
      expect(listFiles(outputDir)).toEqual([
        `${hostDir(server.url('/'))}/index/desktop-1440-fullpage.png`,
      ]);

      // The partial run is still recorded.
      const [manifestFile] = listFiles(path.join(outputDir, '_manifests'));
      const manifest = JSON.parse(
        fs.readFileSync(path.join(outputDir, '_manifests', manifestFile!), 'utf8')
      );
      expect(manifest.status).toBe('aborted');
      expect(manifest.screenshots.map((s: { status: string }) => s.status)).toEqual([
        'success',
        'cancelled',
        'cancelled',
      ]);
    });

    it('rejects immediately when the signal is already aborted', async () => {
      await expect(
        capture(server.url('/'), { ...LOCAL, output: outputDir, signal: AbortSignal.abort() })
      ).rejects.toMatchObject({ name: 'AbortError' });
    });
  });
});

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import puppeteer, { type Browser } from 'puppeteer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { capture, type CaptureOptions, type ProgressEvent } from '../../src/index.js';
import { hostDir, listFiles } from '../helpers/files.js';
import { html, startServer, type TestServer } from '../helpers/server.js';

/**
 * Run-level behaviour: queue concurrency and ordering, retries, existing-file policies,
 * manifests, fail-fast and global limits.
 */
describe('capture runs (real Chromium + local server)', () => {
  let server: TestServer;
  let browser: Browser;
  let outputDir: string;
  /** `/flaky` drops connections until this time (Chromium may retry a dropped GET itself). */
  let flakyUntil = 0;
  /** `/unavailable` answers 503 until this time. */
  let unavailableUntil = 0;

  const options = (overrides: CaptureOptions = {}): CaptureOptions => ({
    network: { allowPrivateNetwork: true },
    viewports: ['mobile'],
    deviceScaleFactor: 1,
    formats: ['png'],
    delay: 0,
    autoScroll: false,
    waitForImages: false,
    browser,
    output: outputDir,
    ...overrides,
  });

  const readManifest = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

  beforeAll(async () => {
    server = await startServer({
      '/p1': { delay: 600, body: html('P1') },
      '/p2': { delay: 600, body: html('P2') },
      '/p3': { delay: 600, body: html('P3') },
      '/p4': { delay: 600, body: html('P4') },
      '/slow-first': { delay: 3000, body: html('Slow') },
      '/fast': html('Fast', '<p>text</p>'),
      '/data.json': { headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' },
      '/set-cookie': { headers: { 'Set-Cookie': 'session=1; Path=/' }, body: html('Cookie') },
      '/crawl-root': html('Root', '<a href="/crawl-slow">slow</a>'),
      '/crawl-slow': { delay: 20_000, body: html('Slow') },
      '/flaky': () => (Date.now() < flakyUntil ? { destroy: true } : { body: html('Recovered') }),
      '/down': { destroy: true },
      '/unavailable': () =>
        Date.now() < unavailableUntil
          ? { status: 503, body: html('Busy') }
          : { body: html('Available') },
      '/secret?token=abc123&page=2': html('Secret'),
    });
    browser = await puppeteer.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  beforeEach(() => {
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-run-'));
    server.resetStats();
    flakyUntil = 0;
  });

  afterEach(() => fs.rmSync(outputDir, { recursive: true, force: true }));

  describe('queue', () => {
    it('runs jobs with bounded concurrency (default 2)', async () => {
      const urls = ['/p1', '/p2', '/p3', '/p4'].map((p) => server.url(p));
      const result = await capture(urls, options());
      expect(result.ok).toBe(true);
      expect(server.maxInFlight).toBe(2);

      server.resetStats();
      await capture(urls, options({ concurrency: 1, existingFiles: 'overwrite' }));
      expect(server.maxInFlight).toBe(1);
    });

    it('keeps results in job order regardless of completion order', async () => {
      const events: ProgressEvent[] = [];
      const result = await capture([server.url('/slow-first'), server.url('/fast')], {
        // 3 workers: both slow jobs and the first fast job start together.
        ...options({ viewports: ['mobile', 'tablet'], concurrency: 3 }),
        onProgress: (event) => events.push(event),
      });
      expect(result.screenshots.map((s) => `${new URL(s.url).pathname}:${s.viewport}`)).toEqual([
        '/slow-first:mobile',
        '/slow-first:tablet',
        '/fast:mobile',
        '/fast:tablet',
      ]);
      const completion = events.flatMap((e) => (e.type === 'screenshot' ? [e.jobIndex] : []));
      expect(completion[0]).toBe(2); // the fast page finished first
      expect([...completion].sort()).toEqual([0, 1, 2, 3]);
      expect(result.files.map((f) => f.relativePath)).toEqual(
        result.screenshots.flatMap((s) => s.files.map((f) => f.relativePath))
      );
    });
  });

  describe('retries', () => {
    it('retries transient failures once with backoff', async () => {
      const events: ProgressEvent[] = [];
      flakyUntil = Date.now() + 1500;
      const result = await capture(server.url('/flaky'), {
        ...options({ retryDelay: 2000 }),
        onProgress: (event) => events.push(event),
      });
      const shot = result.screenshots[0];
      expect(shot?.status).toBe('success');
      expect(shot?.attempts).toBe(2);
      expect(result.stats.retries).toBe(1);
      const retry = events.find((e) => e.type === 'retry');
      expect(retry).toMatchObject({ type: 'retry', attempt: 1, delayMs: 2000 });
    });

    it('retries transient HTTP statuses (503) but never other client or server errors', async () => {
      unavailableUntil = Date.now() + 1500;
      const result = await capture(server.url('/unavailable'), options({ retryDelay: 2000 }));
      expect(result.screenshots[0]).toMatchObject({ status: 'success', attempts: 2 });

      const missing = await capture(server.url('/missing'), options({ retryDelay: 50 }));
      expect(missing.screenshots[0]).toMatchObject({
        status: 'failed',
        attempts: 1,
        error: { code: 'HTTP_ERROR', status: 404 },
      });
      expect(missing.stats.retries).toBe(0);
    });

    it('gives up after the configured retries and can disable them', async () => {
      const failing = await capture(server.url('/down'), options({ retries: 2, retryDelay: 100 }));
      expect(failing.screenshots[0]).toMatchObject({ status: 'failed', attempts: 3 });
      expect(failing.stats.retries).toBe(2);

      const once = await capture(server.url('/down'), options({ retries: 0 }));
      expect(once.screenshots[0]).toMatchObject({ status: 'failed', attempts: 1 });
    });

    it('never retries permanent failures', async () => {
      const result = await capture(server.url('/fast'), {
        ...options({ waitForSelector: '#missing', limits: { readyTimeout: 300 }, retryDelay: 50 }),
      });
      expect(result.screenshots[0]).toMatchObject({ status: 'failed', attempts: 1 });
      expect(result.stats.retries).toBe(0);

      const blocked = await capture(server.url('/fast'), {
        ...options(),
        network: { allowPrivateNetwork: false },
      });
      expect(blocked.rejected[0]?.error.code).toBe('BLOCKED_URL');
      expect(blocked.stats.retries).toBe(0);
    });
  });

  describe('existing files', () => {
    const fastFile = () =>
      path.join(outputDir, hostDir(server.url('/')), 'fast', 'mobile-420-fullpage.png');

    it('skip (default): nothing is captured again; manifests never overwrite each other', async () => {
      const first = await capture(server.url('/fast'), options());
      expect(first.screenshots[0]?.status).toBe('success');
      const before = fs.statSync(fastFile()).mtimeMs;

      server.resetStats();
      const second = await capture(server.url('/fast'), options());
      expect(second.ok).toBe(true);
      expect(second.screenshots[0]).toMatchObject({ status: 'skipped', attempts: 0 });
      expect(second.files[0]).toMatchObject({ status: 'skipped', reason: 'exists' });
      expect(second.stats).toMatchObject({ skipped: 1, filesSkipped: 1, filesWritten: 0 });
      expect(server.hits).not.toContain('/fast'); // no navigation at all
      expect(fs.statSync(fastFile()).mtimeMs).toBe(before);

      expect(second.manifestPath).not.toBe(first.manifestPath);
      expect(listFiles(path.join(outputDir, '_manifests'))).toHaveLength(2);
    });

    it('captures only the missing formats', async () => {
      await capture(server.url('/fast'), options({ formats: ['png'] }));
      const result = await capture(server.url('/fast'), options({ formats: ['png', 'webp'] }));
      expect(result.screenshots[0]?.status).toBe('success');
      expect(result.files.map((f) => [f.format, f.status])).toEqual([
        ['png', 'skipped'],
        ['webp', 'success'],
      ]);
    });

    it('error: reports FILE_EXISTS; overwrite: replaces atomically', async () => {
      await capture(server.url('/fast'), options());

      const conflict = await capture(server.url('/fast'), options({ existingFiles: 'error' }));
      expect(conflict.ok).toBe(false);
      expect(conflict.screenshots[0]).toMatchObject({ status: 'failed', attempts: 0 });
      expect(conflict.screenshots[0]?.ok === false && conflict.screenshots[0].error.code).toBe(
        'FILE_EXISTS'
      );

      fs.writeFileSync(fastFile(), 'stale');
      const replaced = await capture(server.url('/fast'), options({ existingFiles: 'overwrite' }));
      expect(replaced.screenshots[0]?.status).toBe('success');
      expect(fs.readFileSync(fastFile()).subarray(1, 4).toString()).toBe('PNG');
      expect(listFiles(path.dirname(fastFile()))).toEqual(['mobile-420-fullpage.png']);
    });

    it('skip only reuses files produced with the same capture settings', async () => {
      const webpFile = fastFile().replace(/\.png$/, '.webp');
      await capture(server.url('/fast'), options({ formats: ['png', 'webp'] }));

      // Different WebP quality: only the WebP file is stale.
      const quality = await capture(
        server.url('/fast'),
        options({ formats: ['png', 'webp'], quality: { webp: 50 } })
      );
      expect(quality.files.map((f) => [f.format, f.status])).toEqual([
        ['png', 'skipped'],
        ['webp', 'success'],
      ]);
      expect(quality.files[1]).toMatchObject({ replaced: true });
      expect(quality.stats).toMatchObject({ filesWritten: 1, filesSkipped: 1 });

      // Different rendering options: both files are captured again and replaced.
      const rendering = await capture(
        server.url('/fast'),
        options({ formats: ['png', 'webp'], quality: { webp: 50 }, hideSelectors: ['p'] })
      );
      expect(rendering.files.map((f) => f.status)).toEqual(['success', 'success']);

      // Same settings again: reused.
      const same = await capture(
        server.url('/fast'),
        options({ formats: ['png', 'webp'], quality: { webp: 50 }, hideSelectors: ['p'] })
      );
      expect(same.screenshots[0]?.status).toBe('skipped');

      // A file without a fingerprint (e.g. from an older version) is replaced.
      fs.writeFileSync(webpFile, 'not produced by this version');
      const legacy = await capture(
        server.url('/fast'),
        options({ formats: ['png', 'webp'], quality: { webp: 50 }, hideSelectors: ['p'] })
      );
      expect(legacy.files.map((f) => f.status)).toEqual(['skipped', 'success']);
      expect(listFiles(path.dirname(fastFile()))).toEqual([
        'mobile-420-fullpage.png',
        'mobile-420-fullpage.webp',
      ]);
    });
  });

  describe('page validation and isolation', () => {
    it('rejects non-HTML responses without retrying', async () => {
      const result = await capture(server.url('/data.json'), options({ retryDelay: 50 }));
      expect(result.screenshots[0]).toMatchObject({
        status: 'failed',
        attempts: 1,
        error: { code: 'UNSUPPORTED_CONTENT_TYPE' },
      });
      expect(listFiles(outputDir)).toEqual([]);
    });

    it('isolates every job by default and shares the session only when asked', async () => {
      const urls = [server.url('/set-cookie'), server.url('/fast')];
      await capture(urls, options({ concurrency: 1 }));
      const cookieOf = (p: string) => server.requests.find((r) => r.path === p)?.cookie;
      expect(cookieOf('/fast')).toBe('');

      server.resetStats();
      await capture(
        urls,
        options({ concurrency: 1, shareSession: true, existingFiles: 'overwrite' })
      );
      expect(cookieOf('/fast')).toBe('session=1');
    });
  });

  describe('manifest', () => {
    it('records effective settings, URLs, files and stats without sensitive data', async () => {
      const result = await capture(
        [server.url('/fast'), server.url('/secret?token=abc123&page=2')],
        options({
          formats: ['png', 'webp'],
          viewports: [{ name: 'retina', width: 500, height: 400, deviceScaleFactor: 2 }],
          launch: { args: ['--proxy-server=http://user:pa55@proxy:8080'] },
          browser: undefined,
        })
      );
      const manifest = readManifest(result.manifestPath!);
      const text = JSON.stringify(manifest);

      expect(manifest).toMatchObject({
        schemaVersion: 2,
        tool: { name: 'browser-capture' },
        runId: result.run.id,
        status: 'completed',
        stats: result.stats,
      });
      expect(Date.parse(manifest.finishedAt)).toBeGreaterThanOrEqual(
        Date.parse(manifest.startedAt)
      );
      expect(manifest.settings.run).toMatchObject({
        concurrency: 2,
        retries: 1,
        existingFiles: 'skip',
        browser: { headless: true, customExecutable: false, extraArgs: 1 },
      });
      expect(manifest.settings.targets[0]).toMatchObject({
        formats: ['png', 'webp'],
        fullPage: true,
      });

      const shot = manifest.screenshots[0];
      expect(shot).toMatchObject({
        url: server.url('/fast'),
        finalUrl: server.url('/fast'),
        viewport: { name: 'retina', width: 500, height: 400, deviceScaleFactor: 2 },
        status: 'success',
        attempts: 1,
        width: 1000,
        height: 800,
      });
      expect(shot.files.map((f: { path: string }) => f.path)).toEqual([
        `${hostDir(server.url('/'))}/fast/retina-500@2x-fullpage.png`,
        `${hostDir(server.url('/'))}/fast/retina-500@2x-fullpage.webp`,
      ]);
      expect(shot.files[0].bytes).toBe(
        fs.statSync(path.join(outputDir, ...shot.files[0].path.split('/'))).size
      );

      // Secrets are not serialized: query tokens redacted, browser arguments omitted.
      expect(text).not.toContain('abc123');
      expect(text).toContain('token=REDACTED');
      expect(text).toContain('page=2');
      expect(text).not.toContain('pa55');
      expect(text).not.toContain('proxy-server');
      // No absolute paths: everything is relative to the output root.
      expect(text).not.toContain(outputDir);
      expect(manifest.outputDir).toBeUndefined();
      expect(manifest.settings.run.shareSession).toBe(false);
      expect(shot.files[0]).toMatchObject({ status: 'success', replaced: false });
    });

    it('can be disabled', async () => {
      const result = await capture(server.url('/fast'), options({ manifest: false }));
      expect(result.manifestPath).toBeUndefined();
      expect(fs.existsSync(path.join(outputDir, '_manifests'))).toBe(false);
    });
  });

  describe('fail-fast and limits', () => {
    it('failFast stops the run after the first failure; the rest is cancelled', async () => {
      const result = await capture(
        [server.url('/down'), server.url('/p1'), server.url('/p2'), server.url('/p3')],
        options({ failFast: true, concurrency: 1, retries: 0 })
      );
      expect(result.run.stopReason).toBe('fail-fast');
      expect(result.ok).toBe(false);
      expect(result.screenshots.map((s) => s.status)).toEqual([
        'failed',
        'cancelled',
        'cancelled',
        'cancelled',
      ]);
      expect(result.stats).toMatchObject({ failed: 4, cancelled: 3, jobs: 4 });
      expect(server.hits).not.toContain('/p2');
      expect(readManifest(result.manifestPath!).status).toBe('fail-fast');
    });

    it('maxJobs limits the number of jobs with a warning', async () => {
      const result = await capture(
        [server.url('/fast'), server.url('/p1')],
        options({ viewports: ['mobile', 'tablet'], maxJobs: 3 })
      );
      expect(result.stats).toMatchObject({ jobs: 3, jobsDropped: 1, screenshots: 3 });
      expect(result.run.warnings.map((w) => w.code)).toEqual(['JOB_LIMIT']);
      expect(result.ok).toBe(true);
    });

    it('maxRunDuration cancels the remaining jobs and returns a consistent result', async () => {
      const contextsBefore = browser.browserContexts().length;
      const result = await capture(
        ['/p1', '/p2', '/p3', '/p4'].map((p) => server.url(p)),
        options({ concurrency: 1, maxRunDuration: 1000, delay: 400 })
      );
      expect(result.run.stopReason).toBe('max-run-duration');
      expect(result.screenshots).toHaveLength(4);
      expect(result.screenshots.at(-1)?.status).toBe('cancelled');
      expect(result.stats.cancelled).toBeGreaterThanOrEqual(2);
      const written = result.files.filter((f) => f.status === 'success').map((f) => f.relativePath);
      expect(listFiles(outputDir)).toEqual(written.sort());
      expect(browser.browserContexts()).toHaveLength(contextsBefore);
      expect(readManifest(result.manifestPath!).status).toBe('max-run-duration');
    });

    it('keeps the partial crawl of the target in progress when the run time runs out', async () => {
      const result = await capture(
        server.url('/crawl-root'),
        options({
          crawl: { enabled: true, strategy: 'links', crawlDelay: 0, respectRobotsTxt: false },
          maxRunDuration: 5000, // ample for the target even on a loaded machine
        })
      );
      expect(result.run.stopReason).toBe('max-run-duration');
      expect(result.crawl?.seeds[0]?.stopReason).toBe('interrupted');
      expect(result.crawl?.pages.map((p) => new URL(p.url).pathname)).toEqual(['/crawl-root']);
      expect(result.screenshots.map((s) => s.status)).toEqual(['cancelled']);
      expect(result.durationMs).toBeLessThan(15_000); // the slow page (20 s) was not waited for
      expect(readManifest(result.manifestPath!).crawl.pages).toHaveLength(1);
    });
  });
});

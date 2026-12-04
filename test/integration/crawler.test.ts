import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { gzipSync } from 'node:zlib';
import puppeteer, { type Browser } from 'puppeteer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capture, type CrawlOptions, type CrawlSettings, crawl } from '../../src/index.js';
import { html, type Route, startServer, type TestServer } from '../helpers/server.js';
import { removeTempDir } from '../helpers/files.js';

const links = (...hrefs: string[]) => hrefs.map((h) => `<a href="${h}">${h}</a>`).join(' ');
const pathsOf = (urls: string[]) => urls.map((u) => new URL(u).pathname + new URL(u).search);
const text = (body: string): Route => ({ headers: { 'Content-Type': 'text/plain' }, body });

describe('crawler (real Chromium + local servers)', () => {
  let browser: Browser;
  let site: TestServer;
  let other: TestServer;
  let mapped: TestServer;

  const options = (crawlSettings: CrawlSettings = {}, extra: CrawlOptions = {}): CrawlOptions => ({
    network: { allowPrivateNetwork: true },
    browser,
    crawl: { crawlDelay: 0, ...crawlSettings },
    ...extra,
  });

  beforeAll(async () => {
    browser = await puppeteer.launch({ headless: true });
    other = await startServer({ '/external': html('External'), '/x': html('Other X') });

    site = await startServer({
      '/': html(
        'Home',
        links(
          '/a',
          '/a#fragment',
          '/a?utm_source=newsletter',
          '/b',
          '/old',
          '/moved-away',
          '/missing',
          '/error',
          '/api/data',
          '/file.pdf',
          '/download',
          '/private/secret',
          '/blog',
          '/blogger',
          '/list?page=1',
          '/list?page=2',
          '/list?page=3',
          '/list?page=4',
          '/list?page=5',
          '/loop/a/loop/a/loop/a',
          other.url('/external'),
          'mailto:someone@example.com',
          'javascript:void(0)'
        )
      ),
      '/start': { status: 301, headers: { Location: '/' } },
      '/a': html('A', links('/a/deep')),
      '/a/deep': html('Deep', links('/a/deep/deeper')),
      '/a/deep/deeper': html('Deeper', links('/a/deep/deeper/deepest')),
      '/a/deep/deeper/deepest': html('Deepest'),
      '/b': html('B'),
      '/old': { status: 301, headers: { Location: '/a' } },
      '/moved-away': { status: 302, headers: { Location: other.url('/x') } },
      '/missing': { status: 404, body: html('Not found') },
      '/error': { status: 500, body: html('Server error') },
      '/api/data': { headers: { 'Content-Type': 'application/json' }, body: '{"ok":true}' },
      '/file.pdf': { headers: { 'Content-Type': 'application/pdf' }, body: '%PDF-1.4' },
      '/download': {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="x.bin"',
        },
        body: 'binary',
      },
      '/private/secret': html('Secret'),
      '/blog': html('Blog'),
      '/blogger': html('Blogger'),
      '/list?page=1': html('List 1'),
      '/list?page=2': html('List 2'),
      '/list?page=3': html('List 3'),
      '/list?page=4': html('List 4'),
      '/list?page=5': html('List 5'),
      '/loop/a/loop/a/loop/a': html('Loop'),
      '/robots.txt': text('User-agent: *\nDisallow: /private\n'),
    });

    const sitemapPages = (origin: string) =>
      `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>${origin}/s1</loc></url>
        <url><loc>${origin}/s1#again</loc></url>
        <url><loc>${origin}/s2</loc></url>
        <url><loc>${origin}/s-missing</loc></url>
        <url><loc>${origin}/report.pdf</loc></url>
        <url><loc>${other.url('/external')}</loc></url>
      </urlset>`;
    mapped = await startServer({
      '/': html('Mapped home', links('/s1', '/linked-only')),
      '/s1': html('S1'),
      '/s2': html('S2'),
      '/linked-only': html('Linked only'),
      // Sitemap discovery through robots.txt (absolute URL).
      '/robots.txt': (origin) => ({
        headers: { 'Content-Type': 'text/plain' },
        body: `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap-index.xml\n`,
      }),
      '/sitemap-index.xml': (origin) => ({
        headers: { 'Content-Type': 'application/xml' },
        body: `<sitemapindex><sitemap><loc>${origin}/sitemap-pages.xml.gz</loc></sitemap></sitemapindex>`,
      }),
      '/sitemap-pages.xml.gz': (origin) => ({
        headers: { 'Content-Type': 'application/gzip' },
        body: gzipSync(sitemapPages(origin)),
      }),
    });
  });

  afterAll(async () => {
    await browser?.close();
    await Promise.all([site?.close(), other?.close(), mapped?.close()]);
  });

  describe('links strategy', () => {
    it('crawls breadth-first and classifies every kind of URL', async () => {
      site.hits.length = 0;
      const result = await crawl(
        site.url('/'),
        options({ strategy: 'links', maxDepth: 3, maxQueryVariants: 3 })
      );
      const [summary] = result.seeds;

      expect(pathsOf(result.pages.map((p) => p.url))).toEqual([
        '/',
        '/a',
        '/b',
        '/blog',
        '/blogger',
        '/list?page=1',
        '/list?page=2',
        '/list?page=3',
        '/a/deep',
        '/a/deep/deeper',
      ]);
      // Unique pages; depth and discovery source recorded.
      expect(new Set(result.pages.map((p) => p.url)).size).toBe(result.pages.length);
      expect(result.pages[0]).toMatchObject({ source: 'seed', depth: 0, status: 200 });
      expect(result.pages.find((p) => p.url.endsWith('/a/deep/deeper'))).toMatchObject({
        source: 'link',
        depth: 3,
        foundOn: site.url('/a/deep'),
      });
      expect(result.pages.every((p) => p.contentType.startsWith('text/html'))).toBe(true);

      // 4xx/5xx are errors with their status.
      expect(result.errors.map((e) => [new URL(e.url).pathname, e.error.code, e.status])).toEqual([
        ['/missing', 'HTTP_ERROR', 404],
        ['/error', 'HTTP_ERROR', 500],
      ]);
      expect(result.ok).toBe(false);

      const skipped = Object.fromEntries(
        result.skipped.map((s) => [new URL(s.url).pathname + new URL(s.url).search, s])
      );
      expect(skipped['/old']).toMatchObject({
        reason: 'redirect-duplicate',
        finalUrl: site.url('/a'),
      });
      expect(skipped['/moved-away']).toMatchObject({
        reason: 'redirect-out-of-scope',
        finalUrl: other.url('/x'),
      });
      expect(skipped['/api/data']).toMatchObject({
        reason: 'non-html',
        detail: 'application/json',
      });
      expect(skipped['/file.pdf']).toMatchObject({ reason: 'non-html', detail: 'file extension' });
      expect(skipped['/download']).toMatchObject({ reason: 'non-html', detail: 'download' });
      expect(skipped['/private/secret']).toMatchObject({ reason: 'robots' });
      expect(skipped['/list?page=4']).toMatchObject({ reason: 'query-limit' });
      expect(skipped['/loop/a/loop/a/loop/a']).toMatchObject({ reason: 'trap' });

      expect(summary).toMatchObject({
        stopReason: 'completed',
        strategy: 'links',
        robots: 'found',
        sitemaps: [],
      });
      expect(summary?.stats.skipped).toMatchObject({
        'out-of-scope': 1,
        duplicate: expect.any(Number),
        invalid: 2,
      });
      expect(result.warnings).toEqual([]);

      // Each URL is navigated at most once; skipped URLs are never requested.
      expect(site.hits.filter((h) => h === '/b')).toHaveLength(1);
      expect(site.hits).not.toContain('/private/secret');
      expect(site.hits).not.toContain('/file.pdf');
      expect(site.hits).not.toContain('/list?page=4');
      expect(site.hits).not.toContain('/a/deep/deeper/deepest');
      expect(other.hits).not.toContain('/external');
      // robots.txt is fetched; sitemaps are not with the links strategy.
      expect(site.hits).toContain('/robots.txt');
      expect(site.hits).not.toContain('/sitemap.xml');
    });

    it('uses the target after redirects as the scope base', async () => {
      const result = await crawl(
        site.url('/start'),
        options({ strategy: 'links', maxDepth: 1, allowedPaths: ['/b'] })
      );
      expect(result.seeds[0]?.baseUrl).toBe(site.url('/'));
      expect(result.pages[0]).toMatchObject({
        url: site.url('/'),
        requestedUrl: site.url('/start'),
        source: 'seed',
      });
      expect(pathsOf(result.pages.map((p) => p.url))).toEqual(['/', '/b']);
    });

    it('honours maxDepth (0 = the target only)', async () => {
      const zero = await crawl(site.url('/'), options({ strategy: 'links', maxDepth: 0 }));
      expect(pathsOf(zero.pages.map((p) => p.url))).toEqual(['/']);
      const one = await crawl(
        site.url('/'),
        options({ strategy: 'links', maxDepth: 1, allowedPaths: ['/a'] })
      );
      expect(Math.max(...one.pages.map((p) => p.depth))).toBe(1);
      expect(one.pages.some((p) => p.url.endsWith('/a/deep'))).toBe(false);
    });

    it('stops at maxPages and at maxDuration with the corresponding reason', async () => {
      const pages = await crawl(site.url('/'), options({ strategy: 'links', maxPages: 3 }));
      expect(pages.pages).toHaveLength(3);
      expect(pages.seeds[0]?.stopReason).toBe('max-pages');

      const timed = await crawl(
        site.url('/'),
        options({ strategy: 'links', crawlDelay: 8000, maxDuration: 4000 })
      );
      expect(timed.seeds[0]?.stopReason).toBe('max-duration');
      expect(timed.pages).toHaveLength(1);
    });

    it('applies segment-aware and glob path filters', async () => {
      const allowed = await crawl(
        site.url('/'),
        options({ strategy: 'links', allowedPaths: ['/blog', '/list'] })
      );
      const paths = pathsOf(allowed.pages.map((p) => p.url));
      expect(paths).toContain('/blog');
      expect(paths).not.toContain('/blogger');
      expect(paths.filter((p) => p.startsWith('/list'))).toHaveLength(5);

      const excluded = await crawl(
        site.url('/'),
        options({ strategy: 'links', allowedPaths: ['/a', '/b'], excludedPaths: ['/a/**', '/b'] })
      );
      const excludedPaths = pathsOf(excluded.pages.map((p) => p.url));
      expect(excludedPaths).toEqual(['/', '/a']);
    });

    it('widens the scope only when asked', async () => {
      const result = await crawl(
        site.url('/'),
        options({
          strategy: 'links',
          maxDepth: 1,
          scope: 'hostname',
          allowedPaths: ['/external', '/moved-away'],
        })
      );
      // Same hostname (127.0.0.1), different port: in scope for "hostname", not for "origin".
      expect(result.pages.map((p) => [p.url, p.requestedUrl])).toEqual([
        [site.url('/'), site.url('/')],
        [other.url('/x'), site.url('/moved-away')],
        [other.url('/external'), other.url('/external')],
      ]);
      expect(result.skipped).toEqual([]);
    });
  });

  describe('robots.txt', () => {
    it('can be ignored explicitly', async () => {
      const result = await crawl(
        site.url('/'),
        options({
          strategy: 'links',
          maxDepth: 1,
          respectRobotsTxt: false,
          allowedPaths: ['/private'],
        })
      );
      expect(result.pages.some((p) => p.url.endsWith('/private/secret'))).toBe(true);
      expect(result.seeds[0]?.robots).toBe('disabled');
    });

    it('treats an unavailable robots.txt (5xx) as disallowing discovery', async () => {
      const server = await startServer({
        '/': html('Home', links('/a')),
        '/a': html('A'),
        '/robots.txt': { status: 503, body: 'down' },
      });
      try {
        const result = await crawl(server.url('/'), options({ strategy: 'links' }));
        expect(pathsOf(result.pages.map((p) => p.url))).toEqual(['/']);
        expect(result.seeds[0]?.robots).toBe('unavailable');
        expect(result.warnings.map((w) => w.code)).toEqual(['ROBOTS_UNAVAILABLE']);
        expect(result.skipped.map((s) => s.reason)).toEqual(['robots']);
      } finally {
        await server.close();
      }
    });

    it('applies Crawl-delay (bounded) between navigations', async () => {
      const server = await startServer({
        '/': html('Home', links('/a')),
        '/a': html('A'),
        '/robots.txt': text('User-agent: *\nCrawl-delay: 1\n'),
      });
      try {
        const startedAt = Date.now();
        const result = await crawl(server.url('/'), options({ strategy: 'links' }));
        expect(result.pages).toHaveLength(2);
        expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1000);
      } finally {
        await server.close();
      }
    });
  });

  describe('sitemaps', () => {
    const mappedOptions = (crawlSettings: CrawlSettings = {}) => options(crawlSettings);

    it('sitemap strategy: target + sitemap URLs (index + gzip), filtered and verified', async () => {
      mapped.hits.length = 0;
      other.hits.length = 0;
      const result = await crawl(mapped.url('/'), mappedOptions({ strategy: 'sitemap' }));

      expect(pathsOf(result.pages.map((p) => p.url))).toEqual(['/', '/s1', '/s2']);
      expect(result.pages.slice(1).every((p) => p.source === 'sitemap' && p.depth === 1)).toBe(
        true
      );
      expect(result.pages[1]?.foundOn).toBe(mapped.url('/sitemap-pages.xml.gz'));
      expect(result.seeds[0]?.sitemaps).toEqual([
        mapped.url('/sitemap-index.xml'),
        mapped.url('/sitemap-pages.xml.gz'),
      ]);
      expect(result.seeds[0]?.stats.sitemapUrls).toBe(6);
      // Sitemap URLs are verified: the missing one is an HTTP error.
      expect(result.errors.map((e) => [new URL(e.url).pathname, e.status])).toEqual([
        ['/s-missing', 404],
      ]);
      expect(result.skipped.map((s) => [new URL(s.url).pathname, s.reason])).toEqual([
        ['/report.pdf', 'non-html'],
      ]);
      // No link following with the sitemap strategy; out-of-origin sitemap entries are ignored.
      expect(mapped.hits).not.toContain('/linked-only');
      expect(other.hits).not.toContain('/external');
    });

    it('auto strategy: combines sitemap and link discovery without duplicates', async () => {
      const result = await crawl(mapped.url('/'), mappedOptions({ strategy: 'auto' }));
      const paths = pathsOf(result.pages.map((p) => p.url));
      expect(paths.sort()).toEqual(['/', '/linked-only', '/s1', '/s2']);
      expect(new Set(paths).size).toBe(paths.length);
      const sources = Object.fromEntries(
        result.pages.map((p) => [new URL(p.url).pathname, p.source])
      );
      expect(sources).toMatchObject({ '/': 'seed', '/linked-only': 'link', '/s2': 'sitemap' });
    });

    it('reads explicitly configured sitemaps', async () => {
      const result = await crawl(
        site.url('/'),
        options({ strategy: 'sitemap', sitemaps: [mapped.url('/sitemap-index.xml')] })
      );
      // Entries of another origin are out of scope for this target: only the target remains.
      expect(result.seeds[0]?.sitemaps).toHaveLength(2);
      expect(pathsOf(result.pages.map((p) => p.url))).toEqual(['/']);
      expect(result.seeds[0]?.stats.skipped).toMatchObject({ 'out-of-scope': 5, duplicate: 1 });
    });

    it('auto strategy: falls back to links when there is no sitemap', async () => {
      const result = await crawl(site.url('/'), options({ maxDepth: 1, allowedPaths: ['/b'] }));
      expect(result.seeds[0]?.strategy).toBe('auto');
      expect(result.warnings.map((w) => w.code)).toContain('SITEMAP_NOT_FOUND');
      expect(pathsOf(result.pages.map((p) => p.url))).toEqual(['/', '/b']);
    });

    it('maxDepth 0 excludes sitemap URLs too', async () => {
      const result = await crawl(
        mapped.url('/'),
        mappedOptions({ strategy: 'sitemap', maxDepth: 0 })
      );
      expect(pathsOf(result.pages.map((p) => p.url))).toEqual(['/']);
      expect(result.seeds[0]?.stats.skipped['max-depth']).toBe(5);
    });
  });

  describe('cancellation', () => {
    it('rejects with AbortError and cleans up the context', async () => {
      const contextsBefore = browser.browserContexts().length;
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 600);
      await expect(
        crawl(
          site.url('/'),
          options({ strategy: 'links', crawlDelay: 5000 }, { signal: controller.signal })
        )
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(browser.browserContexts()).toHaveLength(contextsBefore);
    });
  });

  describe('capture() with crawling', () => {
    it('captures only valid, unique pages', async () => {
      const output = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-crawl-capture-'));
      try {
        const result = await capture(site.url('/'), {
          network: { allowPrivateNetwork: true },
          browser,
          output,
          viewports: ['mobile'],
          formats: ['png'],
          delay: 0,
          autoScroll: false,
          crawl: {
            enabled: true,
            strategy: 'links',
            maxDepth: 1,
            crawlDelay: 0,
            allowedPaths: ['/a', '/b', '/missing', '/old', '/api', '/download', '/moved-away'],
          },
        });

        const captured = pathsOf(result.screenshots.map((s) => s.url));
        expect(captured).toEqual(pathsOf(result.crawl!.pages.map((p) => p.url)));
        expect(new Set(captured).size).toBe(captured.length);
        for (const invalid of [
          '/missing',
          '/error',
          '/api/data',
          '/old',
          '/moved-away',
          '/download',
        ]) {
          expect(captured).not.toContain(invalid);
        }
        expect(captured).toEqual(['/', '/a', '/b']);
        expect(result.crawl?.errors).toHaveLength(1);
        expect(result.ok).toBe(false); // crawl errors (404/500) are reported
        expect(result.stats.filesWritten).toBe(captured.length);
      } finally {
        removeTempDir(output);
      }
    });
  });
});

import { describe, expect, it } from 'vitest';
import { DEFAULT_TARGET_SETTINGS } from '../../src/config/defaults.js';
import { resolveTargetSettings } from '../../src/config/resolve.js';
import { parseConfig } from '../../src/config/schema.js';
import { Frontier } from '../../src/crawler/frontier.js';
import { parseRobotsTxt } from '../../src/crawler/robots.js';
import { discoverSitemaps, parseSitemap } from '../../src/crawler/sitemap.js';
import { ConfigError } from '../../src/errors.js';
import type { FetchResponse } from '../../src/security/http.js';

const u = (path: string) => new URL(path, 'https://example.com');

/**
 * Hostile-input tests assert a time limit, so they are built to be robust on slow machines:
 *
 * - The inputs are sized so that the regular-expression implementations these parsers replaced
 *   need 4 to 12 seconds (measured on a fast laptop; slower hosts only take longer), while the
 *   current ones need a few milliseconds. The limit sits far from both, so a loaded CI runner
 *   cannot fail a correct implementation and a regression cannot pass.
 * - The inputs are not larger than that: a regression must fail the test, not hang the run
 *   (synchronous code cannot be interrupted by the test timeout).
 * - A run over the limit is repeated once; a pause of the host (GC, a busy neighbour) does not
 *   repeat, a regression is slow every time.
 */
const HOSTILE_INPUT_LIMIT_MS = 1000;

function fastestRun(task: () => void): number {
  let fastest = Infinity;
  for (let attempt = 0; attempt < 2 && fastest >= HOSTILE_INPUT_LIMIT_MS; attempt++) {
    const started = performance.now();
    task();
    fastest = Math.min(fastest, performance.now() - started);
  }
  return fastest;
}

describe('parseRobotsTxt', () => {
  const robots = `
# comment
User-agent: *
Disallow: /private
Allow: /private/public
Disallow: /*.json$
Disallow: /search?
Crawl-delay: 2

User-agent: OtherBot
Disallow: /

Sitemap: https://example.com/sitemap-index.xml
Sitemap: /relative-is-ignored.xml
`;

  it('applies the * group with longest-match precedence', () => {
    const rules = parseRobotsTxt(robots, 'browser-capture');
    expect(rules.isAllowed(u('/'))).toBe(true);
    expect(rules.isAllowed(u('/private'))).toBe(false);
    expect(rules.isAllowed(u('/private/x'))).toBe(false);
    expect(rules.isAllowed(u('/private/public/x'))).toBe(true);
    expect(rules.isAllowed(u('/privateer'))).toBe(false); // robots rules are plain prefixes
  });

  it('supports * wildcards, $ anchors and queries', () => {
    const rules = parseRobotsTxt(robots, 'browser-capture');
    expect(rules.isAllowed(u('/data/x.json'))).toBe(false);
    expect(rules.isAllowed(u('/data/x.json?v=1'))).toBe(true);
    expect(rules.isAllowed(u('/search?q=x'))).toBe(false);
    expect(rules.isAllowed(u('/search'))).toBe(true);
  });

  it('reads Crawl-delay (ms) and absolute Sitemap lines', () => {
    const rules = parseRobotsTxt(robots, 'browser-capture');
    expect(rules.crawlDelay).toBe(2000);
    expect(rules.sitemaps).toEqual(['https://example.com/sitemap-index.xml']);
  });

  it('prefers a group naming our product token (case-insensitive)', () => {
    const rules = parseRobotsTxt(
      'User-agent: *\nDisallow: /\n\nUser-agent: Browser-Capture\nDisallow: /admin\n',
      'browser-capture'
    );
    expect(rules.isAllowed(u('/docs'))).toBe(true);
    expect(rules.isAllowed(u('/admin'))).toBe(false);
  });

  it('combines consecutive user-agent lines into one group', () => {
    const rules = parseRobotsTxt(
      'User-agent: a\nUser-agent: browser-capture\nDisallow: /x\n',
      'browser-capture'
    );
    expect(rules.isAllowed(u('/x'))).toBe(false);
  });

  it('allows ties to Allow, empty Disallow allows all and /robots.txt is always allowed', () => {
    expect(parseRobotsTxt('User-agent: *\nDisallow: /p\nAllow: /p\n', 't').isAllowed(u('/p'))).toBe(
      true
    );
    expect(parseRobotsTxt('User-agent: *\nDisallow:\n', 't').isAllowed(u('/x'))).toBe(true);
    expect(parseRobotsTxt('User-agent: *\nDisallow: /\n', 't').isAllowed(u('/robots.txt'))).toBe(
      true
    );
  });

  it('matches wildcard parts in order, with $ anchoring the end', () => {
    const rules = parseRobotsTxt('User-agent: *\nDisallow: /a*b*c$\nDisallow: /x*y\n', 't');
    expect(rules.isAllowed(u('/a-b-c'))).toBe(false);
    expect(rules.isAllowed(u('/abcbc'))).toBe(false);
    expect(rules.isAllowed(u('/a-c-b'))).toBe(true);
    expect(rules.isAllowed(u('/a-b-c-'))).toBe(true);
    expect(rules.isAllowed(u('/x/1/y/2'))).toBe(false);
    expect(rules.isAllowed(u('/y/x'))).toBe(true);
  });

  it('matches hostile wildcard rules without backtracking', () => {
    // As a regular expression, this rule needs about 7 s here (each extra `*` multiplies it).
    const rules = parseRobotsTxt(`User-agent: *\nDisallow: /${'a*'.repeat(10)}b\n`, 't');
    const path = u(`/${'a'.repeat(40)}`);
    let allowed: boolean | undefined;
    expect(fastestRun(() => (allowed = rules.isAllowed(path)))).toBeLessThan(
      HOSTILE_INPUT_LIMIT_MS
    );
    expect(allowed).toBe(true); // the rule needs a "b" that the path lacks
    expect(rules.isAllowed(u(`/${'a'.repeat(40)}b`))).toBe(false);
  });

  it('allows everything when there are no matching groups', () => {
    expect(parseRobotsTxt('User-agent: OtherBot\nDisallow: /\n', 't').isAllowed(u('/x'))).toBe(
      true
    );
  });
});

describe('parseSitemap', () => {
  it('reads urlset entries with entities, CDATA and namespace prefixes', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/a?x=1&amp;y=2</loc><lastmod>2026-01-01</lastmod></url>
  <url><loc><![CDATA[https://example.com/b]]></loc></url>
  <url><ns:loc>https://example.com/c</ns:loc></url>
</urlset>`;
    expect(parseSitemap(xml)).toEqual({
      kind: 'urlset',
      locs: ['https://example.com/a?x=1&y=2', 'https://example.com/b', 'https://example.com/c'],
    });
  });

  it('recognizes sitemap indexes', () => {
    const xml = `<sitemapindex><sitemap><loc>https://example.com/s1.xml.gz</loc></sitemap></sitemapindex>`;
    expect(parseSitemap(xml)).toEqual({ kind: 'index', locs: ['https://example.com/s1.xml.gz'] });
  });

  it('reads plain-text sitemaps and rejects other documents', () => {
    expect(parseSitemap('https://example.com/a\nhttps://example.com/b\n').locs).toHaveLength(2);
    expect(parseSitemap('<html><body>Not found</body></html>').kind).toBe('unknown');
  });

  it('does not expand XML entities from a DTD', () => {
    const xml = `<!DOCTYPE urlset [<!ENTITY x "https://evil.example/">]><urlset><url><loc>&x;page</loc></url></urlset>`;
    expect(parseSitemap(xml).locs).toEqual(['&x;page']);
  });

  it('parses documents with unclosed tags without quadratic cost', () => {
    // The single regular expression used before was quadratic here: about 4 s for the first
    // document and 12 s for the second (and hours at the 10 MB the fetcher allows).
    const unclosed = `<urlset>${'<loc>'.repeat(40_000)}`;
    const noEnd = `<urlset>${'<loc '.repeat(40_000)}`;
    const mixed = `<urlset><loc>https://e.com/a</loc>${'<loc>'.repeat(1000)}`;
    let locs: string[] = [];
    expect(
      fastestRun(() => {
        expect(parseSitemap(unclosed).locs).toEqual([]);
        expect(parseSitemap(noEnd).locs).toEqual([]);
        locs = parseSitemap(mixed).locs;
      })
    ).toBeLessThan(HOSTILE_INPUT_LIMIT_MS);
    expect(locs).toEqual(['https://e.com/a']);
  });

  it('stops at maxEntries', () => {
    const xml = `<urlset>${Array.from({ length: 10 }, (_, i) => `<url><loc>https://e.com/${i}</loc></url>`).join('')}</urlset>`;
    expect(parseSitemap(xml, 3).locs).toHaveLength(3);
  });
});

describe('discoverSitemaps', () => {
  const response = (url: string, body: string, status = 200): FetchResponse => ({
    url,
    status,
    contentType: 'application/xml',
    body: Buffer.from(body),
    redirects: [],
  });

  it('follows indexes, reports failures as warnings and stays quiet for a guessed 404', async () => {
    const files: Record<string, FetchResponse> = {
      'https://e.com/index.xml': response(
        'https://e.com/index.xml',
        '<sitemapindex><sitemap><loc>https://e.com/a.xml</loc></sitemap><sitemap><loc>https://e.com/broken.xml</loc></sitemap></sitemapindex>'
      ),
      'https://e.com/a.xml': response(
        'https://e.com/a.xml',
        '<urlset><url><loc>https://e.com/one</loc></url><url><loc>https://e.com/two</loc></url></urlset>'
      ),
      'https://e.com/broken.xml': response('https://e.com/broken.xml', 'oops', 500),
      'https://e.com/sitemap.xml': response('https://e.com/sitemap.xml', 'nf', 404),
    };
    const result = await discoverSitemaps(
      [{ url: 'https://e.com/index.xml' }, { url: 'https://e.com/sitemap.xml', guessed: true }],
      {
        seed: 'https://e.com/',
        deadline: Date.now() + 10_000,
        fetch: async (url) => files[url] ?? response(url, '', 404),
      }
    );
    expect(result.entries).toEqual([
      { url: 'https://e.com/one', sitemap: 'https://e.com/a.xml' },
      { url: 'https://e.com/two', sitemap: 'https://e.com/a.xml' },
    ]);
    expect(result.sitemaps).toEqual(['https://e.com/index.xml', 'https://e.com/a.xml']);
    expect(result.warnings.map((w) => [w.code, w.url])).toEqual([
      ['SITEMAP_ERROR', 'https://e.com/broken.xml'],
    ]);
  });

  it('bounds the number of sitemap files and ignores index cycles', async () => {
    let fetched = 0;
    const result = await discoverSitemaps([{ url: 'https://e.com/loop-0.xml' }], {
      seed: 'https://e.com/',
      deadline: Date.now() + 10_000,
      fetch: async (url) => {
        fetched++;
        const n = Number(url.match(/loop-(\d+)/)?.[1]);
        return response(
          url,
          `<sitemapindex><sitemap><loc>https://e.com/loop-${n + 1}.xml</loc></sitemap><sitemap><loc>https://e.com/loop-0.xml</loc></sitemap></sitemapindex>`
        );
      },
    });
    expect(fetched).toBeLessThanOrEqual(3); // index depth limit (2) + root
    expect(result.warnings.some((w) => w.code === 'SITEMAP_LIMIT')).toBe(true);
  });

  it('stops at the deadline and honours abort', async () => {
    const late = await discoverSitemaps([{ url: 'https://e.com/s.xml' }], {
      seed: 'https://e.com/',
      deadline: Date.now() - 1,
      fetch: async (url) => response(url, '<urlset></urlset>'),
    });
    expect(late.warnings.map((w) => w.code)).toEqual(['SITEMAP_LIMIT']);

    await expect(
      discoverSitemaps([{ url: 'https://e.com/s.xml' }], {
        seed: 'https://e.com/',
        deadline: Date.now() + 1000,
        signal: AbortSignal.abort(),
        fetch: async (url) => response(url, '<urlset></urlset>'),
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('Frontier', () => {
  const item = (url: string) => ({ url, depth: 1, source: 'link' as const });

  it('dequeues in FIFO order and deduplicates through markSeen', () => {
    const frontier = new Frontier(10, 10);
    for (const url of ['https://e.com/a', 'https://e.com/b']) {
      expect(frontier.markSeen(url)).toBe(true);
      frontier.enqueue(item(url), new URL(url));
    }
    expect(frontier.markSeen('https://e.com/a')).toBe(false);
    expect(frontier.next()?.url).toBe('https://e.com/a');
    expect(frontier.next()?.url).toBe('https://e.com/b');
    expect(frontier.next()).toBeUndefined();
    expect(frontier.size).toBe(0);
  });

  it('limits query variants per path', () => {
    const frontier = new Frontier(100, 2);
    const results = [1, 2, 3].map((n) => {
      const url = `https://e.com/list?page=${n}`;
      return frontier.enqueue(item(url), new URL(url));
    });
    expect(results).toEqual([undefined, undefined, 'query-limit']);
    expect(
      frontier.enqueue(item('https://e.com/list'), new URL('https://e.com/list'))
    ).toBeUndefined();
  });

  it('never queues more than its capacity', () => {
    const frontier = new Frontier(2, 10);
    const results = ['a', 'b', 'c'].map((p) =>
      frontier.enqueue(item(`https://e.com/${p}`), new URL(`https://e.com/${p}`))
    );
    expect(results).toEqual([undefined, undefined, 'queue-limit']);
    frontier.next();
    expect(frontier.enqueue(item('https://e.com/d'), new URL('https://e.com/d'))).toBe(
      'queue-limit'
    );
  });
});

describe('crawl settings', () => {
  const url = new URL('https://example.com/');

  it('uses the documented defaults', () => {
    expect(resolveTargetSettings(url).crawl).toEqual({
      enabled: false,
      strategy: 'auto',
      maxDepth: 3,
      maxPages: 50,
      maxDuration: 120_000,
      crawlDelay: 500,
      respectRobotsTxt: true,
      scope: 'origin',
      allowedPaths: [],
      excludedPaths: [],
      maxQueryVariants: 10,
      sitemaps: [],
    });
    expect(DEFAULT_TARGET_SETTINGS.crawl.enabled).toBe(false);
  });

  it('maps the deprecated "delay" to crawlDelay, with crawlDelay winning in the same layer', () => {
    expect(resolveTargetSettings(url, { config: { crawl: { delay: 0 } } }).crawl.crawlDelay).toBe(
      0
    );
    expect(
      resolveTargetSettings(url, { config: { crawl: { delay: 0, crawlDelay: 700 } } }).crawl
        .crawlDelay
    ).toBe(700);
    expect(
      resolveTargetSettings(url, {
        config: { crawl: { crawlDelay: 900 } },
        explicit: { crawl: { delay: 100 } },
      }).crawl.crawlDelay
    ).toBe(100);
  });

  it('keeps precedence for crawl options and preserves explicit false', () => {
    const crawl = resolveTargetSettings(url, {
      config: { crawl: { strategy: 'sitemap', maxPages: 10, respectRobotsTxt: true } },
      urlSettings: [{ crawl: { maxPages: 5 } }],
      explicit: { crawl: { respectRobotsTxt: false, scope: 'subdomains' } },
    }).crawl;
    expect(crawl).toMatchObject({
      strategy: 'sitemap',
      maxPages: 5,
      respectRobotsTxt: false,
      scope: 'subdomains',
    });
  });

  it.each<[string, unknown]>([
    ['unknown strategy', { crawl: { strategy: 'bfs' } }],
    ['zero maxPages', { crawl: { maxPages: 0 } }],
    ['tiny maxDuration', { crawl: { maxDuration: 10 } }],
    ['unknown scope', { crawl: { scope: 'world' } }],
    ['relative path pattern', { crawl: { excludedPaths: ['admin'] } }],
    ['non-http sitemap', { crawl: { sitemaps: ['ftp://e.com/s.xml'] } }],
    ['unknown key', { crawl: { followExternal: true } }],
  ])('rejects %s', (_label, input) => {
    expect(() => parseConfig(input)).toThrow(ConfigError);
  });
});

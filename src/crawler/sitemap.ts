import { CRAWL_LIMITS } from '../config/defaults.js';
import type { FetchResponse } from '../security/http.js';
import type { CrawlWarning } from './types.js';

/**
 * Sitemap parsing (XML urlset / sitemap index, plain-text lists; gzip is handled by the
 * fetcher) and bounded discovery. Parsing is regex-based on purpose: no XML entity
 * expansion, no external entities, no DTDs.
 */

export type SitemapKind = 'urlset' | 'index' | 'text' | 'unknown';

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code =
        entity[1]?.toLowerCase() === 'x'
          ? Number.parseInt(entity.slice(2), 16)
          : Number(entity.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

// Opening and closing tags are matched separately, and attributes cannot span a `<`, so
// extraction stays linear in the document size even for hostile input (no `</loc>`, no `>`).
const LOC_OPEN = /<(?:[\w-]+:)?loc\b[^<>]*>/gi;
const LOC_CLOSE = /<\/(?:[\w-]+:)?loc\s*>/gi;
const CDATA = /^<!\[CDATA\[([\s\S]*)\]\]>$/;

/** Contents of each `<loc>` element (namespace prefixes allowed), in document order. */
function* locValues(content: string): Generator<string> {
  const open = new RegExp(LOC_OPEN);
  const close = new RegExp(LOC_CLOSE);
  while (open.exec(content)) {
    close.lastIndex = open.lastIndex;
    const end = close.exec(content);
    if (!end) return; // no closing tag left: nothing more can be read
    const raw = content.slice(open.lastIndex, end.index).trim();
    yield CDATA.exec(raw)?.[1]?.trim() ?? raw;
    open.lastIndex = close.lastIndex;
  }
}

export function parseSitemap(
  text: string,
  maxEntries = Infinity
): { kind: SitemapKind; locs: string[] } {
  const content = text.replace(/^\uFEFF/, '');
  let kind: SitemapKind;
  if (/<(?:[\w-]+:)?sitemapindex[\s>]/i.test(content)) kind = 'index';
  else if (/<(?:[\w-]+:)?urlset[\s>]/i.test(content)) kind = 'urlset';
  else if (/^\s*https?:\/\//i.test(content)) kind = 'text';
  else return { kind: 'unknown', locs: [] };

  const locs: string[] = [];
  if (kind === 'text') {
    for (const line of content.split(/\r?\n/)) {
      if (locs.length >= maxEntries) break;
      const value = line.trim();
      if (/^https?:\/\//i.test(value)) locs.push(value);
    }
    return { kind, locs };
  }

  for (const loc of locValues(content)) {
    if (locs.length >= maxEntries) break;
    const value = decodeEntities(loc);
    if (value) locs.push(value);
  }
  return { kind, locs };
}

export interface SitemapEntry {
  url: string;
  /** Sitemap file that listed the URL. */
  sitemap: string;
}

export interface SitemapCandidate {
  url: string;
  /** Guessed location (e.g. `/sitemap.xml`): a 404 is expected and not reported. */
  guessed?: boolean;
}

export interface SitemapDiscoveryOptions {
  seed: string;
  fetch: (url: string) => Promise<FetchResponse>;
  signal?: AbortSignal;
  /** Absolute time (ms) after which discovery stops. */
  deadline: number;
}

export interface SitemapDiscovery {
  entries: SitemapEntry[];
  /** Sitemap files read successfully. */
  sitemaps: string[];
  warnings: CrawlWarning[];
}

/**
 * Reads sitemaps breadth-first, following sitemap indexes up to `maxSitemapIndexDepth`,
 * reading at most `maxSitemapFiles` files and `maxSitemapUrls` entries.
 * Individual failures become warnings; discovery continues.
 */
export async function discoverSitemaps(
  candidates: SitemapCandidate[],
  options: SitemapDiscoveryOptions
): Promise<SitemapDiscovery> {
  const queue = candidates.map((c) => ({ ...c, depth: 0 }));
  const seen = new Set<string>();
  const entries: SitemapEntry[] = [];
  const sitemaps: string[] = [];
  const warnings: CrawlWarning[] = [];
  const warn = (code: CrawlWarning['code'], message: string, url?: string) =>
    warnings.push({ code, message, seed: options.seed, url });

  let fetched = 0;
  let head = 0;
  let urlLimitHit = false;

  while (head < queue.length) {
    options.signal?.throwIfAborted();
    if (fetched >= CRAWL_LIMITS.maxSitemapFiles) {
      warn('SITEMAP_LIMIT', `Stopped after ${CRAWL_LIMITS.maxSitemapFiles} sitemap files`);
      break;
    }
    if (Date.now() >= options.deadline) {
      warn('SITEMAP_LIMIT', 'Sitemap discovery stopped: maxDuration reached');
      break;
    }

    const item = queue[head++]!;
    if (seen.has(item.url)) continue;
    seen.add(item.url);

    let response: FetchResponse;
    try {
      fetched++;
      response = await options.fetch(item.url);
    } catch (error) {
      options.signal?.throwIfAborted();
      warn('SITEMAP_ERROR', `Could not fetch sitemap: ${(error as Error).message}`, item.url);
      continue;
    }

    if (response.status !== 200) {
      const notFound = response.status === 404 || response.status === 410;
      if (!(item.guessed && notFound)) {
        warn('SITEMAP_ERROR', `Sitemap returned HTTP ${response.status}`, item.url);
      }
      continue;
    }

    const remaining = CRAWL_LIMITS.maxSitemapUrls - entries.length;
    const parsed = parseSitemap(response.body.toString('utf8'), remaining + 1);
    if (parsed.kind === 'unknown') {
      if (!item.guessed) warn('SITEMAP_ERROR', 'Not a sitemap (XML or text)', item.url);
      continue;
    }
    sitemaps.push(response.url);

    if (parsed.kind === 'index') {
      for (const loc of parsed.locs) {
        if (item.depth + 1 > CRAWL_LIMITS.maxSitemapIndexDepth) {
          warn(
            'SITEMAP_LIMIT',
            'Nested sitemap indexes beyond the depth limit were ignored',
            item.url
          );
          break;
        }
        queue.push({ url: loc, depth: item.depth + 1, guessed: false });
      }
      continue;
    }

    for (const loc of parsed.locs) {
      if (entries.length >= CRAWL_LIMITS.maxSitemapUrls) {
        urlLimitHit = true;
        break;
      }
      entries.push({ url: loc, sitemap: response.url });
    }
    if (urlLimitHit) {
      warn('SITEMAP_LIMIT', `Stopped after ${CRAWL_LIMITS.maxSitemapUrls} sitemap URLs`);
      break;
    }
  }

  return { entries, sitemaps, warnings };
}

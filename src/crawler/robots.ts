/**
 * robots.txt parsing and matching (RFC 9309).
 *
 * - Groups are selected by product token (case-insensitive); without a matching group,
 *   the `*` group applies. Rules of all matching groups are combined.
 * - The longest matching rule wins; on equal length, `allow` wins. `*` and a trailing `$`
 *   are supported. `/robots.txt` is always allowed.
 * - `Crawl-delay` (seconds) and `Sitemap` lines are read.
 */

interface Rule {
  allow: boolean;
  length: number;
  regex: RegExp;
}

interface Group {
  agents: string[];
  rules: Rule[];
  crawlDelay?: number;
}

export interface RobotsRules {
  isAllowed(url: URL): boolean;
  /** Crawl-delay of the selected group, in milliseconds. */
  crawlDelay?: number;
  /** Absolute sitemap URLs listed in the file. */
  sitemaps: string[];
}

function ruleRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const source = body
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}${anchored ? '$' : ''}`);
}

export const ALLOW_ALL: RobotsRules = Object.freeze({
  isAllowed: () => true,
  sitemaps: [],
});

export const DISALLOW_ALL: RobotsRules = Object.freeze({
  isAllowed: (url: URL) => url.pathname === '/robots.txt',
  sitemaps: [],
});

export function parseRobotsTxt(text: string, productToken: string): RobotsRules {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | undefined;
  let lastWasAgent = false;

  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;

    if (key === 'sitemap') {
      try {
        const url = new URL(value);
        if (url.protocol === 'http:' || url.protocol === 'https:') sitemaps.push(url.href);
      } catch {
        // Ignore relative or malformed sitemap URLs.
      }
    } else if (current && (key === 'allow' || key === 'disallow')) {
      // An empty Disallow allows everything: nothing to add.
      if (value) {
        current.rules.push({
          allow: key === 'allow',
          length: value.length,
          regex: ruleRegExp(value),
        });
      }
    } else if (current && key === 'crawl-delay') {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) current.crawlDelay = seconds * 1000;
    }
  }

  const token = productToken.toLowerCase();
  const specific = groups.filter((g) => g.agents.some((a) => a.split('/')[0] === token));
  const selected = specific.length > 0 ? specific : groups.filter((g) => g.agents.includes('*'));
  const rules = selected.flatMap((g) => g.rules);
  const delays = selected.map((g) => g.crawlDelay).filter((d): d is number => d !== undefined);

  return {
    sitemaps,
    crawlDelay: delays.length > 0 ? Math.max(...delays) : undefined,
    isAllowed(url: URL): boolean {
      if (url.pathname === '/robots.txt') return true;
      const target = url.pathname + url.search;
      let best: Rule | undefined;
      for (const rule of rules) {
        if (!rule.regex.test(target)) continue;
        if (!best || rule.length > best.length || (rule.length === best.length && rule.allow)) {
          best = rule;
        }
      }
      return best ? best.allow : true;
    },
  };
}

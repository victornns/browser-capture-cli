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
  /** Length of the rule as written (precedence). */
  length: number;
  /** Literal parts between `*` wildcards. */
  parts: string[];
  /** A trailing `$`: the path must end where the rule ends. */
  anchored: boolean;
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

function parseRule(allow: boolean, pattern: string): Rule {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  return { allow, length: pattern.length, parts: body.split('*'), anchored };
}

/**
 * Whether `path` matches a rule: the first part is a prefix, the others follow in order
 * (each `*` matches any run of characters). Taking the earliest occurrence of each part is
 * always optimal, so this needs no backtracking and stays linear for hostile patterns such
 * as `/a*a*a*a*b` (a regular expression would backtrack exponentially).
 */
function matchesRule(path: string, rule: Rule): boolean {
  const { parts, anchored } = rule;
  const first = parts[0]!;
  if (!path.startsWith(first)) return false;
  if (parts.length === 1) return !anchored || path.length === first.length;

  let position = first.length;
  for (let i = 1; i < parts.length - 1; i++) {
    const index = path.indexOf(parts[i]!, position);
    if (index === -1) return false;
    position = index + parts[i]!.length;
  }
  const last = parts.at(-1)!;
  if (!anchored) return path.indexOf(last, position) !== -1;
  // Anchored: the last part must end the path, after everything matched so far.
  return path.length - last.length >= position && path.endsWith(last);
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
      if (value) current.rules.push(parseRule(key === 'allow', value));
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
        if (!matchesRule(target, rule)) continue;
        if (!best || rule.length > best.length || (rule.length === best.length && rule.allow)) {
          best = rule;
        }
      }
      return best ? best.allow : true;
    },
  };
}

import { describe, expect, it } from 'vitest';
import {
  hasNonHtmlExtension,
  isHtmlContentType,
  isInScope,
  isLikelyTrap,
  matchesPathPattern,
  normalizeUrl,
  passesPathFilters,
} from '../../src/crawler/url.js';
import {
  FilenameRegistry,
  getFilenameFromUrl,
  screenshotStem,
} from '../../src/screenshot/filename.js';

describe('normalizeUrl', () => {
  it('removes the fragment', () => {
    expect(normalizeUrl('https://example.com/page#section')).toBe('https://example.com/page');
  });

  it('lowercases scheme and host and drops default ports', () => {
    expect(normalizeUrl('HTTPS://EXAMPLE.com:443/Path')).toBe('https://example.com/Path');
    expect(normalizeUrl('http://example.com:80/')).toBe('http://example.com/');
  });

  it('resolves dot segments', () => {
    expect(normalizeUrl('https://example.com/a/./b/../c')).toBe('https://example.com/a/c');
  });

  it('removes known tracking parameters and keeps the others in order', () => {
    expect(
      normalizeUrl('https://example.com/p?b=2&utm_source=x&UTM_Medium=y&a=1&gclid=z&fbclid=w')
    ).toBe('https://example.com/p?b=2&a=1');
  });

  it('removes an empty or tracking-only query', () => {
    expect(normalizeUrl('https://example.com/p?')).toBe('https://example.com/p');
    expect(normalizeUrl('https://example.com/p?utm_campaign=x')).toBe('https://example.com/p');
  });

  it('keeps semantically relevant differences', () => {
    // Trailing slash, parameter order and parameter values may change the resource.
    expect(normalizeUrl('https://example.com/about/')).toBe('https://example.com/about/');
    expect(normalizeUrl('https://example.com/about')).toBe('https://example.com/about');
    expect(normalizeUrl('https://example.com/p?y=2&x=1')).toBe('https://example.com/p?y=2&x=1');
    expect(normalizeUrl('https://example.com/list?page=2')).toBe('https://example.com/list?page=2');
    expect(normalizeUrl('https://example.com/p?ref=home')).toBe('https://example.com/p?ref=home');
  });

  it('is deterministic and idempotent', () => {
    const once = normalizeUrl('https://Example.com/a?utm_source=x&q=1#top');
    expect(normalizeUrl(once)).toBe(once);
  });

  it('returns invalid input unchanged', () => {
    expect(normalizeUrl('not a url')).toBe('not a url');
  });
});

describe('isInScope', () => {
  const base = new URL('https://example.com/start');

  it('origin: same scheme, host and port only (default)', () => {
    expect(isInScope(new URL('https://example.com/x'), base, 'origin')).toBe(true);
    expect(isInScope(new URL('http://example.com/x'), base, 'origin')).toBe(false);
    expect(isInScope(new URL('https://example.com:8443/x'), base, 'origin')).toBe(false);
    expect(isInScope(new URL('https://www.example.com/x'), base, 'origin')).toBe(false);
  });

  it('hostname: any scheme or port on the same host', () => {
    expect(isInScope(new URL('http://example.com:8080/x'), base, 'hostname')).toBe(true);
    expect(isInScope(new URL('https://www.example.com/x'), base, 'hostname')).toBe(false);
  });

  it('subdomains: the host and its subdomains, not look-alikes', () => {
    expect(isInScope(new URL('https://docs.example.com/x'), base, 'subdomains')).toBe(true);
    expect(isInScope(new URL('https://example.com/x'), base, 'subdomains')).toBe(true);
    expect(isInScope(new URL('https://badexample.com/x'), base, 'subdomains')).toBe(false);
    expect(isInScope(new URL('https://other.com/x'), base, 'subdomains')).toBe(false);
  });
});

describe('matchesPathPattern', () => {
  it('matches plain prefixes on segment boundaries', () => {
    expect(matchesPathPattern('/blog', '/blog')).toBe(true);
    expect(matchesPathPattern('/blog/', '/blog')).toBe(true);
    expect(matchesPathPattern('/blog/post', '/blog')).toBe(true);
    expect(matchesPathPattern('/blogger', '/blog')).toBe(false);
    expect(matchesPathPattern('/admin-panel', '/admin')).toBe(false);
    expect(matchesPathPattern('/blog/post', '/blog/')).toBe(true);
    expect(matchesPathPattern('/anything', '/')).toBe(true);
  });

  it('supports "*" within a segment and "**" across segments', () => {
    expect(matchesPathPattern('/docs/v1/intro', '/docs/*/intro')).toBe(true);
    expect(matchesPathPattern('/docs/v1/x/intro', '/docs/*/intro')).toBe(false);
    expect(matchesPathPattern('/docs/v1/x/intro', '/docs/**')).toBe(true);
    expect(matchesPathPattern('/files/report.pdf', '/files/*.pdf')).toBe(true);
    expect(matchesPathPattern('/files/report.pdf.html', '/files/*.pdf')).toBe(false);
  });

  it('treats regex characters literally', () => {
    expect(matchesPathPattern('/a+b', '/a+b')).toBe(true);
    expect(matchesPathPattern('/aab', '/a+b')).toBe(false);
    expect(matchesPathPattern('/v1.0/x', '/v1.0/*')).toBe(true);
    expect(matchesPathPattern('/v1x0/x', '/v1.0/*')).toBe(false);
  });
});

describe('passesPathFilters', () => {
  it('allows everything by default', () => {
    expect(passesPathFilters('/x', [], [])).toBe(true);
  });

  it('requires an allowed match and no excluded match', () => {
    expect(passesPathFilters('/docs/a', ['/docs'], [])).toBe(true);
    expect(passesPathFilters('/blog/a', ['/docs'], [])).toBe(false);
    expect(passesPathFilters('/docs/private/a', ['/docs'], ['/docs/private'])).toBe(false);
  });
});

describe('isLikelyTrap', () => {
  it('flags repeating segments, very deep paths and very long URLs', () => {
    expect(isLikelyTrap(new URL('https://e.com/a/b/a/b/a/b'))).toBe(true);
    expect(
      isLikelyTrap(
        new URL(
          `https://e.com/${'s/'.repeat(1)}${Array.from({ length: 30 }, (_, i) => `p${i}`).join('/')}`
        )
      )
    ).toBe(true);
    expect(isLikelyTrap(new URL(`https://e.com/?q=${'x'.repeat(3000)}`))).toBe(true);
  });

  it('accepts normal URLs', () => {
    expect(isLikelyTrap(new URL('https://e.com/docs/guide/install'))).toBe(false);
    expect(isLikelyTrap(new URL('https://e.com/a/a'))).toBe(false);
  });
});

describe('content checks', () => {
  it('recognizes non-HTML file extensions', () => {
    expect(hasNonHtmlExtension(new URL('https://e.com/file.PDF'))).toBe(true);
    expect(hasNonHtmlExtension(new URL('https://e.com/img/logo.svg?v=2'))).toBe(true);
    expect(hasNonHtmlExtension(new URL('https://e.com/page.html'))).toBe(false);
    expect(hasNonHtmlExtension(new URL('https://e.com/v1.2/docs'))).toBe(false);
    expect(hasNonHtmlExtension(new URL('https://e.com/.well-known'))).toBe(false);
  });

  it('accepts only HTML content types', () => {
    expect(isHtmlContentType('text/html; charset=utf-8')).toBe(true);
    expect(isHtmlContentType('application/xhtml+xml')).toBe(true);
    expect(isHtmlContentType('application/json')).toBe(false);
    expect(isHtmlContentType('')).toBe(false);
  });
});

describe('getFilenameFromUrl', () => {
  it('uses "index" for the root path', () => {
    expect(getFilenameFromUrl('https://example.com/', '.png')).toBe('index.png');
  });

  it('replaces slashes with dashes', () => {
    expect(getFilenameFromUrl('https://example.com/docs/getting-started', '.png')).toBe(
      'docs-getting-started.png'
    );
  });

  it('does not duplicate an extension already present', () => {
    expect(getFilenameFromUrl('https://example.com/logo.png', '.png')).toBe('logo.png');
  });

  it('works without an extension', () => {
    expect(getFilenameFromUrl('https://example.com/about')).toBe('about');
  });

  it('falls back to "unknown" for invalid URLs', () => {
    expect(getFilenameFromUrl('nope', '.png')).toBe('unknown.png');
  });

  it('ignores a trailing slash (same name as before URL normalization kept it)', () => {
    expect(getFilenameFromUrl('https://example.com/about/', '.png')).toBe('about.png');
  });
});

describe('screenshotStem', () => {
  it('appends the viewport to the path-based name (no extension)', () => {
    expect(screenshotStem('https://example.com/', 'desktop')).toBe('index-desktop');
    expect(screenshotStem('https://example.com/docs/intro', 'mobile')).toBe('docs-intro-mobile');
  });

  it('keeps the previous naming for paths ending in .png', () => {
    expect(screenshotStem('https://example.com/logo.png', 'desktop')).toBe('logo-desktop');
  });

  it('only strips the final extension', () => {
    expect(screenshotStem('https://example.com/a.png/b', 'desktop')).toBe('a.png-b-desktop');
  });
});

describe('FilenameRegistry', () => {
  it('returns the stem unchanged the first time', () => {
    expect(new FilenameRegistry().reserve('index-desktop')).toEqual({
      stem: 'index-desktop',
      collided: false,
    });
  });

  it('adds numeric suffixes on collisions, case-insensitively', () => {
    const registry = new FilenameRegistry();
    registry.reserve('index-desktop');
    expect(registry.reserve('index-desktop')).toEqual({ stem: 'index-desktop-2', collided: true });
    expect(registry.reserve('INDEX-desktop')).toEqual({ stem: 'INDEX-desktop-3', collided: true });
  });

  it('never hands out a stem that was reserved through a suffix', () => {
    const registry = new FilenameRegistry();
    registry.reserve('a');
    registry.reserve('a'); // -> a-2
    expect(registry.reserve('a-2')).toEqual({ stem: 'a-2-2', collided: true });
  });
});

import { describe, expect, it } from 'vitest';
import {
  isAllowedPath,
  isExcludedPath,
  isSameDomain,
  normalizeUrl,
} from '../../src/crawler/url.js';
import {
  FilenameRegistry,
  getFilenameFromUrl,
  screenshotStem,
} from '../../src/screenshot/filename.js';

describe('normalizeUrl', () => {
  it('removes a trailing slash from non-root paths', () => {
    expect(normalizeUrl('https://example.com/about/')).toBe('https://example.com/about');
  });

  it('keeps the root slash', () => {
    expect(normalizeUrl('https://example.com/')).toBe('https://example.com/');
    expect(normalizeUrl('https://example.com')).toBe('https://example.com/');
  });

  it('removes the hash fragment', () => {
    expect(normalizeUrl('https://example.com/page#section')).toBe('https://example.com/page');
  });

  it('keeps the query string', () => {
    expect(normalizeUrl('https://example.com/list?page=2')).toBe('https://example.com/list?page=2');
  });

  it('lowercases the host', () => {
    expect(normalizeUrl('https://EXAMPLE.com/Path')).toBe('https://example.com/Path');
  });

  it('returns invalid input unchanged', () => {
    expect(normalizeUrl('not a url')).toBe('not a url');
  });
});

describe('isSameDomain', () => {
  it('matches identical hostnames regardless of path or protocol', () => {
    expect(isSameDomain('https://example.com/a', 'http://example.com/b')).toBe(true);
  });

  it('rejects different hostnames, including subdomains', () => {
    expect(isSameDomain('https://example.com/', 'https://other.com/')).toBe(false);
    expect(isSameDomain('https://www.example.com/', 'https://example.com/')).toBe(false);
  });

  it('returns false for invalid URLs', () => {
    expect(isSameDomain('nope', 'https://example.com/')).toBe(false);
  });
});

describe('isAllowedPath', () => {
  it('allows everything when the list is empty', () => {
    expect(isAllowedPath('https://example.com/anything', [])).toBe(true);
  });

  it('allows paths that start with an allowed prefix', () => {
    expect(isAllowedPath('https://example.com/docs/intro', ['/docs'])).toBe(true);
  });

  it('rejects paths outside the allowed prefixes', () => {
    expect(isAllowedPath('https://example.com/blog/post', ['/docs'])).toBe(false);
  });

  it('returns false for invalid URLs', () => {
    expect(isAllowedPath('nope', ['/'])).toBe(false);
  });
});

describe('isExcludedPath', () => {
  it('excludes paths that start with an excluded prefix', () => {
    expect(isExcludedPath('https://example.com/admin/users', ['/admin'])).toBe(true);
  });

  it('does not exclude other paths', () => {
    expect(isExcludedPath('https://example.com/about', ['/admin', '/login'])).toBe(false);
  });

  it('excludes nothing when the list is empty', () => {
    expect(isExcludedPath('https://example.com/admin', [])).toBe(false);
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

import { describe, expect, it } from 'vitest';
import {
  captureBaseName,
  hostDirectory,
  OutputRegistry,
  pageDirectory,
  sanitizeSegment,
  urlHash,
} from '../../src/screenshot/naming.js';

const dir = (url: string) => pageDirectory(new URL(url)).join('/');
const variant = (overrides: Partial<Parameters<typeof captureBaseName>[0]> = {}) => ({
  viewport: { name: 'desktop', width: 1440, height: 900, deviceScaleFactor: 1 },
  fullPage: true,
  colorScheme: 'light' as const,
  ...overrides,
});

describe('pageDirectory', () => {
  it('uses host/path with "index" for the root page', () => {
    expect(dir('https://example.com/')).toBe('example.com/index');
    expect(dir('https://example.com/docs/getting-started')).toBe(
      'example.com/docs/getting-started'
    );
  });

  it('distinguishes protocol and port in the host directory', () => {
    expect(dir('http://example.com/')).toBe('http_example.com/index');
    expect(dir('https://example.com:8443/')).toBe('example.com_8443/index');
    expect(dir('http://127.0.0.1:3000/a')).toBe('http_127.0.0.1_3000/a');
    expect(dir('http://[::1]:8080/')).toBe('http_ipv6_--1_8080/index');
  });

  it('adds a stable hash when the URL is not represented exactly', () => {
    const hash = (url: string) => urlHash(new URL(url).href);
    expect(dir('https://example.com/list?page=2')).toBe(
      `example.com/list~${hash('https://example.com/list?page=2')}`
    );
    expect(dir('https://example.com/about/')).toBe(
      `example.com/about~${hash('https://example.com/about/')}`
    );
    expect(dir('https://example.com/About')).toMatch(/^example\.com\/about~[0-9a-f]{10}$/);
    expect(dir('https://example.com/caf%C3%A9')).toMatch(/^example\.com\/caf~[0-9a-f]{10}$/);
    expect(dir('https://example.com/?q=1')).toMatch(/^example\.com\/index~[0-9a-f]{10}$/);
  });

  it('keeps every variant distinct', () => {
    const urls = [
      'https://example.com/',
      'https://example.com/index',
      'http://example.com/',
      'https://example.com:8443/',
      'https://example.com/about',
      'https://example.com/about/',
      'https://example.com/About',
      'https://example.com/list?page=1',
      'https://example.com/list?page=2',
      'https://example.com/list?b=2&a=1',
      'https://example.com/list?a=1&b=2',
      'https://example.com/a%20b',
      'https://example.com/a-b',
    ];
    const dirs = urls.map(dir);
    expect(new Set(dirs.map((d) => d.toLowerCase())).size).toBe(urls.length);
  });

  it('is deterministic', () => {
    expect(dir('https://example.com/x?y=1')).toBe(dir('https://example.com/x?y=1'));
  });

  it('produces only safe, bounded segments', () => {
    const long = `https://example.com/${'a'.repeat(100)}/${Array.from({ length: 40 }, (_, i) => `segment-${i}`).join('/')}`;
    const segments = pageDirectory(new URL(long));
    expect(segments.join('/').length).toBeLessThanOrEqual(200);
    expect(segments.at(-1)).toMatch(/~[0-9a-f]{10}$/);
    for (const url of [
      long,
      'https://example.com/con/aux.txt',
      'https://example.com/..%2f..%2fetc/passwd',
      'https://example.com/a:b|c*d?e',
      'https://example.com/trailing.',
      'https://example.com/%00null',
    ]) {
      for (const segment of pageDirectory(new URL(url))) {
        expect(segment).not.toMatch(/[<>:"/\\|?*]|\p{Cc}/u);
        expect(segment).not.toMatch(/^\.{1,2}$/);
        expect(segment).not.toMatch(/[. ]$/);
        expect(segment.length).toBeLessThanOrEqual(80);
      }
    }
  });

  it('never clashes with output files or the manifests directory', () => {
    // A path segment that looks like an output file gets a "~".
    expect(dir('https://example.com/a/desktop-1440x900.png/b')).toContain('desktop-1440x900.png~');
    // Host directories never start with "_" (reserved for _manifests).
    expect(hostDirectory(new URL('https://_manifests/')).value.startsWith('_')).toBe(false);
  });
});

describe('sanitizeSegment', () => {
  it('reports whether the segment was kept exactly', () => {
    expect(sanitizeSegment('docs')).toEqual({ value: 'docs', exact: true });
    expect(sanitizeSegment('Docs')).toEqual({ value: 'docs', exact: false });
    expect(sanitizeSegment('con')).toEqual({ value: '_con', exact: false });
    expect(sanitizeSegment('...')).toEqual({ value: 'segment', exact: false });
  });
});

describe('captureBaseName', () => {
  it('follows <viewport>-<width>x<height> and encodes non-default capture modes', () => {
    expect(captureBaseName(variant())).toBe('desktop-1440x900');
    expect(
      captureBaseName(
        variant({ viewport: { name: 'Retina', width: 800, height: 600, deviceScaleFactor: 2 } })
      )
    ).toBe('retina-800x600@2x');
    expect(
      captureBaseName(
        variant({ viewport: { name: 'x', width: 800, height: 600, deviceScaleFactor: 1.5 } })
      )
    ).toBe('x-800x600@1.5x');
    expect(captureBaseName(variant({ fullPage: false }))).toBe('desktop-1440x900-viewport');
    expect(captureBaseName(variant({ colorScheme: 'dark' }))).toBe('desktop-1440x900-dark');
  });
});

describe('OutputRegistry', () => {
  it('plans one relative path per format', () => {
    const plan = new OutputRegistry().plan('https://example.com/docs', variant(), ['png', 'avif']);
    expect(plan).toEqual({
      directory: ['example.com', 'docs'],
      baseName: 'desktop-1440x900',
      files: {
        png: 'example.com/docs/desktop-1440x900.png',
        avif: 'example.com/docs/desktop-1440x900.avif',
      },
      collided: false,
    });
  });

  it('suffixes a duplicate plan instead of overwriting', () => {
    const registry = new OutputRegistry();
    registry.plan('https://example.com/', variant(), ['png']);
    const second = registry.plan('https://example.com/', variant(), ['png']);
    expect(second.baseName).toBe('desktop-1440x900-2');
    expect(second.collided).toBe(true);
  });
});

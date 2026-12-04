import { describe, expect, it } from 'vitest';
import {
  captureBaseName,
  convertBaseName,
  viewportForWidth,
  hostDirectory,
  OutputRegistry,
  pageDirectory,
  sanitizeSegment,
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

  it('preserves the route hierarchy without hash suffixes', () => {
    expect(dir('https://example.com/sobre')).toBe('example.com/sobre');
    expect(dir('https://example.com/sobre/')).toBe('example.com/sobre');
    expect(dir('https://example.com/list?page=2')).toBe('example.com/list');
    expect(dir('https://example.com/About')).toBe('example.com/about');
    expect(dir('https://example.com/caf%C3%A9')).toBe('example.com/caf');
    expect(dir('https://example.com/?q=1')).toBe('example.com/index');
    for (const url of ['https://example.com/x?y=1', 'https://example.com/' + 'a'.repeat(200)]) {
      expect(dir(url)).not.toContain('~');
    }
  });

  it('maps equivalent URLs to the same directory (collisions are resolved by the registry)', () => {
    expect(dir('https://example.com/about')).toBe(dir('https://example.com/about/'));
    expect(dir('https://example.com/about')).toBe(dir('https://example.com/About'));
    expect(dir('https://example.com/')).toBe(dir('https://example.com/index'));
  });

  it('is deterministic', () => {
    expect(dir('https://example.com/x?y=1')).toBe(dir('https://example.com/x?y=1'));
  });

  it('produces only safe, bounded segments', () => {
    const long = `https://example.com/${'a'.repeat(100)}/${Array.from({ length: 40 }, (_, i) => `segment-${i}`).join('/')}`;
    const segments = pageDirectory(new URL(long));
    expect(segments.join('/').length).toBeLessThanOrEqual(200);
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
    // A path segment that looks like an output file gets a trailing "_".
    expect(dir('https://example.com/a/desktop-1440x900.png/b')).toContain('desktop-1440x900.png_');
    // Host directories never start with "_" (reserved for _manifests).
    expect(hostDirectory(new URL('https://_manifests/')).startsWith('_')).toBe(false);
  });
});

describe('sanitizeSegment', () => {
  it('normalizes segments to safe names', () => {
    expect(sanitizeSegment('docs')).toBe('docs');
    expect(sanitizeSegment('Docs')).toBe('docs');
    expect(sanitizeSegment('con')).toBe('_con');
    expect(sanitizeSegment('...')).toBe('segment');
  });
});

describe('captureBaseName', () => {
  const retina = { name: 'desktop', width: 1440, height: 900, deviceScaleFactor: 2 };

  it('names full-page captures by width: their height is the page, unknown before capturing', () => {
    expect(captureBaseName(variant())).toBe('desktop-1440-fullpage');
    expect(
      captureBaseName(
        variant({ viewport: { name: 'Retina', width: 800, height: 600, deviceScaleFactor: 2 } })
      )
    ).toBe('retina-800@2x-fullpage');
    expect(
      captureBaseName(
        variant({ viewport: { name: 'x', width: 800, height: 600, deviceScaleFactor: 1.5 } })
      )
    ).toBe('x-800@1.5x-fullpage');
    expect(captureBaseName(variant({ colorScheme: 'dark' }))).toBe('desktop-1440-fullpage-dark');
  });

  it('names viewport-only captures by width and height: the image is exactly that size', () => {
    expect(captureBaseName(variant({ fullPage: false }))).toBe('desktop-1440x900-viewport');
    expect(captureBaseName(variant({ viewport: retina, fullPage: false }))).toBe(
      'desktop-1440x900@2x-viewport'
    );
    expect(captureBaseName(variant({ fullPage: false, colorScheme: 'dark' }))).toBe(
      'desktop-1440x900-viewport-dark'
    );
  });

  it('encodes the output scale only when the capture was downscaled', () => {
    expect(captureBaseName(variant({ viewport: retina }))).toBe('desktop-1440@2x-fullpage');
    expect(captureBaseName(variant({ viewport: { ...retina, outputScaleFactor: 2 } }))).toBe(
      'desktop-1440@2x-fullpage'
    );
    expect(captureBaseName(variant({ viewport: { ...retina, outputScaleFactor: 1 } }))).toBe(
      'desktop-1440@2x-out1x-fullpage'
    );
    expect(captureBaseName(variant({ viewport: { ...retina, outputScaleFactor: 1.5 } }))).toBe(
      'desktop-1440@2x-out1.5x-fullpage'
    );
    expect(
      captureBaseName(variant({ viewport: { ...retina, outputScaleFactor: 1 }, fullPage: false }))
    ).toBe('desktop-1440x900@2x-out1x-viewport');
  });

  it('does not depend on the viewport height of a full-page capture, only on its width', () => {
    const tall = { ...retina, height: 1200 };
    expect(captureBaseName(variant({ viewport: tall }))).toBe(
      captureBaseName(variant({ viewport: retina }))
    );
    // Viewport-only captures are as tall as the viewport, so there the height tells them apart.
    expect(captureBaseName(variant({ viewport: tall, fullPage: false }))).not.toBe(
      captureBaseName(variant({ viewport: retina, fullPage: false }))
    );
  });
});

describe('convertBaseName', () => {
  it('names images like captures, with the preset chosen from the physical width', () => {
    expect(convertBaseName('hero', 2880, 1800)).toBe('hero-desktop-1440x900@2x');
    expect(convertBaseName('hero', 840, 1864)).toBe('hero-mobile-420x932@2x');
    expect(convertBaseName('hero', 1500, 900)).toBe('hero-tablet-750x450@2x');
    expect(convertBaseName('hero', 100, 50)).toBe('hero-mobile-50x25@2x');
  });

  it('moves up to the next preset when the width exceeds one, capping at wide', () => {
    expect(
      [840, 841, 1640, 1641, 2880, 2881, 3840, 3841, 9000].map((w) => viewportForWidth(w).name)
    ).toEqual(['mobile', 'tablet', 'tablet', 'desktop', 'desktop', 'wide', 'wide', 'wide', 'wide']);
  });

  it('does not repeat the viewport and size of a source already named like a capture', () => {
    expect(convertBaseName('desktop-1440x900@2x', 2880, 1800)).toBe('desktop-1440x900@2x');
    // Exported at 1x: 1440 px are 1440 CSS px, not 720.
    expect(convertBaseName('desktop-1440x900@2x-out1x-dark', 1440, 900)).toBe(
      'desktop-1440x900-dark'
    );
    expect(convertBaseName('site-mobile-420x932@2x-viewport', 840, 932)).toBe(
      'site-mobile-420x466@2x-viewport'
    );
    expect(convertBaseName('desktopwide', 2880, 1800)).toBe('desktopwide-desktop-1440x900@2x');
  });

  it('recognizes full-page capture names, which have no height, and gives them the real one', () => {
    // 840×6852 px, e.g. the capture `mobile-420@2x-fullpage.png`: the height is known now.
    expect(convertBaseName('mobile-420@2x-fullpage', 840, 6852)).toBe('mobile-420x3426@2x');
    expect(convertBaseName('desktop-1440@2x-fullpage-dark', 2880, 1800)).toBe(
      'desktop-1440x900@2x-dark'
    );
    expect(convertBaseName('site-wide-1920@2x-out1x-fullpage', 1920, 3000)).toBe(
      'site-wide-1920x3000'
    );
  });

  it('keeps the -viewport marker, which already comes with the real height', () => {
    expect(convertBaseName('mobile-420x932@2x-viewport', 840, 1864)).toBe(
      'mobile-420x932@2x-viewport'
    );
  });
});

describe('convertBaseName with capture names', () => {
  it('keeps the scale a capture name states, and assumes 2x only for other images', () => {
    expect(convertBaseName('mobile-420@3x-fullpage', 1260, 3000)).toBe('mobile-420x1000@3x');
    expect(convertBaseName('mobile-420@3x-out1x-fullpage', 420, 6000)).toBe('mobile-420x6000');
    expect(convertBaseName('desktop-1440-fullpage', 1440, 4000)).toBe('desktop-1440x4000');
    expect(convertBaseName('desktop-1440x900', 1440, 900)).toBe('desktop-1440x900'); // earlier 1x name
    expect(convertBaseName('hero', 2880, 1800)).toBe('hero-desktop-1440x900@2x');
  });

  it('recognizes custom viewports, keeping their name as the prefix', () => {
    expect(convertBaseName('og-1200@2x-out1x-fullpage', 600, 3000)).toBe('og-tablet-600x3000');
    expect(convertBaseName('og-1200x630@2x-viewport', 2400, 1260)).toBe(
      'og-desktop-1200x630@2x-viewport'
    );
    expect(convertBaseName('a-1-800-fullpage-dark', 800, 900)).toBe('a-1-tablet-800x900-dark');
  });

  it('picks the preset from the CSS width at the given scale', () => {
    expect(viewportForWidth(840).name).toBe('mobile'); // 2x by default
    expect(viewportForWidth(800, 1).name).toBe('tablet');
    expect(viewportForWidth(840, 1).name).toBe('desktop');
    expect(viewportForWidth(1440, 1).name).toBe('desktop');
  });
});

describe('OutputRegistry', () => {
  it('plans one relative path per format', () => {
    const plan = new OutputRegistry().plan('https://example.com/docs', variant(), ['png', 'avif']);
    expect(plan).toEqual({
      directory: ['example.com', 'docs'],
      baseName: 'desktop-1440-fullpage',
      files: {
        png: 'example.com/docs/desktop-1440-fullpage.png',
        avif: 'example.com/docs/desktop-1440-fullpage.avif',
      },
      collided: false,
    });
  });

  it('suffixes a duplicate plan instead of overwriting', () => {
    const registry = new OutputRegistry();
    registry.plan('https://example.com/', variant(), ['png']);
    const second = registry.plan('https://example.com/', variant(), ['png']);
    expect(second.baseName).toBe('desktop-1440-fullpage-2');
    expect(second.collided).toBe(true);
  });

  it('gives colliding URLs distinct files in the same directory', () => {
    const registry = new OutputRegistry();
    const urls = [
      'https://example.com/about',
      'https://example.com/about/',
      'https://example.com/About?x=1',
    ];
    const plans = urls.map((url) => registry.plan(url, variant(), ['png', 'webp']));
    expect(plans.map((p) => p.files.png)).toEqual([
      'example.com/about/desktop-1440-fullpage.png',
      'example.com/about/desktop-1440-fullpage-2.png',
      'example.com/about/desktop-1440-fullpage-3.png',
    ]);
    expect(plans.map((p) => p.collided)).toEqual([false, true, true]);
  });

  it('compares paths case-insensitively and keeps different viewports apart', () => {
    const registry = new OutputRegistry();
    registry.plan('https://example.com/a', variant(), ['png']);
    const mobile = registry.plan(
      'https://example.com/a/',
      variant({ viewport: { name: 'mobile', width: 420, height: 932, deviceScaleFactor: 1 } }),
      ['png']
    );
    expect(mobile.collided).toBe(false);
  });
});

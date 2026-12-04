import { KnownDevices } from 'puppeteer';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TARGET_SETTINGS, VIEWPORTS } from '../../src/config/defaults.js';
import { resolveTargetSettings } from '../../src/config/resolve.js';
import { parseConfig } from '../../src/config/schema.js';
import type { ViewportInput } from '../../src/config/types.js';
import { maxCssHeight, resolveViewports } from '../../src/config/viewports.js';
import { ConfigError } from '../../src/errors.js';

const url = new URL('https://example.com/');
const limits = DEFAULT_TARGET_SETTINGS.limits;

describe('viewport presets', () => {
  it('defines mobile, tablet, desktop and wide (no 4k)', () => {
    expect(
      Object.values(VIEWPORTS).map((v) => [v.name, v.width, v.height, v.deviceScaleFactor])
    ).toEqual([
      ['mobile', 420, 932, 2],
      ['tablet', 768, 1024, 2],
      ['desktop', 1440, 900, 2],
      ['wide', 1920, 1080, 2],
    ]);
    expect(Object.keys(VIEWPORTS)).not.toContain('4k');
  });

  it('are responsive viewports, not device emulation', () => {
    for (const viewport of Object.values(VIEWPORTS)) {
      expect(viewport).toMatchObject({ emulation: 'responsive', isMobile: false, hasTouch: false });
      expect(viewport.userAgent).toBeUndefined();
    }
  });

  it('captures all four presets by default', () => {
    expect(resolveTargetSettings(url).viewports).toEqual(
      Object.values(VIEWPORTS).map((v) => ({ ...v, outputScaleFactor: 2 }))
    );
  });

  it('returns copies that do not share references with the presets', () => {
    const [mobile] = resolveViewports(['mobile'], limits);
    expect(mobile).toEqual({ ...VIEWPORTS.mobile, outputScaleFactor: 2 });
    expect(mobile).not.toBe(VIEWPORTS.mobile);
  });

  it('rejects the removed 4k preset', () => {
    expect(() => parseConfig({ viewports: ['4k'] })).toThrow(ConfigError);
  });
});

describe('custom viewports', () => {
  it('default deviceScaleFactor to 1 and keep explicit scales', () => {
    const [a, b] = resolveViewports(
      [
        { name: 'og', width: 1200, height: 630 },
        { name: 'retina', width: 800, height: 600, deviceScaleFactor: 2 },
      ],
      limits
    );
    expect(a).toEqual({
      name: 'og',
      width: 1200,
      height: 630,
      deviceScaleFactor: 1,
      outputScaleFactor: 1,
      emulation: 'responsive',
      isMobile: false,
      hasTouch: false,
    });
    expect(b?.deviceScaleFactor).toBe(2);
  });

  it('can be mixed with presets and overridden by explicit options', () => {
    const settings = resolveTargetSettings(url, {
      config: { viewports: ['mobile', { name: 'og', width: 1200, height: 630 }] },
      explicit: { viewports: [{ name: 'square', width: 1000, height: 1000 }] },
    });
    expect(settings.viewports.map((v) => v.name)).toEqual(['square']);
  });

  it.each<[string, unknown]>([
    ['too small', { name: 'x', width: 50, height: 600 }],
    ['too large', { name: 'x', width: 8000, height: 600 }],
    ['non-integer size', { name: 'x', width: 800.5, height: 600 }],
    ['scale too high', { name: 'x', width: 800, height: 600, deviceScaleFactor: 5 }],
    ['scale too low', { name: 'x', width: 800, height: 600, deviceScaleFactor: 0.25 }],
    ['unsafe name', { name: '../x', width: 800, height: 600 }],
    ['name with spaces', { name: 'my viewport', width: 800, height: 600 }],
    ['unknown key', { name: 'x', width: 800, height: 600, scale: 2 }],
  ])('rejects %s', (_label, viewport) => {
    expect(() => parseConfig({ viewports: [viewport] })).toThrow(ConfigError);
  });

  it('rejects duplicate names (case-insensitive), including presets', () => {
    expect(() =>
      parseConfig({ viewports: ['desktop', { name: 'Desktop', width: 800, height: 600 }] })
    ).toThrow(/Duplicate viewport name/);
    expect(() =>
      resolveViewports(
        [
          { name: 'a', width: 800, height: 600 },
          { name: 'A', width: 900, height: 600 },
        ],
        limits
      )
    ).toThrow(ConfigError);
  });

  it('limits the number of viewports', () => {
    const many: ViewportInput[] = Array.from({ length: 17 }, (_, i) => ({
      name: `v${i}`,
      width: 800,
      height: 600,
    }));
    expect(() => parseConfig({ viewports: many })).toThrow(ConfigError);
  });

  it('rejects viewports whose physical size exceeds the limits', () => {
    // 7680 × 3 = 23040 physical pixels wide: beyond what WebP/AVIF can encode.
    expect(() =>
      resolveTargetSettings(url, {
        explicit: { viewports: [{ name: 'huge', width: 7680, height: 600, deviceScaleFactor: 3 }] },
      })
    ).toThrow(/maximum is 16383/);

    expect(() =>
      resolveTargetSettings(url, {
        explicit: {
          viewports: [{ name: 'big', width: 4000, height: 4000, deviceScaleFactor: 2 }],
          limits: { maxPixels: 10_000_000 },
        },
      })
    ).toThrow(/limits\.maxPixels/);
  });
});

describe('capture and output scale', () => {
  const resolve = (explicit: Parameters<typeof resolveTargetSettings>[1]) =>
    resolveTargetSettings(url, explicit).viewports;

  it('applies the global deviceScaleFactor to presets and custom viewports without a scale', () => {
    const viewports = resolve({
      explicit: {
        deviceScaleFactor: 1.5,
        viewports: [
          'desktop',
          { name: 'og', width: 1200, height: 630 },
          { name: 'own', width: 800, height: 600, deviceScaleFactor: 3 },
          { name: 'iphone', device: 'iPhone 15 Pro' },
        ],
      },
    });
    expect(viewports.map((v) => [v.name, v.deviceScaleFactor, v.outputScaleFactor])).toEqual([
      ['desktop', 1.5, 1.5],
      ['og', 1.5, 1.5],
      ['own', 3, 3],
      ['iphone', 3, 3],
    ]);
  });

  it('keeps the capture resolution by default and accepts a lower output scale', () => {
    expect(resolve({}).map((v) => v.outputScaleFactor)).toEqual([2, 2, 2, 2]);
    const [desktop] = resolve({ explicit: { viewports: ['desktop'], outputScaleFactor: 1 } });
    expect(desktop).toMatchObject({ deviceScaleFactor: 2, outputScaleFactor: 1 });
  });

  it('follows the configuration precedence (explicit > URL > domain > global)', () => {
    const config = {
      deviceScaleFactor: 1,
      outputScaleFactor: 1,
      domains: { 'example.com': { deviceScaleFactor: 3 } },
    };
    expect(resolve({ config })[0]).toMatchObject({ deviceScaleFactor: 3, outputScaleFactor: 1 });
    expect(
      resolve({
        config,
        urlSettings: [{ outputScaleFactor: 2 }],
        explicit: { deviceScaleFactor: 4 },
      })[0]
    ).toMatchObject({ deviceScaleFactor: 4, outputScaleFactor: 2 });
  });

  it('rejects upscaling and out-of-range scales', () => {
    expect(() => resolve({ explicit: { outputScaleFactor: 3 } })).toThrow(
      /upscaling is not supported/
    );
    expect(() =>
      resolve({
        explicit: { viewports: [{ name: 'og', width: 1200, height: 630 }], outputScaleFactor: 2 },
      })
    ).toThrow(ConfigError);
    for (const bad of [
      { deviceScaleFactor: 0.25 },
      { deviceScaleFactor: 5 },
      { outputScaleFactor: 0.1 },
    ]) {
      expect(() => parseConfig(bad)).toThrow(ConfigError);
    }
  });
});

describe('device emulation', () => {
  it('uses the Puppeteer device descriptor', () => {
    const [iphone] = resolveViewports([{ name: 'iphone', device: 'iPhone 15 Pro' }], limits);
    const descriptor = KnownDevices['iPhone 15 Pro'];
    expect(iphone).toEqual({
      name: 'iphone',
      width: descriptor.viewport.width,
      height: descriptor.viewport.height,
      deviceScaleFactor: descriptor.viewport.deviceScaleFactor,
      outputScaleFactor: descriptor.viewport.deviceScaleFactor,
      emulation: 'device',
      isMobile: true,
      hasTouch: true,
      device: 'iPhone 15 Pro',
      userAgent: descriptor.userAgent,
    });
  });

  it('rejects unknown devices', () => {
    expect(() => parseConfig({ viewports: [{ name: 'x', device: 'Nokia 3310' }] })).toThrow(
      /Unknown device/
    );
  });
});

describe('maxCssHeight', () => {
  it('is bounded by maxHeight in physical pixels', () => {
    // 2880 × 32768 = 94.4 M physical pixels: within maxPixels (100 M).
    expect(maxCssHeight(VIEWPORTS.desktop, limits)).toBe(16_384);
    expect(maxCssHeight({ ...VIEWPORTS.desktop, deviceScaleFactor: 1 }, limits)).toBe(32_768);
  });

  it('is bounded by maxPixels for wide viewports', () => {
    expect(
      maxCssHeight(VIEWPORTS.wide, { ...limits, maxHeight: 65_535, maxPixels: 19_200_000 })
    ).toBe(2_500);
    // Default limits: 3840 px wide at scale 2 → 26041 physical rows.
    expect(maxCssHeight(VIEWPORTS.wide, limits)).toBe(13_020);
  });
});

describe('capture options resolution', () => {
  it('uses the documented defaults', () => {
    const s = resolveTargetSettings(url);
    expect({
      formats: s.formats,
      quality: s.quality,
      fullPage: s.fullPage,
      autoScroll: s.autoScroll,
      waitForFonts: s.waitForFonts,
      waitForImages: s.waitForImages,
      delay: s.delay,
      waitForSelector: s.waitForSelector,
      hideSelectors: s.hideSelectors,
      removeSelectors: s.removeSelectors,
      animations: s.animations,
      colorScheme: s.colorScheme,
      limits: s.limits,
      userAgent: s.userAgent,
    }).toEqual({
      formats: ['png', 'webp'],
      quality: { webp: 'lossless', avif: 80, jpeg: 90 },
      fullPage: true,
      autoScroll: true,
      waitForFonts: true,
      waitForImages: true,
      delay: 500,
      waitForSelector: undefined,
      hideSelectors: [],
      removeSelectors: [],
      animations: 'allow',
      colorScheme: 'light',
      limits: {
        maxHeight: 32_768,
        maxPixels: 100_000_000,
        scrollTimeout: 15_000,
        readyTimeout: 10_000,
      },
      userAgent: undefined,
    });
  });

  it('merges quality per format and preserves falsy values', () => {
    const s = resolveTargetSettings(url, {
      config: { quality: { avif: 60 }, delay: 1000, fullPage: true },
      explicit: { quality: { webp: 50 }, delay: 0, fullPage: false, autoScroll: false },
    });
    expect(s.quality).toEqual({ webp: 50, avif: 60, jpeg: 90 });
    expect(s.delay).toBe(0);
    expect(s.fullPage).toBe(false);
    expect(s.autoScroll).toBe(false);
  });

  it('accepts lossless and lossy WebP quality', () => {
    expect(
      resolveTargetSettings(url, { explicit: { quality: { webp: 'lossless' } } }).quality.webp
    ).toBe('lossless');
    expect(resolveTargetSettings(url, { explicit: { quality: { webp: 75 } } }).quality.webp).toBe(
      75
    );
  });

  it('replaces selector arrays and applies domain-level capture settings', () => {
    const s = resolveTargetSettings(url, {
      config: {
        hideSelectors: ['.a', '.b'],
        domains: { 'example.com': { formats: ['webp'], colorScheme: 'dark' } },
      },
      urlSettings: [{ hideSelectors: ['.c'] }],
    });
    expect(s.hideSelectors).toEqual(['.c']);
    expect(s.formats).toEqual(['webp']);
    expect(s.colorScheme).toBe('dark');
  });

  it.each<[string, unknown]>([
    ['gif format', { formats: ['gif'] }],
    ['duplicate formats', { formats: ['png', 'png'] }],
    ['empty formats', { formats: [] }],
    ['quality 0', { quality: { webp: 0 } }],
    ['webp quality string', { quality: { webp: 'high' } }],
    ['quality 101', { quality: { avif: 101 } }],
    ['png quality', { quality: { png: 90 } }],
    ['negative delay', { delay: -1 }],
    ['unknown animation mode', { animations: 'pause' }],
    ['unknown color scheme', { colorScheme: 'sepia' }],
    ['empty selector', { waitForSelector: '  ' }],
    ['tiny maxPixels', { limits: { maxPixels: 10 } }],
  ])('rejects %s', (_label, input) => {
    expect(() => parseConfig(input)).toThrow(ConfigError);
  });
});

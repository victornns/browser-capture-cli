import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RUN_SETTINGS, DEFAULT_TARGET_SETTINGS } from '../../src/config/defaults.js';
import { loadConfig } from '../../src/config/load.js';
import {
  mergeSettings,
  mergeTargetSettings,
  resolveRunSettings,
  resolveTargetSettings,
} from '../../src/config/resolve.js';
import { defineConfig, parseConfig } from '../../src/config/schema.js';
import type { BrowserCaptureConfig } from '../../src/config/types.js';
import { ConfigError, InputError } from '../../src/errors.js';
import { parseUrlList, readUrlFile } from '../../src/input/url-file.js';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe('mergeSettings', () => {
  it('replaces arrays instead of concatenating them', () => {
    const result = mergeSettings({ list: ['a', 'b'] }, { list: ['c'] });
    expect(result.list).toEqual(['c']);
  });

  it('preserves valid falsy values and ignores undefined', () => {
    const result = mergeSettings(
      { enabled: true, depth: 2, name: 'x', keep: 'yes' },
      { enabled: false, depth: 0, name: '', keep: undefined }
    );
    expect(result).toEqual({ enabled: false, depth: 0, name: '', keep: 'yes' });
  });

  it('merges nested objects', () => {
    const result = mergeSettings(
      { crawl: { enabled: false, maxDepth: 2 } },
      { crawl: { maxDepth: 5 } }
    );
    expect(result).toEqual({ crawl: { enabled: false, maxDepth: 5 } });
  });

  it('never mutates its inputs and shares no references with them', () => {
    const base = deepFreeze({ crawl: { paths: ['/a'] }, viewports: ['desktop'] });
    const layer = deepFreeze({ crawl: { paths: ['/b'] } });
    const result = mergeSettings<{ crawl: { paths: string[] }; viewports: string[] }>(base, layer);

    expect(result).toEqual({ crawl: { paths: ['/b'] }, viewports: ['desktop'] });
    expect(result.viewports).not.toBe(base.viewports);
    expect(result.crawl.paths).not.toBe(layer.crawl.paths);
    result.viewports.push('mobile');
    expect(base.viewports).toEqual(['desktop']);
  });
});

describe('resolveTargetSettings', () => {
  const url = new URL('https://www.example.com/page');
  const names = (settings: { viewports: Array<{ name: string }> }) =>
    settings.viewports.map((viewport) => viewport.name);

  it('uses internal defaults with crawling and private networks disabled', () => {
    expect(mergeTargetSettings(url)).toEqual(DEFAULT_TARGET_SETTINGS);
    expect(mergeTargetSettings(url)).not.toBe(DEFAULT_TARGET_SETTINGS);
    const settings = resolveTargetSettings(url);
    expect(settings.crawl.enabled).toBe(false);
    expect(settings.network.allowPrivateNetwork).toBe(false);
    expect(names(settings)).toEqual(['mobile', 'tablet', 'desktop', 'wide']);
  });

  it('applies precedence: explicit > per-URL > domain > global > defaults', () => {
    const config: BrowserCaptureConfig = {
      viewports: ['mobile'],
      timeout: 1000,
      navigationTimeout: 2000,
      userAgent: 'global',
      domains: {
        'WWW.Example.com': { timeout: 1100, navigationTimeout: 2100, userAgent: 'domain' },
      },
    };
    const settings = resolveTargetSettings(url, {
      config,
      urlSettings: [{ navigationTimeout: 2200, userAgent: 'url' }],
      explicit: { userAgent: 'explicit' },
    });

    expect(names(settings)).toEqual(['mobile']); // global
    expect(settings.timeout).toBe(1100); // domain
    expect(settings.navigationTimeout).toBe(2200); // per-URL
    expect(settings.userAgent).toBe('explicit'); // explicit
    expect(settings.crawl.maxDepth).toBe(DEFAULT_TARGET_SETTINGS.crawl.maxDepth); // default
  });

  it('applies later per-URL layers over earlier ones', () => {
    const settings = resolveTargetSettings(url, {
      urlSettings: [{ viewports: ['tablet'] }, undefined, { viewports: ['wide'] }],
    });
    expect(names(settings)).toEqual(['wide']);
  });

  it('lets an explicit false override an enabled setting', () => {
    const settings = resolveTargetSettings(url, {
      config: { crawl: true, network: { allowPrivateNetwork: true } },
      explicit: { crawl: { enabled: false }, network: { allowPrivateNetwork: false } },
    });
    expect(settings.crawl.enabled).toBe(false);
    expect(settings.network.allowPrivateNetwork).toBe(false);
  });

  it('expands the crawl boolean shorthand and keeps other crawl defaults', () => {
    const settings = resolveTargetSettings(url, { config: { crawl: true } });
    expect(settings.crawl).toEqual({ ...DEFAULT_TARGET_SETTINGS.crawl, enabled: true });
  });

  it('replaces crawl path arrays from lower layers', () => {
    const settings = resolveTargetSettings(url, {
      config: { crawl: { excludedPaths: ['/admin', '/login'] } },
      explicit: { crawl: { excludedPaths: ['/private'] } },
    });
    expect(settings.crawl.excludedPaths).toEqual(['/private']);
  });

  it('matches domains exactly (no subdomain matching)', () => {
    const settings = resolveTargetSettings(url, {
      config: { domains: { 'example.com': { viewports: ['tablet'] } } },
    });
    expect(names(settings)).toEqual(['mobile', 'tablet', 'desktop', 'wide']);
  });

  it('does not modify the configuration objects', () => {
    const config = deepFreeze<BrowserCaptureConfig>({
      viewports: ['mobile'],
      crawl: { enabled: true, allowedPaths: ['/docs'] },
      domains: { 'www.example.com': { viewports: ['tablet'] } },
    });
    const snapshot = structuredClone(config);
    const settings = resolveTargetSettings(url, { config });
    settings.crawl.allowedPaths.push('/mutated');
    expect(config).toEqual(snapshot);
  });
});

describe('resolveRunSettings', () => {
  it('defaults output and secure browser args', () => {
    expect(resolveRunSettings()).toEqual(DEFAULT_RUN_SETTINGS);
  });

  it('applies explicit > config > defaults and replaces browser args', () => {
    const settings = resolveRunSettings(
      { output: 'from-config', browser: { headless: false, args: ['--a'] } },
      { output: 'explicit', launch: { args: ['--b'] } }
    );
    expect(settings.output).toBe('explicit');
    expect(settings.browser).toEqual({ headless: false, executablePath: undefined, args: ['--b'] });
  });
});

describe('parseConfig / defineConfig', () => {
  it('accepts a complete configuration', () => {
    const config = defineConfig({
      output: 'shots',
      viewports: ['desktop', 'mobile'],
      crawl: { enabled: true, maxDepth: 0, allowedPaths: ['/'], excludedPaths: [], delay: 0 },
      network: { allowPrivateNetwork: false },
      browser: { headless: true, args: [] },
      domains: { 'example.com': { viewports: ['tablet'] } },
      urls: ['https://example.com/', { url: 'https://example.com/docs', viewports: ['wide'] }],
      formats: ['png', 'webp', 'avif'],
      quality: { webp: 75, avif: 60 },
      fullPage: false,
      autoScroll: false,
      waitForFonts: false,
      waitForImages: false,
      delay: 0,
      waitForSelector: 'main',
      hideSelectors: ['.cookie-banner'],
      removeSelectors: ['#chat'],
      animations: 'disable',
      colorScheme: 'dark',
      limits: { maxHeight: 8000, maxPixels: 20_000_000, scrollTimeout: 5000, readyTimeout: 3000 },
    });
    expect(parseConfig(config)).toEqual(config);
  });

  it('returns a copy and leaves the input untouched', () => {
    const input = deepFreeze({ viewports: ['mobile'] as ['mobile'] });
    const parsed = parseConfig(input);
    expect(parsed).toEqual(input);
    expect(parsed).not.toBe(input);
  });

  it('defineConfig returns the config unchanged', () => {
    const config = { output: 'x' };
    expect(defineConfig(config)).toBe(config);
  });

  it.each([
    [{ viewport: ['desktop'] }, 'viewport'],
    [{ viewports: ['phone'] }, 'viewports'],
    [{ viewports: [] }, 'viewports'],
    [{ crawl: { maxDepth: -1 } }, 'maxDepth'],
    [{ crawl: { allowedPaths: ['docs'] } }, 'start with "/"'],
    [{ timeout: 0 }, 'timeout'],
    [{ urls: [{ href: 'https://example.com' }] }, 'urls'],
    [{ network: { allowPrivate: true } }, 'allowPrivate'],
  ])('rejects %j', (input, fragment) => {
    let error: unknown;
    try {
      parseConfig(input);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).code).toBe('INVALID_CONFIG');
    expect((error as ConfigError).message).toContain(fragment);
    expect((error as ConfigError).issues.length).toBeGreaterThan(0);
  });
});

describe('loadConfig', () => {
  let dir: string;
  const write = (name: string, content: string) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
  };

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-config-'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('loads JSON files', async () => {
    const file = write('config.json', JSON.stringify({ viewports: ['mobile'] }));
    await expect(loadConfig(file)).resolves.toEqual({ viewports: ['mobile'] });
  });

  it('loads ES modules with a default export, relative to cwd', async () => {
    write('config.mjs', "export default { output: 'shots', crawl: true };");
    await expect(loadConfig('config.mjs', dir)).resolves.toEqual({ output: 'shots', crawl: true });
  });

  it('loads TypeScript files', async () => {
    const file = write(
      'config.mts',
      "const config: { viewports: string[] } = { viewports: ['tablet'] };\nexport default config;\n"
    );
    await expect(loadConfig(file)).resolves.toEqual({ viewports: ['tablet'] });
  });

  it.each([
    ['missing default export', 'nodefault.mjs', 'export const x = 1;', 'default export'],
    ['invalid JSON', 'broken.json', '{ nope', 'Failed to load'],
    ['invalid values', 'invalid.json', '{"viewports":["phone"]}', 'Invalid configuration'],
    ['unsupported extension', 'config.yaml', 'a: 1', 'Unsupported config file extension'],
  ])('throws ConfigError for %s', async (_label, name, content, fragment) => {
    const file = write(name, content);
    await expect(loadConfig(file)).rejects.toThrow(ConfigError);
    await expect(loadConfig(file)).rejects.toThrow(fragment);
  });

  it('throws ConfigError for a missing file', async () => {
    await expect(loadConfig(path.join(dir, 'missing.json'))).rejects.toThrow(ConfigError);
  });
});

describe('URL list input', () => {
  it('ignores blank lines and comments and trims whitespace', () => {
    expect(parseUrlList('# urls\n\nhttps://a.com/\r\n  https://b.com/x  \n# end\n')).toEqual([
      'https://a.com/',
      'https://b.com/x',
    ]);
  });

  it('reads files relative to cwd and reports unreadable files as InputError', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-urls-'));
    try {
      fs.writeFileSync(path.join(dir, 'urls.txt'), 'https://a.com/\n');
      await expect(readUrlFile('urls.txt', dir)).resolves.toEqual(['https://a.com/']);
      await expect(readUrlFile('missing.txt', dir)).rejects.toThrow(InputError);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

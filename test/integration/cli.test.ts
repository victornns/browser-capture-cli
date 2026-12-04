import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../../src/cli/program.js';
import { hostDir, listFiles } from '../helpers/files.js';
import { html, startServer, type TestServer } from '../helpers/server.js';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '../..');

async function run(args: string[], signal?: AbortSignal) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(args, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    signal,
  });
  return { code, stdout, stderr };
}

describe('CLI', () => {
  let server: TestServer;
  let dir: string;

  beforeAll(async () => {
    server = await startServer({
      '/': html('Home', '<a href="/about">About</a> <a href="/contact">Contact</a>'),
      '/about': html('About'),
      '/contact': html('Contact'),
    });
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-cli-'));
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  describe('help, version and usage errors', () => {
    it('prints help with both commands (exit 0)', async () => {
      const { code, stdout } = await run(['--help']);
      expect(code).toBe(0);
      expect(stdout).toContain('Usage: browser-capture');
      expect(stdout).toMatch(/capture \[options\] \[urls\.\.\.\]/);
      expect(stdout).toMatch(/crawl \[options\] \[urls\.\.\.\]/);
    });

    it('prints command help listing its options (exit 0)', async () => {
      const { code, stdout } = await run(['capture', '--help']);
      expect(code).toBe(0);
      for (const flag of [
        '--input',
        '--config',
        '--output',
        '--viewports',
        '--crawl',
        '--max-depth',
        '--allow-private-network',
      ]) {
        expect(stdout).toContain(flag);
      }
      // Crawl options without --crawl capture only the given URLs: the help says so.
      expect(stdout).toContain('apply only with --crawl');
    });

    it('names the flag when a scale or a custom viewport is out of range (exit 2)', async () => {
      for (const [flags, message] of [
        [
          ['--scale', '5'],
          "'--scale <n>' argument '5' is invalid. Expected a number from 0.5 to 4",
        ],
        [
          ['--output-scale', '0.1'],
          "'--output-scale <n>' argument '0.1' is invalid. Expected a number from 0.25 to 4",
        ],
        [
          ['-v', 'big=8000x100'],
          'Invalid viewport "big=8000x100": width and height must be 100-7680 px and the scale 0.5-4.',
        ],
      ] as const) {
        const { code, stderr } = await run(['capture', 'https://example.com/', ...flags]);
        expect(code).toBe(2);
        expect(stderr).toContain(message);
      }
    });

    it('prints the package version (exit 0)', async () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
      const { code, stdout } = await run(['--version']);
      expect(code).toBe(0);
      expect(stdout.trim()).toBe(pkg.version);
    });

    it.each([
      [[], 'missing command'],
      [['screenshot'], 'unknown command'],
      [['capture', '--unknown'], 'unknown option'],
      [['capture', 'https://example.com/', '--viewports', 'phone'], 'invalid viewport'],
      [['capture', 'https://example.com/', '--viewports', ''], 'empty viewport list'],
      [['crawl', 'https://example.com/', '--max-depth', 'abc'], 'invalid depth'],
    ])('exits 2 on usage errors: %j (%s)', async (args) => {
      const { code } = await run(args);
      expect(code).toBe(2);
    });

    it('exits 2 when no URLs are provided', async () => {
      const { code, stderr } = await run(['capture']);
      expect(code).toBe(2);
      expect(stderr).toContain('No URLs to process');
    });

    it('exits 2 for unreadable input files and invalid config files', async () => {
      expect((await run(['capture', '--input', path.join(dir, 'missing.txt')])).code).toBe(2);

      const config = path.join(dir, 'bad.json');
      fs.writeFileSync(config, JSON.stringify({ viewports: ['phone'] }));
      const result = await run(['capture', 'https://example.com/', '--config', config]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('Invalid configuration');
    });
  });

  describe('capture', () => {
    it('exits 1 when URLs are rejected (invalid protocol, private network by default)', async () => {
      const invalid = await run(['capture', 'ftp://example.com/', '-o', dir]);
      expect(invalid.code).toBe(1);
      expect(invalid.stderr).toContain('Unsupported protocol');

      const blocked = await run(['capture', server.url('/'), '-o', dir]);
      expect(blocked.code).toBe(1);
      expect(blocked.stderr).toContain('--allow-private-network');
      expect(fs.readdirSync(dir)).toEqual([]);
    });

    it('captures positional URLs with viewports and output (exit 0)', async () => {
      const { code, stderr } = await run([
        'capture',
        server.url('/'),
        server.url('/about'),
        '--viewports',
        'mobile,desktop',
        '--output',
        dir,
        '--formats',
        'png',
        '--scale',
        '1',
        '--allow-private-network',
      ]);
      expect(code).toBe(0);
      expect(stderr).toContain('Screenshots: 4/4 ok');
      expect(stderr).toMatch(/Manifest: .*_manifests/);
      const host = hostDir(server.url('/'));
      expect(listFiles(dir)).toEqual([
        `${host}/about/desktop-1440-fullpage.png`,
        `${host}/about/mobile-420-fullpage.png`,
        `${host}/index/desktop-1440-fullpage.png`,
        `${host}/index/mobile-420-fullpage.png`,
      ]);
    });

    it('skips existing files by default and honours --existing and --no-manifest', async () => {
      const args = [
        'capture',
        server.url('/about'),
        '-v',
        'mobile',
        '-f',
        'png',
        '-o',
        dir,
        '--allow-private-network',
      ];
      expect((await run(args)).code).toBe(0);

      const second = await run(args);
      expect(second.code).toBe(0);
      expect(second.stderr).toContain('SKIPPED: already captured');
      expect(second.stderr).toContain('1 skipped');

      const conflict = await run([...args, '--existing', 'error', '--no-manifest']);
      expect(conflict.code).toBe(1);
      expect(conflict.stderr).toContain('File already exists');

      const overwrite = await run([...args, '--existing', 'overwrite', '--concurrency', '1']);
      expect(overwrite.code).toBe(0);
      expect(overwrite.stderr).toContain('files: 1/1 written');

      // Three manifests: the --no-manifest run wrote none.
      expect(listFiles(path.join(dir, '_manifests'))).toHaveLength(3);
    });

    it('combines --input with --config (domains, output) and supports --crawl', async () => {
      const input = path.join(dir, 'urls.txt');
      fs.writeFileSync(input, `# local\n${server.url('/')}\n`);
      const output = path.join(dir, 'shots');
      const config = path.join(dir, 'config.mjs');
      fs.writeFileSync(
        config,
        `export default ${JSON.stringify({
          output,
          network: { allowPrivateNetwork: true },
          domains: {
            '127.0.0.1': { viewports: ['tablet'], formats: ['png'], deviceScaleFactor: 1 },
          },
        })};`
      );

      const { code } = await run(['capture', '--input', input, '--config', config, '--crawl']);
      expect(code).toBe(0);
      const host = hostDir(server.url('/'));
      expect(listFiles(output)).toEqual([
        `${host}/about/tablet-820-fullpage.png`,
        `${host}/contact/tablet-820-fullpage.png`,
        `${host}/index/tablet-820-fullpage.png`,
      ]);
    });

    it('uses urls from the config file when no URLs are given', async () => {
      const config = path.join(dir, 'config.json');
      fs.writeFileSync(
        config,
        JSON.stringify({
          output: dir,
          network: { allowPrivateNetwork: true },
          urls: [server.url('/contact')],
        })
      );
      const { code, stderr } = await run(['capture', '-c', config]);
      expect(code).toBe(0);
      // Progress shows, per preset, the CSS viewport, the scale and the physical size of the files.
      for (const [viewport, width, height] of [
        ['mobile', 420, 932],
        ['tablet', 820, 1180],
        ['desktop', 1440, 900],
        ['wide', 1920, 1080],
      ] as const) {
        expect(stderr).toContain(
          `(${viewport}) ${width}×${height} @2x → ${width * 2}×${height * 2} px [png, webp]`
        );
      }
      // Default viewports: all four presets, captured at 2×.
      const host = hostDir(server.url('/'));
      expect(listFiles(dir).filter((f) => f.endsWith('.png'))).toEqual([
        `${host}/contact/desktop-1440@2x-fullpage.png`,
        `${host}/contact/mobile-420@2x-fullpage.png`,
        `${host}/contact/tablet-820@2x-fullpage.png`,
        `${host}/contact/wide-1920@2x-fullpage.png`,
      ]);
    });

    it('exports several formats, custom viewports and viewport-only captures', async () => {
      const { code, stderr } = await run([
        'capture',
        server.url('/'),
        '--formats',
        'png,webp,avif',
        '--viewports',
        'desktop,og=1200x630@2,thumb=400x300',
        '--scale',
        '3',
        '--output-scale',
        '1',
        '--no-full-page',
        '--webp-quality',
        '70',
        '--avif-quality',
        '50',
        '-o',
        dir,
        '--allow-private-network',
      ]);
      expect(code).toBe(0);
      expect(stderr).toContain('files: 9/9 written');
      // CSS viewport, capture scale, output scale (the files were downscaled) and exported size.
      for (const line of [
        '(desktop) 1440×900 @3x (out 1x) → 1440×900 px [png, webp, avif]',
        '(og) 1200×630 @2x (out 1x) → 1200×630 px [png, webp, avif]',
        '(thumb) 400×300 @3x (out 1x) → 400×300 px [png, webp, avif]',
      ]) {
        expect(stderr).toContain(line);
      }
      const index = `${hostDir(server.url('/'))}/index`;
      // --scale applies to presets and custom viewports without @SCALE; og keeps its own.
      expect(listFiles(dir)).toEqual([
        `${index}/desktop-1440x900@3x-out1x-viewport.avif`,
        `${index}/desktop-1440x900@3x-out1x-viewport.png`,
        `${index}/desktop-1440x900@3x-out1x-viewport.webp`,
        `${index}/og-1200x630@2x-out1x-viewport.avif`,
        `${index}/og-1200x630@2x-out1x-viewport.png`,
        `${index}/og-1200x630@2x-out1x-viewport.webp`,
        `${index}/thumb-400x300@3x-out1x-viewport.avif`,
        `${index}/thumb-400x300@3x-out1x-viewport.png`,
        `${index}/thumb-400x300@3x-out1x-viewport.webp`,
      ]);
      const og = await sharp(
        path.join(dir, index, 'og-1200x630@2x-out1x-viewport.webp')
      ).metadata();
      expect([og.width, og.height]).toEqual([1200, 630]);
      const desktop = await sharp(
        path.join(dir, index, 'desktop-1440x900@3x-out1x-viewport.avif')
      ).metadata();
      expect([desktop.width, desktop.height]).toEqual([1440, 900]);
    });

    it.each([
      [['--formats', 'gif'], 'unknown format'],
      [['--scale', 'x'], 'positive number'],
      [['--scale', '8'], 'deviceScaleFactor'],
      [['--scale', '1', '--output-scale', '2'], 'upscaling is not supported'],
      [['--viewports', 'og=1200'], 'malformed custom viewport'],
      [['--viewports', 'og=10x10'], 'custom viewport below the minimum size'],
      [['--viewports', 'a=800x600,A=900x600'], 'duplicate viewport names'],
      [['--viewports', 'big=7680x4000@4'], 'viewport above the resource limits'],
      [['--webp-quality', '0'], 'quality out of range'],
      [['--existing', 'replace'], 'unknown existing-files policy'],
      [['--concurrency', '0'], 'zero concurrency'],
      [['--concurrency', '99'], 'concurrency above the limit (API validation)'],
      [['--retries', '9'], 'too many retries (API validation)'],
    ])('exits 2 for invalid capture flags: %j (%s)', async (flags) => {
      // Rejected during argument parsing or option validation, before any network access.
      const { code } = await run(['capture', 'https://example.com/', ...flags]);
      expect(code).toBe(2);
    });

    it('exits 130 when interrupted', async () => {
      const { code, stderr } = await run(
        ['capture', server.url('/'), '-o', dir, '--allow-private-network'],
        AbortSignal.abort()
      );
      expect(code).toBe(130);
      expect(stderr).toContain('Interrupted');
    });
  });

  describe('crawl', () => {
    it('prints discovered URLs to stdout and progress to stderr (exit 0)', async () => {
      const { code, stdout, stderr } = await run([
        'crawl',
        server.url('/'),
        '--max-depth',
        '1',
        '--allow-private-network',
      ]);
      expect(code).toBe(0);
      expect(stdout.trim().split('\n').sort()).toEqual(
        [server.url('/'), server.url('/about'), server.url('/contact')].sort()
      );
      expect(stderr).toContain('Crawl: 3 page(s) found');
    });

    it('writes the URL list to --output', async () => {
      const file = path.join(dir, 'nested', 'urls.txt');
      const { code, stdout } = await run([
        'crawl',
        server.url('/'),
        '--max-depth',
        '0',
        '-o',
        file,
        '--allow-private-network',
      ]);
      expect(code).toBe(0);
      expect(stdout).toBe('');
      expect(fs.readFileSync(file, 'utf8')).toBe(`${server.url('/')}\n`);
    });

    it('accepts strategy, limits, scope, path filters and robots flags', async () => {
      const { code, stdout, stderr } = await run([
        'crawl',
        server.url('/'),
        '--strategy',
        'links',
        '--max-pages',
        '2',
        '--max-duration',
        '60000',
        '--crawl-delay',
        '0',
        '--scope',
        'origin',
        '--include',
        '/about,/contact',
        '--exclude',
        '/contact',
        '--ignore-robots-txt',
        '--allow-private-network',
      ]);
      expect(code).toBe(0);
      expect(stdout.trim().split('\n')).toEqual([server.url('/'), server.url('/about')]);
      expect(stderr).toMatch(/stop: (completed|max-pages), strategy: links, robots\.txt: disabled/);
    });

    it.each([
      [['--strategy', 'bfs'], 'unknown strategy'],
      [['--scope', 'world'], 'unknown scope'],
      [['--max-pages', 'many'], 'non-numeric limit'],
      [['--max-pages', '0'], 'zero pages'],
      [['--include', 'about'], 'relative path pattern (API validation)'],
    ])('exits 2 for invalid crawl flags: %j (%s)', async (flags) => {
      const { code } = await run(['crawl', 'https://example.com/', ...flags]);
      expect(code).toBe(2);
    });

    it('enables crawling in capture with --crawl and the same flags', async () => {
      const { code, stderr } = await run([
        'capture',
        server.url('/'),
        '--crawl',
        '--strategy',
        'links',
        '--max-pages',
        '2',
        '--crawl-delay',
        '0',
        '-v',
        'mobile',
        '-o',
        dir,
        '--allow-private-network',
      ]);
      expect(code).toBe(0);
      expect(stderr).toContain('stop: max-pages');
      const host = hostDir(server.url('/'));
      // Defaults: lossless PNG and WebP, presets at 2×.
      expect(listFiles(dir)).toEqual([
        `${host}/about/mobile-420@2x-fullpage.png`,
        `${host}/about/mobile-420@2x-fullpage.webp`,
        `${host}/index/mobile-420@2x-fullpage.png`,
        `${host}/index/mobile-420@2x-fullpage.webp`,
      ]);
    });
  });

  describe('executable entrypoint', () => {
    it('runs through src/cli/main.ts with process exit codes', async () => {
      // Node + the tsx CLI script (no .bin shim, which is a .cmd file on Windows).
      const tsx = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
      const main = path.join(ROOT, 'src', 'cli', 'main.ts');
      const node = (args: string[]) =>
        execFileAsync(process.execPath, [tsx, main, ...args], { cwd: dir });

      const help = await node(['--help']);
      expect(help.stdout).toContain('Usage: browser-capture');

      const failure = await node(['capture']).catch((e: { code: number; stderr: string }) => e);
      expect((failure as { code: number }).code).toBe(2);
    });
  });
});

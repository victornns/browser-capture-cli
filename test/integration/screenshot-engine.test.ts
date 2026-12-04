import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import puppeteer, { type Browser } from 'puppeteer';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  capture,
  type CaptureOptions,
  type FileSuccess,
  type ScreenshotOutcome,
} from '../../src/index.js';
import { hostDir, listFiles } from '../helpers/files.js';
import { html, startServer, type TestServer } from '../helpers/server.js';

/** Height (CSS px) of the `/grow` page: tests change it between runs. */
let growHeight = 1000;

const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];

async function pixel(file: string, x: number, y: number): Promise<number[]> {
  const data = await sharp(file).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer();
  return [...data.subarray(0, 3)];
}

function successPaths(shot: ScreenshotOutcome | undefined): string[] {
  return (shot?.files ?? [])
    .filter((f): f is FileSuccess => f.status === 'success')
    .map((f) => f.path);
}

describe('screenshot engine (real Chromium + local server)', () => {
  let server: TestServer;
  let browser: Browser;
  let outputDir: string;

  /** One desktop viewport, private network allowed, no extra delay. */
  const options = (overrides: CaptureOptions = {}): CaptureOptions => ({
    network: { allowPrivateNetwork: true },
    viewports: ['desktop'],
    deviceScaleFactor: 1,
    formats: ['png'],
    delay: 0,
    browser,
    output: outputDir,
    ...overrides,
  });

  beforeAll(async () => {
    server = await startServer({
      '/tall': html('Tall', '<div style="height:3000px;background:#ddd">tall</div>'),
      '/tall?x=1': html('Tall', '<div style="height:3000px;background:#ddd">tall</div>'),
      '/fonts': html(
        'Fonts',
        `<style>@font-face { font-family: Slow; src: url(/slow-font.woff2) format('woff2'); font-display: block; }
         p { font-family: Slow, sans-serif; }</style>
         <p>Web font text</p><video src="/clip.mp4" autoplay muted></video>`
      ),
      '/slow-font.woff2': { delay: 1500, headers: { 'Content-Type': 'font/woff2' }, body: 'x' },
      '/clip.mp4': { headers: { 'Content-Type': 'video/mp4' }, body: '' },
      '/lazy': html(
        'Lazy',
        `<div style="height:6000px">spacer</div>
         <img loading="lazy" src="/lazy.png" width="10" height="10">
         <div id="sentinel" style="height:10px"></div>
         <script>
           new IntersectionObserver((entries, observer) => {
             if (!entries[0].isIntersecting) return;
             observer.disconnect();
             const late = document.createElement('div');
             late.id = 'late';
             late.style.height = '1000px';
             document.body.appendChild(late);
           }).observe(document.getElementById('sentinel'));
         </script>`
      ),
      '/lazy.png': { headers: { 'Content-Type': 'image/png' }, body: '' },
      '/infinite': html(
        'Infinite',
        `<div class="block" style="height:2000px"></div>
         <script>
           addEventListener('scroll', () => {
             if (innerHeight + scrollY >= document.body.scrollHeight - 500) {
               const block = document.createElement('div');
               block.style.height = '2000px';
               document.body.appendChild(block);
             }
           });
         </script>`
      ),
      '/banner': html(
        'Banner',
        `<style>body { background: rgb(255,255,255); }</style>
         <div class="banner" style="position:fixed;top:0;left:0;width:100%;height:100px;background:rgb(255,0,0)"></div>
         <div class="remove-me" style="height:1000px"></div>
         <div style="height:1200px"></div>`
      ),
      '/late': html(
        'Late',
        `<script>setTimeout(() => {
           const el = document.createElement('div'); el.id = 'ready'; el.textContent = 'ready';
           document.body.appendChild(el);
         }, 300);</script>`
      ),
      '/scheme': html(
        'Scheme',
        `<style>body { background: rgb(255,255,255); }
         @media (prefers-color-scheme: dark) { body { background: rgb(0,0,0); } }</style>`
      ),
      '/anim': html(
        'Animation',
        `<style>@keyframes paint { from { background: rgb(255,0,0); } to { background: rgb(255,0,0); } }
         #box { width: 200px; height: 200px; background: rgb(0,0,255); animation: paint 60s infinite; }</style>
         <div id="box"></div>`
      ),
      '/huge': html('Huge', '<div style="height:17000px;background:#eee"></div>'),
      '/bands': html(
        'Bands',
        Array.from(
          { length: 90 },
          (_, i) =>
            `<div style="height:100px;background:rgb(${i % 251},${(i * 7) % 253},${(i * 13) % 255})"></div>`
        ).join('')
      ),
      '/slow': { body: html('Slow', '<p>slow</p>') },
      '/grow': () => ({
        body: html(
          'Grow',
          `<style>body { margin: 0 }</style><div style="height:${growHeight}px;background:#ddd"></div>`
        ),
      }),
    });
    browser = await puppeteer.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  beforeEach(() => {
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-engine-'));
    server.hits.length = 0;
    server.requests.length = 0;
  });

  afterEach(() => fs.rmSync(outputDir, { recursive: true, force: true }));

  describe('formats', () => {
    it('exports valid PNG, WebP and AVIF from a single capture per URL × viewport', async () => {
      const result = await capture(
        server.url('/tall'),
        options({ formats: ['png', 'webp', 'avif'], viewports: ['mobile', 'desktop'] })
      );

      expect(result.ok).toBe(true);
      expect(result.stats).toMatchObject({ screenshots: 2, files: 6, filesWritten: 6 });
      // One navigation per viewport, regardless of the number of formats.
      expect(server.hits.filter((hit) => hit === '/tall')).toHaveLength(2);

      for (const shot of result.screenshots) {
        expect(shot.files.map((f) => f.format)).toEqual(['png', 'webp', 'avif']);
        for (const file of shot.files) {
          expect(file.status).toBe('success');
          if (file.status !== 'success') continue;
          const meta = await sharp(file.path).metadata();
          expect([meta.width, meta.height]).toEqual([shot.width, shot.height]);
          expect(file.bytes).toBe(fs.statSync(file.path).size);
          if (file.format === 'avif') expect(meta.compression).toBe('av1');
          else expect(meta.format).toBe(file.format);
        }
      }
      const tall = `${hostDir(server.url('/'))}/tall`;
      expect(listFiles(outputDir)).toEqual([
        `${tall}/desktop-1440-fullpage.avif`,
        `${tall}/desktop-1440-fullpage.png`,
        `${tall}/desktop-1440-fullpage.webp`,
        `${tall}/mobile-420-fullpage.avif`,
        `${tall}/mobile-420-fullpage.png`,
        `${tall}/mobile-420-fullpage.webp`,
      ]);
    });

    it('captures pages taller than one Chromium capture in tiles, without truncating PNG', async () => {
      // 9000 CSS px at scale 2 = 18000 physical rows: two tiles (Chromium corrupts single
      // captures taller than ~16383 px). WebP keeps its first 16383 rows, with a warning.
      const result = await capture(
        server.url('/bands'),
        options({
          viewports: [{ name: 'narrow', width: 300, height: 400 }],
          deviceScaleFactor: 2,
          formats: ['png', 'webp'],
          autoScroll: false,
        })
      );
      const shot = result.screenshots[0]!;
      expect(shot.ok).toBe(true);
      expect([shot.width, shot.height]).toEqual([600, 18_000]);
      expect(
        shot.files.map((f) => f.status === 'success' && [f.format, f.width, f.height])
      ).toEqual([
        ['png', 600, 18_000],
        ['webp', 600, 16_383],
      ]);
      expect(shot.warnings.map((w) => w.code)).toEqual(['EXPORT_TRUNCATED']);

      // Every band, on both sides of the tile seam, has its own colour.
      const png = shot.files[0]!.path;
      expect((await sharp(png).metadata()).channels).toBe(3); // same layout as a single capture
      const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      const wrong: number[] = [];
      for (let band = 0; band < 90; band++) {
        const o = ((band * 100 + 50) * 2 * info.width + 10) * 3;
        const [r, g, b] = [data[o], data[o + 1], data[o + 2]];
        if (r !== band % 251 || g !== (band * 7) % 253 || b !== (band * 13) % 255) wrong.push(band);
      }
      expect(wrong).toEqual([]);
    });

    it('supersamples: captures at the device scale and exports at the output scale', async () => {
      const native = await capture(server.url('/tall'), options({ deviceScaleFactor: 2 }));
      const reduced = await capture(
        server.url('/tall'),
        options({ deviceScaleFactor: 2, outputScaleFactor: 1, formats: ['png', 'webp'] })
      );
      const dir = `${hostDir(server.url('/'))}/tall`;
      expect(listFiles(outputDir)).toEqual([
        `${dir}/desktop-1440@2x-fullpage.png`,
        `${dir}/desktop-1440@2x-out1x-fullpage.png`,
        `${dir}/desktop-1440@2x-out1x-fullpage.webp`,
      ]);

      const shot = reduced.screenshots[0]!;
      expect([shot.width, shot.height]).toEqual([2880, 6000]); // capture
      expect(shot.files.map((f) => f.status === 'success' && [f.width, f.height])).toEqual([
        [1440, 3000],
        [1440, 3000],
      ]);
      // Lanczos3 reduction of the 2× capture; lossless WebP has the same pixels.
      const expected = await sharp(native.screenshots[0]!.files[0]!.path)
        .resize({ width: 1440, height: 3000, fit: 'fill', kernel: 'lanczos3' })
        .removeAlpha()
        .raw()
        .toBuffer();
      for (const file of shot.files) {
        expect((await sharp(file.path).removeAlpha().raw().toBuffer()).equals(expected)).toBe(true);
      }

      const manifest = JSON.parse(fs.readFileSync(reduced.manifestPath!, 'utf8'));
      expect(manifest.settings.targets[0]).toMatchObject({
        deviceScaleFactor: 2,
        outputScaleFactor: 1,
      });
      expect(manifest.screenshots[0]).toMatchObject({
        viewport: { deviceScaleFactor: 2, outputScaleFactor: 1 },
        width: 2880,
        height: 6000,
        files: [
          { format: 'png', width: 1440, height: 3000 },
          { format: 'webp', width: 1440, height: 3000 },
        ],
      });
    });
  });

  describe('viewports and capture modes', () => {
    it('captures the full page or only the viewport', async () => {
      const full = await capture(server.url('/tall'), options());
      expect([full.screenshots[0]?.width, full.screenshots[0]?.height]).toEqual([1440, 3000]);

      const viewportOnly = await capture(server.url('/tall'), options({ fullPage: false }));
      expect([viewportOnly.screenshots[0]?.width, viewportOnly.screenshots[0]?.height]).toEqual([
        1440, 900,
      ]);
    });

    it('applies deviceScaleFactor to the physical dimensions', async () => {
      const result = await capture(
        server.url('/tall'),
        options({ viewports: [{ name: 'retina', width: 800, height: 600, deviceScaleFactor: 2 }] })
      );
      const shot = result.screenshots[0];
      expect([shot?.width, shot?.height]).toEqual([1600, 6000]);
      const meta = await sharp(successPaths(shot)[0]).metadata();
      expect([meta.width, meta.height]).toEqual([1600, 6000]);
    });

    it('emulates real devices (viewport, scale and user agent)', async () => {
      const result = await capture(
        server.url('/tall'),
        options({ viewports: [{ name: 'iphone', device: 'iPhone 15 Pro' }], fullPage: false })
      );
      expect([result.screenshots[0]?.width, result.screenshots[0]?.height]).toEqual([
        393 * 3,
        659 * 3,
      ]);
      const ua = server.requests.find((r) => r.path === '/tall')?.userAgent;
      expect(ua).toContain('iPhone');
    });

    it("uses the installed Chromium's user agent without the headless marker", async () => {
      await capture(server.url('/tall'), options({ fullPage: false }));
      const ua = server.requests.find((r) => r.path === '/tall')?.userAgent ?? '';
      // Chromium reports a reduced version (e.g. "Chrome/158.0.0.0"): compare the major version.
      const major = (await browser.version()).split('/')[1]?.split('.')[0];
      expect(ua).toMatch(new RegExp(`Chrome/${major}\\.`));
      expect(ua).not.toContain('HeadlessChrome');
    });

    it('keeps captures of different hosts, paths and modes apart', async () => {
      const result = await capture(
        [server.url('/tall'), `http://localhost:${server.port}/tall`, server.url('/tall?x=1')],
        options({ fullPage: false })
      );
      expect(result.ok).toBe(true);
      const files = listFiles(outputDir);
      expect(files).toHaveLength(3);
      expect(files).toContain(`${hostDir(server.url('/'))}/tall/desktop-1440x900-viewport.png`);
      expect(files).toContain(`http_localhost_${server.port}/tall/desktop-1440x900-viewport.png`);
      // /tall?x=1 shares the directory of /tall: explicit suffix + warning, no overwrite.
      expect(files).toContain(`${hostDir(server.url('/'))}/tall/desktop-1440x900-viewport-2.png`);
      expect(
        result.screenshots.filter((s) => s.warnings.some((w) => w.code === 'FILENAME_COLLISION'))
      ).toHaveLength(1);
    });
  });

  describe('visual fidelity', () => {
    it('loads fonts and media (no resource-type blocking) and waits for web fonts', async () => {
      const result = await capture(server.url('/fonts'), options({ autoScroll: false }));
      expect(result.ok).toBe(true);
      expect(server.hits).toContain('/slow-font.woff2');
      expect(server.hits).toContain('/clip.mp4');
      // The font response is delayed by 1.5s; the capture must wait for it.
      expect(result.screenshots[0]?.durationMs).toBeGreaterThanOrEqual(1400);
    });

    it('auto-scrolls to trigger lazy loading and returns to the top', async () => {
      const result = await capture(server.url('/lazy'), options({ viewports: ['mobile'] }));
      const shot = result.screenshots[0];
      expect(shot?.ok).toBe(true);
      expect(server.hits).toContain('/lazy.png');
      // The IntersectionObserver content (1000px) was added at the bottom.
      expect(shot?.height).toBeGreaterThanOrEqual(7000);
      expect(shot?.warnings).toEqual([]);
    });

    it('skips lazy content when auto-scroll is disabled', async () => {
      const result = await capture(
        server.url('/lazy'),
        options({ viewports: ['mobile'], autoScroll: false })
      );
      expect(server.hits).not.toContain('/lazy.png');
      expect(result.screenshots[0]?.height).toBeLessThan(7000);
    });

    it('stops infinite scrolling at the limits and truncates with warnings', async () => {
      const result = await capture(
        server.url('/infinite'),
        options({ limits: { maxHeight: 5000, scrollTimeout: 5000 } })
      );
      const shot = result.screenshots[0];
      expect(shot?.ok).toBe(true);
      expect(shot?.height).toBe(5000);
      const codes = shot?.warnings.map((w) => w.code);
      expect(codes).toContain('AUTOSCROLL_LIMIT');
      expect(codes).toContain('PAGE_TRUNCATED');
      expect(result.stats.warnings).toBe(1);
    });

    it('hides and removes elements by selector', async () => {
      const plain = await capture(server.url('/banner'), options({ autoScroll: false }));
      const plainShot = plain.screenshots[0];
      expect(await pixel(successPaths(plainShot)[0]!, 10, 10)).toEqual(RED);
      expect(plainShot?.height).toBe(2200);

      const cleaned = await capture(
        server.url('/banner'),
        options({
          autoScroll: false,
          hideSelectors: ['.banner'],
          removeSelectors: ['.remove-me'],
          existingFiles: 'overwrite',
        })
      );
      const cleanedShot = cleaned.screenshots[0];
      expect(await pixel(successPaths(cleanedShot)[0]!, 10, 10)).toEqual(WHITE);
      expect(cleanedShot?.height).toBe(1200);
    });

    it('waits for a selector, and fails definitively when it never appears', async () => {
      const ok = await capture(server.url('/late'), options({ waitForSelector: '#ready' }));
      expect(ok.ok).toBe(true);

      const missing = await capture(
        server.url('/late'),
        options({
          waitForSelector: '#never',
          limits: { readyTimeout: 800 },
          existingFiles: 'overwrite',
        })
      );
      const shot = missing.screenshots[0];
      expect(shot?.status).toBe('failed');
      expect(shot?.ok === false && shot.error.code).toBe('SELECTOR_TIMEOUT');
      expect(shot?.files.every((f) => f.status === 'failed')).toBe(true);
      // Only the first run wrote a file; the failed capture left it untouched.
      expect(listFiles(outputDir)).toEqual([
        `${hostDir(server.url('/'))}/late/desktop-1440-fullpage.png`,
      ]);
    });

    it('emulates the color scheme (light by default)', async () => {
      const light = await capture(server.url('/scheme'), options({ fullPage: false }));
      expect(await pixel(successPaths(light.screenshots[0])[0]!, 5, 5)).toEqual(WHITE);

      const dark = await capture(
        server.url('/scheme'),
        options({ fullPage: false, colorScheme: 'dark', output: path.join(outputDir, 'dark') })
      );
      expect(await pixel(successPaths(dark.screenshots[0])[0]!, 5, 5)).toEqual(BLACK);
    });

    it('preserves animations by default and can disable them', async () => {
      const kept = await capture(server.url('/anim'), options({ fullPage: false }));
      expect(await pixel(successPaths(kept.screenshots[0])[0]!, 50, 50)).toEqual(RED);

      const disabled = await capture(
        server.url('/anim'),
        options({ fullPage: false, animations: 'disable', output: path.join(outputDir, 'off') })
      );
      expect(await pixel(successPaths(disabled.screenshots[0])[0]!, 50, 50)).toEqual(BLUE);
    });
  });

  describe('file names', () => {
    // The name is the request (viewport, scales, mode), never the final size of a full-page
    // image: that size is only known after capturing, but the existing-files policy must decide
    // before navigating and a re-run must find (or replace) the same file.
    it('do not depend on the page height: skip keeps the file without navigating, overwrite replaces it', async () => {
      const names = ['desktop-1440-fullpage.png', 'desktop-1440-fullpage.webp'];
      const heightOf = async (file: string) => (await sharp(file).metadata()).height;
      const png = () => path.join(outputDir, hostDir(server.url('/')), 'grow', names[0]!);

      growHeight = 1000;
      const first = await capture(server.url('/grow'), options({ formats: ['png', 'webp'] }));
      expect(first.files.map((f) => path.basename(f.path))).toEqual(names);
      expect(first.files.map((f) => f.status === 'success' && f.height)).toEqual([1000, 1000]);

      // The page grew: same names, nothing to capture, no request made.
      growHeight = 2500;
      server.resetStats();
      const skipped = await capture(server.url('/grow'), options({ formats: ['png', 'webp'] }));
      expect(skipped.screenshots[0]?.status).toBe('skipped');
      expect(server.hits).toEqual([]);
      expect(skipped.files.map((f) => path.basename(f.path))).toEqual(names);
      expect(await heightOf(png())).toBe(1000);

      // Overwrite replaces those same files with the new size; no file of the old size is left.
      const replaced = await capture(
        server.url('/grow'),
        options({ formats: ['png', 'webp'], existingFiles: 'overwrite' })
      );
      expect(replaced.files.map((f) => f.status === 'success' && [f.replaced, f.height])).toEqual([
        [true, 2500],
        [true, 2500],
      ]);
      expect(listFiles(path.join(outputDir, hostDir(server.url('/')), 'grow'))).toEqual(names);
      expect(await heightOf(png())).toBe(2500);
    });
  });

  describe('cancellation and cleanup', () => {
    it('aborts during readiness without recording a failure and cleans up', async () => {
      const contextsBefore = browser.browserContexts().length;
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 500);
      const startedAt = Date.now();

      await expect(
        capture(
          server.url('/slow'),
          options({ delay: 30_000, formats: ['png', 'webp'], signal: controller.signal })
        )
      ).rejects.toMatchObject({ name: 'AbortError' });

      // Aborting takes well under a second; without it the run waits the 30 s delay.
      expect(Date.now() - startedAt).toBeLessThan(15_000);
      expect(browser.browserContexts()).toHaveLength(contextsBefore);
      expect(listFiles(outputDir)).toEqual([]);
      expect(listFiles(path.join(outputDir, '_manifests'))).toHaveLength(1);
    });

    it('writes no temporary or intermediate files', async () => {
      await capture(server.url('/tall'), options({ formats: ['webp', 'avif'] }));
      const tall = `${hostDir(server.url('/'))}/tall`;
      expect(listFiles(outputDir)).toEqual([
        `${tall}/desktop-1440-fullpage.avif`,
        `${tall}/desktop-1440-fullpage.webp`,
      ]);
    });
  });
});

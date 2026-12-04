import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../../src/cli/program.js';
import { parseConvertOptions } from '../../src/config/schema.js';
import { resolveConvertSettings } from '../../src/config/resolve.js';
import { convert, type ConvertResult, InputError } from '../../src/index.js';
import { listFiles, symlinkOrSkip } from '../helpers/files.js';

/** Image conversion needs neither Chromium nor a server. */
describe('convert()', () => {
  let dir: string;
  let src: string;
  let out: string;

  /** RGBA pixels with noise and transparent areas (so lossless fidelity is meaningful). */
  const WIDTH = 200;
  const HEIGHT = 100;
  const raw = Buffer.from(
    Array.from({ length: WIDTH * HEIGHT * 4 }, (_, i) =>
      i % 4 === 3 ? (i % 12 === 3 ? 0 : 255) : (i * 7919 + (i >> 3)) % 256
    )
  );
  const make = () => sharp(raw, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } });
  const pixels = async (file: string) => sharp(file).ensureAlpha().raw().toBuffer();
  const size = async (file: string) => {
    const { width, height } = await sharp(file).metadata();
    return [width, height];
  };
  const bytesOf = (file: string) => fs.readFileSync(file);

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-convert-'));
    src = path.join(dir, 'shots');
    out = path.join(dir, 'out');
    fs.mkdirSync(path.join(src, 'example.com', 'about'), { recursive: true });
    await make()
      .png()
      .toFile(path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png'));
    await make()
      .png()
      .toFile(path.join(src, 'example.com', 'about', 'mobile-420@2x-fullpage.png'));
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const ok = (result: ConvertResult) => {
    expect(result.rejected).toEqual([]);
    expect(result.images.map((i) => i.status)).not.toContain('failed');
    expect(result.ok).toBe(true);
    return result;
  };

  it('converts a file to lossless PNG and WebP by default, pixel for pixel', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png');
    const before = bytesOf(file);
    const result = ok(await convert(file, { output: out }));

    expect(listFiles(out)).toEqual(['mobile-100x50@2x.png', 'mobile-100x50@2x.webp']);
    for (const name of ['mobile-100x50@2x.png', 'mobile-100x50@2x.webp']) {
      expect((await pixels(path.join(out, name))).equals(raw)).toBe(true);
    }
    expect((await sharp(path.join(out, 'mobile-100x50@2x.webp')).metadata()).format).toBe('webp');
    expect(result.stats).toMatchObject({ images: 1, succeeded: 1, files: 2, filesWritten: 2 });
    expect(result.images[0]).toMatchObject({ width: WIDTH, height: HEIGHT, status: 'success' });
    expect(result.files.map((f) => f.status === 'success' && [f.width, f.height])).toEqual([
      [WIDTH, HEIGHT],
      [WIDTH, HEIGHT],
    ]);
    expect(bytesOf(file).equals(before)).toBe(true); // source untouched
  });

  it('uses <output>/converted by default and mirrors directory structure', async () => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      const result = ok(await convert('shots', { recursive: true, formats: ['webp'] }));
      expect(result.outputDir).toBe(fs.realpathSync(path.join(dir, 'output', 'converted')));
    } finally {
      process.chdir(cwd);
    }
    expect(listFiles(path.join(dir, 'output', 'converted'))).toEqual([
      'example.com/about/mobile-100x50@2x.webp',
      'example.com/mobile-100x50@2x.webp',
    ]);
  });

  it('recognizes capture names with or without a height and writes the real one', async () => {
    const named = path.join(dir, 'named');
    fs.mkdirSync(named);
    for (const name of [
      'mobile-420@2x-fullpage-dark', // full-page capture: no height in the name, `-fullpage` is dropped
      'mobile-420x932@2x-viewport', // viewport-only capture: keeps its marker, same height
      'site-tablet-820@2x-fullpage', // a prefix is kept, the viewport and size are not repeated
    ]) {
      await make()
        .png()
        .toFile(path.join(named, `${name}.png`));
    }
    ok(await convert(named, { output: out, formats: ['png'] }));
    // 200×100 px: the `mobile` preset, 100×50 CSS px at 2×.
    expect(listFiles(out)).toEqual([
      'mobile-100x50@2x-dark.png',
      'mobile-100x50@2x-viewport.png',
      'site-mobile-100x50@2x.png',
    ]);
  });

  it('names each format after its real size when a format crops the image', async () => {
    // 20000 px tall: PNG keeps it all, WebP encodes at most 16383 px per side.
    const tall = path.join(dir, 'tall.png');
    await sharp({ create: { width: 200, height: 20_000, channels: 3, background: '#09f' } })
      .png()
      .toFile(tall);
    const result = ok(await convert(tall, { output: out, formats: ['png', 'webp'] }));
    expect(listFiles(out)).toEqual([
      'tall-mobile-100x10000@2x.png',
      'tall-mobile-100x8192@2x.webp',
    ]);
    expect(result.files.map((f) => f.status === 'success' && [f.width, f.height])).toEqual([
      [200, 20_000],
      [200, 16_383],
    ]);
    expect(result.images[0]!.warnings).toEqual([
      {
        code: 'EXPORT_TRUNCATED',
        message: expect.stringContaining('WebP encodes at most 16383 px per side'),
      },
    ]);
    expect(result.images[0]!.warnings[0]!.message).toContain('(PNG keeps the whole image)');

    // A re-run finds each file under its own name.
    const again = ok(await convert(tall, { output: out, formats: ['png', 'webp'] }));
    expect(again.images[0]!.status).toBe('skipped');
  });

  it('keeps the scale and custom viewport name of a capture', async () => {
    const named = path.join(dir, 'named');
    fs.mkdirSync(named);
    // A 1x export of a custom "og" viewport, 200 px wide: 200 CSS px, not 100.
    await make().png().toFile(path.join(named, 'og-1200@2x-out1x-fullpage.png'));
    ok(await convert(named, { output: out, formats: ['png'] }));
    expect(listFiles(out)).toEqual(['og-mobile-200x100.png']);
  });

  it('honours the config output directory (<output>/converted)', async () => {
    const result = ok(
      await convert(src, { config: { output: path.join(dir, 'custom') }, recursive: true })
    );
    expect(result.outputDir).toBe(path.join(dir, 'custom', 'converted'));
  });

  it('searches subdirectories only when recursive', async () => {
    const flat = ok(await convert(path.join(src, 'example.com'), { output: out }));
    expect(flat.images).toHaveLength(1);
    expect(listFiles(out)).toEqual(['mobile-100x50@2x.png', 'mobile-100x50@2x.webp']);

    const deep = ok(
      await convert(path.join(src, 'example.com'), {
        output: path.join(dir, 'deep'),
        recursive: true,
        formats: ['png'],
      })
    );
    expect(deep.images).toHaveLength(2);
    expect(listFiles(path.join(dir, 'deep'))).toEqual([
      'about/mobile-100x50@2x.png',
      'mobile-100x50@2x.png',
    ]);
  });

  it('skips its own output directory and symbolic links while scanning', async (context) => {
    symlinkOrSkip(path.join(src, 'example.com'), path.join(src, 'link'), context, 'dir');
    const output = path.join(src, 'converted');
    ok(await convert(src, { output, recursive: true, formats: ['png'] }));
    const second = ok(await convert(src, { output, recursive: true, formats: ['png'] }));
    expect(second.images).toHaveLength(2); // converted/ and link/ are not read
    expect(second.stats.skipped).toBe(2);
  });

  it('keeps the original size without measures and never upscales by default', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png');
    const run = async (resize: object, name: string) => {
      const result = ok(
        await convert(file, { output: path.join(dir, name), resize, formats: ['png', 'webp'] })
      );
      return [await size(result.files[0]!.path), await size(result.files[1]!.path)];
    };
    expect(await run({}, 'orig')).toEqual([
      [WIDTH, HEIGHT],
      [WIDTH, HEIGHT],
    ]);
    expect(await run({ width: 50 }, 'w')).toEqual([
      [50, 25],
      [50, 25],
    ]);
    expect((await run({ height: 20 }, 'h'))[0]).toEqual([40, 20]);
    expect((await run({ width: 100, height: 100 }, 'box'))[0]).toEqual([100, 50]);
    expect((await run({ width: 400 }, 'big'))[0]).toEqual([WIDTH, HEIGHT]);
    expect((await run({ width: 400, upscale: true }, 'up'))[0]).toEqual([400, 200]);
  });

  it('keeps resized lossless output identical to Sharp resizing the source', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png');
    const result = ok(await convert(file, { output: out, resize: { width: 64 } }));
    const expected = await sharp(file).resize({ width: 64 }).ensureAlpha().raw().toBuffer();
    expect(listFiles(out)).toEqual(['mobile-32x16@2x.png', 'mobile-32x16@2x.webp']);
    for (const { path: written } of result.files) {
      expect((await pixels(written)).equals(expected)).toBe(true);
    }
  });

  it('supports lossy WebP and AVIF, and WebP/AVIF sources', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png');
    ok(await convert(file, { output: out, formats: ['webp', 'avif'], quality: { webp: 40 } }));
    const webp = path.join(out, 'mobile-100x50@2x.webp');
    const avif = path.join(out, 'mobile-100x50@2x.avif');
    expect((await pixels(webp)).equals(raw)).toBe(false); // lossy
    expect((await sharp(avif).metadata()).compression).toBe('av1');

    const again = ok(
      await convert([webp, avif], { output: path.join(dir, 'back'), formats: ['png'] })
    );
    expect(again.images.map((i) => [i.width, i.height])).toEqual([
      [WIDTH, HEIGHT],
      [WIDTH, HEIGHT],
    ]);
    expect(listFiles(path.join(dir, 'back'))).toEqual([
      'mobile-100x50@2x-2.png',
      'mobile-100x50@2x.png',
    ]);
    expect(again.images[1]!.warnings.map((w) => w.code)).toEqual(['FILENAME_COLLISION']);
  });

  it('reads JPEG/JPG sources and writes JPEG (.jpg), flattening transparency on white', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png');
    ok(await convert(file, { output: out, formats: ['jpeg'], quality: { jpeg: 95 } }));
    const jpg = path.join(out, 'mobile-100x50@2x.jpg');
    expect(listFiles(out)).toEqual(['mobile-100x50@2x.jpg']);
    const meta = await sharp(jpg).metadata();
    expect([meta.format, meta.width, meta.height, meta.hasAlpha]).toEqual([
      'jpeg',
      WIDTH,
      HEIGHT,
      false,
    ]);

    // .jpeg and .jpg inputs, resized, back to lossless formats.
    const jpeg = path.join(src, 'photo.jpeg');
    fs.copyFileSync(jpg, jpeg);
    const result = ok(
      await convert([jpg, jpeg], { output: path.join(dir, 'back'), resize: { width: 50 } })
    );
    expect(result.images.map((i) => [i.width, i.height])).toEqual([
      [WIDTH, HEIGHT],
      [WIDTH, HEIGHT],
    ]);
    expect(listFiles(path.join(dir, 'back'))).toEqual([
      'mobile-25x13@2x.png',
      'mobile-25x13@2x.webp',
      'photo-mobile-25x13@2x.png',
      'photo-mobile-25x13@2x.webp',
    ]);

    // Skip reuses the JPEG only when its embedded fingerprint matches.
    const again = ok(
      await convert(file, { output: out, formats: ['jpeg'], quality: { jpeg: 95 } })
    );
    expect(again.images[0]!.status).toBe('skipped');
    const other = ok(
      await convert(file, { output: out, formats: ['jpeg'], quality: { jpeg: 60 } })
    );
    expect(other.files.map((f) => f.status)).toEqual(['success']);
  });

  it('never overwrites silently when different sources share an output name', async () => {
    const a = path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png');
    const b = path.join(src, 'example.com', 'about', 'mobile-420@2x-fullpage.png');
    fs.copyFileSync(b, path.join(src, 'example.com', 'about', 'desktop-1440@2x-fullpage.png'));
    const c = path.join(src, 'example.com', 'about', 'desktop-1440@2x-fullpage.png');
    const result = ok(await convert([a, c], { output: out, formats: ['png'] }));
    expect(listFiles(out)).toEqual(['mobile-100x50@2x-2.png', 'mobile-100x50@2x.png']);
    expect(result.images.map((i) => i.warnings.length)).toEqual([0, 1]);
  });

  it('applies the existing-files policy with fingerprints', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png');
    const first = ok(await convert(file, { output: out }));
    expect(first.stats.filesWritten).toBe(2);

    const same = ok(await convert(file, { output: out }));
    expect(same.images[0]!.status).toBe('skipped');
    expect(same.stats).toMatchObject({ skipped: 1, filesSkipped: 2, filesWritten: 0 });

    // New quality: only the stale file is replaced.
    const lossy = ok(await convert(file, { output: out, quality: { webp: 80 } }));
    expect(lossy.files.map((f) => f.status)).toEqual(['skipped', 'success']);
    expect(lossy.files.map((f) => f.status === 'success' && f.replaced)).toEqual([false, true]);

    // A resize changes the size in the name: new files next to the first ones.
    const resized = ok(await convert(file, { output: out, resize: { width: 50 } }));
    expect(resized.files.map((f) => f.status === 'success' && f.replaced)).toEqual([false, false]);
    expect(await size(path.join(out, 'mobile-25x13@2x.png'))).toEqual([50, 25]);

    // A changed source invalidates the output.
    await make().flop().png().toFile(file);
    const changed = ok(await convert(file, { output: out, resize: { width: 50 } }));
    expect(changed.stats.filesWritten).toBe(2);

    const conflict = await convert(file, { output: out, existingFiles: 'error', manifest: false });
    expect(conflict.ok).toBe(false);
    expect(conflict.files.map((f) => f.status === 'failed' && f.error.code)).toEqual([
      'FILE_EXISTS',
      'FILE_EXISTS',
    ]);

    const overwritten = ok(await convert(file, { output: out, existingFiles: 'overwrite' }));
    expect(overwritten.stats.filesWritten).toBe(2);
    expect((await pixels(path.join(out, 'mobile-100x50@2x.png'))).equals(await pixels(file))).toBe(
      true
    );
  });

  it('never replaces a source image, even with overwrite', async () => {
    // Named like its own output (`mobile-100x50@2x`), so the target is the source itself.
    const file = path.join(src, 'example.com', 'mobile-100x50@2x.png');
    fs.copyFileSync(path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png'), file);
    const before = bytesOf(file);
    const result = await convert(file, {
      output: path.dirname(file),
      formats: ['png'],
      existingFiles: 'overwrite',
      manifest: false,
    });
    expect(result.ok).toBe(false);
    expect(result.images[0]!.error).toMatchObject({ code: 'OUTPUT_PATH_REJECTED' });
    expect(bytesOf(file).equals(before)).toBe(true);
  });

  it('reports unusable inputs without stopping the others', async () => {
    const good = path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png');
    const fake = path.join(src, 'fake.png');
    fs.writeFileSync(fake, 'not an image');
    const text = path.join(src, 'notes.txt');
    fs.writeFileSync(text, 'x');
    const empty = path.join(dir, 'empty');
    fs.mkdirSync(empty);

    const events: string[] = [];
    const result = await convert([good, path.join(dir, 'missing.png'), text, empty, fake], {
      output: out,
      formats: ['png'],
      onProgress: (e) => events.push(e.type),
    });
    expect(result.ok).toBe(false);
    expect(result.rejected.map((r) => r.error.code)).toEqual([
      'INVALID_IMAGE',
      'INVALID_IMAGE',
      'INVALID_IMAGE',
    ]);
    expect(result.images.map((i) => i.status)).toEqual(['success', 'failed']);
    expect(result.images[1]!.error?.code).toBe('INVALID_IMAGE');
    expect(listFiles(out)).toEqual(['mobile-100x50@2x.png']);
    expect(events.filter((e) => e === 'input:rejected')).toHaveLength(3);
  });

  describe('source formats', () => {
    let mixed: string;

    beforeEach(async () => {
      mixed = path.join(dir, 'mixed');
      fs.mkdirSync(path.join(mixed, 'sub'), { recursive: true });
      await make().png().toFile(path.join(mixed, 'a.png'));
      await make().webp({ lossless: true }).toFile(path.join(mixed, 'b.webp'));
      await make().jpeg().toFile(path.join(mixed, 'c.jpg'));
      await make().jpeg().toFile(path.join(mixed, 'd.JPEG'));
      fs.writeFileSync(path.join(mixed, 'notes.txt'), 'not an image');
      await make()
        .png()
        .toFile(path.join(mixed, 'sub', 'e.png'));
      await make()
        .webp()
        .toFile(path.join(mixed, 'sub', 'f.webp'));
    });

    const sources = (result: ConvertResult) =>
      result.images.map((image) => path.relative(mixed, image.source).split(path.sep).join('/'));
    const run = (options: Parameters<typeof convert>[1], input: string | string[] = mixed) =>
      convert(input, { output: out, formats: ['png'], recursive: true, ...options });

    it('converts every supported source format by default', async () => {
      const result = ok(await run({}));
      expect(sources(result)).toEqual([
        'a.png',
        'b.webp',
        'c.jpg',
        'd.JPEG',
        'sub/e.png',
        'sub/f.webp',
      ]);
    });

    it('converts only the selected formats, recognized by extension', async () => {
      expect(sources(ok(await run({ sourceFormats: ['png'] })))).toEqual(['a.png', 'sub/e.png']);
      // `.jpg` and `.jpeg` are both JPEG, in any case; the order of the option does not matter.
      expect(
        sources(ok(await run({ sourceFormats: ['jpeg'], existingFiles: 'overwrite' })))
      ).toEqual(['c.jpg', 'd.JPEG']);
      expect(
        sources(ok(await run({ sourceFormats: ['webp', 'png'], existingFiles: 'overwrite' })))
      ).toEqual(['a.png', 'b.webp', 'sub/e.png', 'sub/f.webp']);
    });

    it('applies the filter in subdirectories only when recursive', async () => {
      const flat = ok(await run({ sourceFormats: ['webp'], recursive: false }));
      expect(sources(flat)).toEqual(['b.webp']);
      expect(listFiles(out)).toEqual(['b-mobile-100x50@2x.png']);
    });

    it('rejects files passed explicitly that are not in the selected formats', async () => {
      const result = await run({ sourceFormats: ['png'] }, [
        path.join(mixed, 'a.png'),
        path.join(mixed, 'b.webp'),
      ]);
      expect(sources(result)).toEqual(['a.png']);
      expect(result.ok).toBe(false);
      expect(result.rejected).toEqual([
        {
          input: path.join(mixed, 'b.webp'),
          error: { code: 'INVALID_IMAGE', message: 'Not a PNG image or a directory' },
        },
      ]);
    });

    it('says which formats were searched when a directory has none', async () => {
      const result = await run({ sourceFormats: ['avif', 'webp'], recursive: false }, [
        path.join(mixed, 'sub'),
        path.join(dir, 'shots'),
      ]);
      // `sub` has a WebP; `shots` only has PNGs in subdirectories.
      expect(sources(result)).toEqual(['sub/f.webp']);
      expect(result.rejected.map((r) => r.error.message)).toEqual([
        'No WebP or AVIF images found (use recursive mode to search subdirectories)',
      ]);
    });

    it('records the selection in the manifest', async () => {
      const result = ok(await run({ sourceFormats: ['jpeg', 'png'] }));
      const manifest = JSON.parse(fs.readFileSync(result.manifestPath!, 'utf8'));
      expect(manifest.settings.sourceFormats).toEqual(['jpeg', 'png']);
    });

    it('validates the selection', async () => {
      for (const sourceFormats of [[], ['gif'], ['png', 'png']] as Array<Array<'png'>>) {
        await expect(convert(mixed, { sourceFormats })).rejects.toThrow(/Invalid options/);
      }
    });
  });

  describe('manifest paths', () => {
    const readManifest = (result: ConvertResult) =>
      JSON.parse(fs.readFileSync(result.manifestPath!, 'utf8'));

    it('shows rejected inputs relative to the working directory, never absolute', async () => {
      const root = fs.realpathSync(dir); // the working directory is reported with symlinks resolved
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-outside-'));
      const inputs = [
        path.join(root, 'shots', 'example.com', 'desktop-1440@2x-fullpage.png'),
        'missing.png',
        path.join(root, 'nothing', 'x.png'),
        outside,
      ];
      const cwd = process.cwd();
      process.chdir(root);
      try {
        const result = await convert(inputs, { output: out, formats: ['png'] });
        // The API result keeps the inputs as given; only the manifest is sanitized.
        expect(result.rejected.map((r) => r.input)).toEqual(inputs.slice(1));

        const manifest = readManifest(result);
        expect(manifest.rejected.map((r: { input: string }) => r.input)).toEqual([
          'missing.png',
          'nothing/x.png',
          path.basename(outside), // outside the working directory: only its name
        ]);
        const text = JSON.stringify(manifest);
        for (const absolute of [dir, root, outside]) expect(text).not.toContain(absolute);
      } finally {
        process.chdir(cwd);
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    // File permissions do not stop Windows or root from reading the file.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'shows system error messages with the manifest label of the source',
      async () => {
        const good = path.join(src, 'example.com', 'desktop-1440@2x-fullpage.png');
        const locked = path.join(src, 'example.com', 'locked.png');
        fs.copyFileSync(good, locked);
        fs.chmodSync(locked, 0);
        const result = await convert(src, { output: out, recursive: true, formats: ['png'] });

        const failed = result.images.find((image) => image.source === locked);
        expect(failed?.error?.message).toContain(locked); // the API reports the real path
        const entry = readManifest(result).images.find(
          (image: { source: string }) => image.source === 'example.com/locked.png'
        );
        expect(entry.error.message).toContain("open 'example.com/locked.png'");
        expect(JSON.stringify(readManifest(result))).not.toContain(dir);
      }
    );
  });

  it('throws for invalid options and when there is no input', async () => {
    await expect(convert([])).rejects.toThrow(InputError);
    await expect(convert(src, { resize: { width: 0 } })).rejects.toThrow(/Invalid options/);
    await expect(convert(src, { formats: ['gif' as 'png'] })).rejects.toThrow(/Invalid options/);
    await expect(convert(src, { quality: { webp: 'high' as 'lossless' } })).rejects.toThrow();
    await expect(convert(src, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('writes a manifest without absolute paths', async () => {
    const result = ok(await convert(src, { output: out, recursive: true, formats: ['png'] }));
    const manifest = JSON.parse(fs.readFileSync(result.manifestPath!, 'utf8'));
    expect(manifest).toMatchObject({
      command: 'convert',
      status: 'completed',
      runId: result.run.id,
      settings: { formats: ['png'], resize: { upscale: false } },
    });
    expect(manifest.images.map((i: { source: string }) => i.source)).toEqual([
      'example.com/about/mobile-420@2x-fullpage.png',
      'example.com/desktop-1440@2x-fullpage.png',
    ]);
    expect(JSON.stringify(manifest)).not.toContain(dir);

    const none = ok(
      await convert(src, { output: path.join(dir, 'x'), recursive: true, manifest: false })
    );
    expect(none.manifestPath).toBeUndefined();
  });

  it('converts in parallel keeping input order', async () => {
    const result = ok(await convert(src, { output: out, recursive: true, concurrency: 4 }));
    expect(
      result.images.map((i) => path.relative(src, i.source).split(path.sep).join('/'))
    ).toEqual([
      'example.com/about/mobile-420@2x-fullpage.png',
      'example.com/desktop-1440@2x-fullpage.png',
    ]);
  });
});

describe('convert settings', () => {
  it('defaults to PNG and WebP, both lossless, original size, output/converted', () => {
    const settings = resolveConvertSettings();
    expect(settings).toMatchObject({
      formats: ['png', 'webp'],
      sourceFormats: ['png', 'webp', 'avif', 'jpeg'],
      quality: { webp: 'lossless', avif: 85, jpeg: 90 },
      resize: { upscale: false },
      recursive: false,
      existingFiles: 'skip',
      manifest: true,
    });
    expect(settings.output).toBe(path.join('output', 'converted'));
  });

  it('applies explicit options over the config', () => {
    const settings = resolveConvertSettings(
      { formats: ['avif'], quality: { avif: 50 }, output: 'shots' },
      parseConvertOptions({ formats: ['webp'], quality: { webp: 70 } })
    );
    expect(settings).toMatchObject({
      formats: ['webp'],
      quality: { webp: 70, avif: 50, jpeg: 90 },
      output: path.join('shots', 'converted'),
    });
    expect(resolveConvertSettings({ output: 'shots' }, { output: 'here' }).output).toBe('here');
    expect(resolveConvertSettings({}, { sourceFormats: ['jpeg'] }).sourceFormats).toEqual(['jpeg']);
  });
});

describe('browser-capture convert (CLI)', () => {
  let dir: string;
  const cli = async (args: string[]) => {
    let stdout = '';
    let stderr = '';
    const code = await runCli(args, {
      stdout: (t) => (stdout += t),
      stderr: (t) => (stderr += t),
    });
    return { code, stdout, stderr };
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-convert-cli-'));
    fs.mkdirSync(path.join(dir, 'in', 'sub'), { recursive: true });
    const base = sharp({ create: { width: 80, height: 40, channels: 3, background: '#09f' } });
    await base
      .clone()
      .png()
      .toFile(path.join(dir, 'in', 'a.png'));
    await base
      .clone()
      .png()
      .toFile(path.join(dir, 'in', 'sub', 'b.png'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('documents the command and its defaults in --help', async () => {
    const { code, stdout } = await cli(['convert', '--help']);
    expect(code).toBe(0);
    for (const text of [
      '--recursive',
      '--from',
      '--width',
      '--height',
      '--upscale',
      'output/converted',
      '"png,webp"',
    ]) {
      expect(stdout).toContain(text);
    }
    expect(stdout).toContain('--jpeg-quality');
    expect((await cli(['--help'])).stdout).toContain('convert');
  });

  it('converts files and directories', async () => {
    const out = path.join(dir, 'out');
    const { code, stderr } = await cli([
      'convert',
      path.join(dir, 'in'),
      '-r',
      '-o',
      out,
      '--width',
      '40',
      '-f',
      'png,webp,avif',
    ]);
    expect(code).toBe(0);
    expect(stderr).toContain('Images: 2/2 ok, files: 6/6 written');
    // The size of the source, then the physical size of what was written.
    expect(stderr).toContain('80×40 px → 40×20 px [png, webp, avif]');
    expect(listFiles(out)).toEqual([
      'a-mobile-20x10@2x.avif',
      'a-mobile-20x10@2x.png',
      'a-mobile-20x10@2x.webp',
      'sub/b-mobile-20x10@2x.avif',
      'sub/b-mobile-20x10@2x.png',
      'sub/b-mobile-20x10@2x.webp',
    ]);
    expect((await sharp(path.join(out, 'sub', 'b-mobile-20x10@2x.webp')).metadata()).width).toBe(
      40
    );

    const again = await cli([
      'convert',
      path.join(dir, 'in', 'a.png'),
      '-o',
      out,
      '--width',
      '40',
      '-f',
      'png,webp,avif',
    ]);
    expect(again.stderr).toContain('SKIPPED: already converted');
  });

  it.each([
    [['convert'], 2, 'missing required argument'],
    [['convert', 'x.png', '--width', '0'], 2, 'positive integer'],
    [['convert', 'x.png', '--formats', 'gif'], 2, 'Unknown format'],
    [['convert', 'x.png', '--from', 'gif'], 2, 'Unknown format'],
    [['convert', 'x.png', '--webp-quality', 'high'], 2, 'lossless'],
  ])('rejects invalid usage %j (exit %i)', async (args, exit, message) => {
    const { code, stderr } = await cli(args);
    expect(code).toBe(exit);
    expect(stderr).toContain(message);
  });

  it('accepts jpg as an alias of jpeg', async () => {
    const out = path.join(dir, 'out');
    const { code } = await cli(['convert', path.join(dir, 'in', 'a.png'), '-o', out, '-f', 'jpg']);
    expect(code).toBe(0);
    expect(listFiles(out)).toEqual(['a-mobile-40x20@2x.jpg']);
  });

  it('converts only the source formats given to --from (jpg = jpeg)', async () => {
    await sharp({ create: { width: 80, height: 40, channels: 3, background: '#f90' } })
      .jpeg()
      .toFile(path.join(dir, 'in', 'c.jpg'));
    const input = path.join(dir, 'in');

    const jpegOnly = path.join(dir, 'jpeg-only');
    const first = await cli(['convert', input, '-r', '--from', 'jpg', '-f', 'png', '-o', jpegOnly]);
    expect(first.code).toBe(0);
    expect(first.stderr).toContain('Images: 1/1 ok');
    expect(listFiles(jpegOnly)).toEqual(['c-mobile-40x20@2x.png']);

    const both = path.join(dir, 'both');
    const second = await cli([
      'convert',
      input,
      '-r',
      '--from',
      'png,jpeg',
      '-f',
      'png',
      '-o',
      both,
    ]);
    expect(second.stderr).toContain('Images: 3/3 ok');

    const none = await cli(['convert', input, '-r', '--from', 'avif', '-o', path.join(dir, 'x')]);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain('No AVIF images found');
  });

  it('exits 1 when an input is rejected', async () => {
    const missing = await cli([
      'convert',
      path.join(dir, 'missing.png'),
      '-o',
      path.join(dir, 'o'),
    ]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('No such file or directory');
  });
});

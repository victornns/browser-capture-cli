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
      .toFile(path.join(src, 'example.com', 'desktop-1440x900.png'));
    await make()
      .png()
      .toFile(path.join(src, 'example.com', 'about', 'mobile-420x932.png'));
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const ok = (result: ConvertResult) => {
    expect(result.rejected).toEqual([]);
    expect(result.images.map((i) => i.status)).not.toContain('failed');
    expect(result.ok).toBe(true);
    return result;
  };

  it('converts a file to lossless PNG and WebP by default, pixel for pixel', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440x900.png');
    const before = bytesOf(file);
    const result = ok(await convert(file, { output: out }));

    expect(listFiles(out)).toEqual(['desktop-1440x900.png', 'desktop-1440x900.webp']);
    for (const name of ['desktop-1440x900.png', 'desktop-1440x900.webp']) {
      expect((await pixels(path.join(out, name))).equals(raw)).toBe(true);
    }
    expect((await sharp(path.join(out, 'desktop-1440x900.webp')).metadata()).format).toBe('webp');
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
      'example.com/about/mobile-420x932.webp',
      'example.com/desktop-1440x900.webp',
    ]);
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
    expect(listFiles(out)).toEqual(['desktop-1440x900.png', 'desktop-1440x900.webp']);

    const deep = ok(
      await convert(path.join(src, 'example.com'), {
        output: path.join(dir, 'deep'),
        recursive: true,
        formats: ['png'],
      })
    );
    expect(deep.images).toHaveLength(2);
    expect(listFiles(path.join(dir, 'deep'))).toEqual([
      'about/mobile-420x932.png',
      'desktop-1440x900.png',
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
    const file = path.join(src, 'example.com', 'desktop-1440x900.png');
    const run = async (resize: object, name: string) => {
      ok(await convert(file, { output: path.join(dir, name), resize, formats: ['png', 'webp'] }));
      return [
        await size(path.join(dir, name, 'desktop-1440x900.png')),
        await size(path.join(dir, name, 'desktop-1440x900.webp')),
      ];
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
    const file = path.join(src, 'example.com', 'desktop-1440x900.png');
    ok(await convert(file, { output: out, resize: { width: 64 } }));
    const expected = await sharp(file).resize({ width: 64 }).ensureAlpha().raw().toBuffer();
    expect((await pixels(path.join(out, 'desktop-1440x900.png'))).equals(expected)).toBe(true);
    expect((await pixels(path.join(out, 'desktop-1440x900.webp'))).equals(expected)).toBe(true);
  });

  it('supports lossy WebP and AVIF, and WebP/AVIF sources', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440x900.png');
    ok(await convert(file, { output: out, formats: ['webp', 'avif'], quality: { webp: 40 } }));
    const webp = path.join(out, 'desktop-1440x900.webp');
    const avif = path.join(out, 'desktop-1440x900.avif');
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
      'desktop-1440x900-2.png',
      'desktop-1440x900.png',
    ]);
    expect(again.images[1]!.warnings.map((w) => w.code)).toEqual(['FILENAME_COLLISION']);
  });

  it('reads JPEG/JPG sources and writes JPEG (.jpg), flattening transparency on white', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440x900.png');
    ok(await convert(file, { output: out, formats: ['jpeg'], quality: { jpeg: 95 } }));
    const jpg = path.join(out, 'desktop-1440x900.jpg');
    expect(listFiles(out)).toEqual(['desktop-1440x900.jpg']);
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
      'desktop-1440x900.png',
      'desktop-1440x900.webp',
      'photo.png',
      'photo.webp',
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
    const a = path.join(src, 'example.com', 'desktop-1440x900.png');
    const b = path.join(src, 'example.com', 'about', 'mobile-420x932.png');
    fs.copyFileSync(b, path.join(src, 'example.com', 'about', 'desktop-1440x900.png'));
    const c = path.join(src, 'example.com', 'about', 'desktop-1440x900.png');
    const result = ok(await convert([a, c], { output: out, formats: ['png'] }));
    expect(listFiles(out)).toEqual(['desktop-1440x900-2.png', 'desktop-1440x900.png']);
    expect(result.images.map((i) => i.warnings.length)).toEqual([0, 1]);
  });

  it('applies the existing-files policy with fingerprints', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440x900.png');
    const first = ok(await convert(file, { output: out }));
    expect(first.stats.filesWritten).toBe(2);

    const same = ok(await convert(file, { output: out }));
    expect(same.images[0]!.status).toBe('skipped');
    expect(same.stats).toMatchObject({ skipped: 1, filesSkipped: 2, filesWritten: 0 });

    // New settings: only stale files are replaced.
    const resized = ok(await convert(file, { output: out, resize: { width: 50 } }));
    expect(resized.files.map((f) => f.status === 'success' && f.replaced)).toEqual([true, true]);
    expect(await size(path.join(out, 'desktop-1440x900.png'))).toEqual([50, 25]);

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
    expect((await pixels(path.join(out, 'desktop-1440x900.png'))).equals(await pixels(file))).toBe(
      true
    );
  });

  it('never replaces a source image, even with overwrite', async () => {
    const file = path.join(src, 'example.com', 'desktop-1440x900.png');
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
    const good = path.join(src, 'example.com', 'desktop-1440x900.png');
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
    expect(listFiles(out)).toEqual(['desktop-1440x900.png']);
    expect(events.filter((e) => e === 'input:rejected')).toHaveLength(3);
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
      'example.com/about/mobile-420x932.png',
      'example.com/desktop-1440x900.png',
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
    ).toEqual(['example.com/about/mobile-420x932.png', 'example.com/desktop-1440x900.png']);
  });
});

describe('convert settings', () => {
  it('defaults to PNG and WebP, both lossless, original size, output/converted', () => {
    const settings = resolveConvertSettings();
    expect(settings).toMatchObject({
      formats: ['png', 'webp'],
      quality: { webp: 'lossless', avif: 80, jpeg: 90 },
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
    expect(stderr).toContain('Images: 2/2 converted, files: 6/6 written');
    expect(listFiles(out)).toEqual([
      'a.avif',
      'a.png',
      'a.webp',
      'sub/b.avif',
      'sub/b.png',
      'sub/b.webp',
    ]);
    expect((await sharp(path.join(out, 'sub', 'b.webp')).metadata()).width).toBe(40);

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
    expect(listFiles(out)).toEqual(['a.jpg']);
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

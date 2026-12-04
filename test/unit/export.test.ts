import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  combinedFileError,
  encodeImage,
  exportImage,
  planExistingFiles,
  transformedSize,
} from '../../src/screenshot/export.js';
import { embedPngXmp, fingerprintXmp, readFingerprint } from '../../src/screenshot/fingerprint.js';
import { type CapturedImage, readPngSize } from '../../src/screenshot/image.js';
import { symlinkOrSkip } from '../helpers/files.js';

const QUALITY: { webp: number | 'lossless'; avif: number; jpeg: number } = {
  webp: 'lossless',
  avif: 85,
  jpeg: 90,
};
const MAX_PIXELS = 50_000_000;

async function pngImage(width: number, height: number): Promise<CapturedImage> {
  const buffer = await sharp({
    create: { width, height, channels: 3, background: { r: 40, g: 120, b: 200 } },
  })
    .png()
    .toBuffer();
  return { buffer, width, height };
}

describe('readPngSize', () => {
  it('reads PNG dimensions and rejects other data', async () => {
    const { buffer } = await pngImage(321, 123);
    expect(readPngSize(buffer)).toEqual({ width: 321, height: 123 });
    expect(readPngSize(Buffer.from('not a png at all, definitely not'))).toBeUndefined();
    expect(readPngSize(new Uint8Array())).toBeUndefined();
  });
});

describe('encodeImage', () => {
  it('returns the captured PNG untouched', async () => {
    const image = await pngImage(200, 100);
    expect(await encodeImage(image.buffer, 'png', QUALITY, MAX_PIXELS)).toBe(image.buffer);
  });

  it('embeds the capture fingerprint in every format without altering the pixels', async () => {
    const image = await pngImage(120, 80);
    const fingerprint = 'a'.repeat(64);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-fp-'));
    for (const format of ['png', 'webp', 'avif'] as const) {
      const data = await encodeImage(image.buffer, format, QUALITY, MAX_PIXELS, fingerprint);
      const file = path.join(dir, `image.${format}`);
      fs.writeFileSync(file, data);
      expect(await readFingerprint(file, format)).toBe(fingerprint);
      const meta = await sharp(data).metadata();
      expect([meta.width, meta.height]).toEqual([120, 80]);
    }
    // PNG: same decoded pixels as Chromium's original bytes.
    const tagged = embedPngXmp(image.buffer, fingerprintXmp(fingerprint));
    const [a, b] = await Promise.all(
      [image.buffer, tagged].map((buffer) => sharp(buffer).raw().toBuffer())
    );
    expect(a!.equals(b!)).toBe(true);
    // Files without a fingerprint (or unreadable) have none.
    fs.writeFileSync(path.join(dir, 'plain.png'), image.buffer);
    expect(await readFingerprint(path.join(dir, 'plain.png'), 'png')).toBeUndefined();
    expect(await readFingerprint(path.join(dir, 'missing.png'), 'png')).toBeUndefined();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('encodes WebP and AVIF without resizing', async () => {
    const image = await pngImage(300, 150);
    const webp = await sharp(
      await encodeImage(image.buffer, 'webp', QUALITY, MAX_PIXELS)
    ).metadata();
    const avif = await sharp(
      await encodeImage(image.buffer, 'avif', QUALITY, MAX_PIXELS)
    ).metadata();
    expect([webp.format, webp.width, webp.height]).toEqual(['webp', 300, 150]);
    expect([avif.format, avif.compression, avif.width, avif.height]).toEqual([
      'heif',
      'av1',
      300,
      150,
    ]);
  });

  it('applies the configured quality per format', async () => {
    const noisy = await sharp(
      Buffer.from(Array.from({ length: 256 * 256 * 3 }, (_, i) => (i * 7919) % 256)),
      {
        raw: { width: 256, height: 256, channels: 3 },
      }
    )
      .png()
      .toBuffer();
    const low = await encodeImage(noisy, 'webp', { ...QUALITY, webp: 10 }, MAX_PIXELS);
    const high = await encodeImage(noisy, 'webp', { ...QUALITY, webp: 100 }, MAX_PIXELS);
    expect(low.length).toBeLessThan(high.length);
  });

  it('encodes lossless WebP with identical pixels, including transparent areas', async () => {
    const raw = Buffer.from(
      Array.from({ length: 64 * 64 * 4 }, (_, i) =>
        i % 4 === 3 ? (i % 8 === 3 ? 0 : 255) : (i * 7919) % 256
      )
    );
    const source = await sharp(raw, { raw: { width: 64, height: 64, channels: 4 } })
      .png()
      .toBuffer();
    const webp = await encodeImage(source, 'webp', QUALITY, MAX_PIXELS);
    const decoded = await sharp(webp).ensureAlpha().raw().toBuffer();
    expect(decoded.equals(raw)).toBe(true);
    const lossy = await encodeImage(source, 'webp', { ...QUALITY, webp: 90 }, MAX_PIXELS);
    expect((await sharp(lossy).ensureAlpha().raw().toBuffer()).equals(raw)).toBe(false);
  });
});

describe('transformedSize', () => {
  it('scales proportionally, fits boxes and never enlarges unless asked', () => {
    expect(transformedSize(2880, 5932)).toEqual({ width: 2880, height: 5932 });
    expect(transformedSize(2880, 5933, { scale: 0.5 })).toEqual({ width: 1440, height: 2967 });
    expect(transformedSize(2880, 5932, { scale: 2 })).toEqual({ width: 2880, height: 5932 });
    expect(transformedSize(200, 100, { resize: { width: 50 } })).toEqual({ width: 50, height: 25 });
    expect(transformedSize(200, 100, { resize: { width: 100, height: 100 } })).toEqual({
      width: 100,
      height: 50,
    });
    expect(transformedSize(200, 100, { resize: { width: 400 } })).toEqual({
      width: 200,
      height: 100,
    });
    expect(transformedSize(200, 100, { resize: { width: 400, upscale: true } })).toEqual({
      width: 400,
      height: 200,
    });
  });
});

describe('combinedFileError', () => {
  it('keeps a common code and lists every message by format', () => {
    const error = (code: 'FILE_EXISTS' | 'EXPORT_FAILED', message: string) => ({ code, message });
    expect(
      combinedFileError([
        { format: 'png', error: error('FILE_EXISTS', 'a') },
        { format: 'webp', error: error('FILE_EXISTS', 'b') },
      ])
    ).toEqual({ code: 'FILE_EXISTS', message: 'png: a; webp: b' });
    expect(
      combinedFileError([
        { format: 'png', error: error('FILE_EXISTS', 'a') },
        { format: 'avif', error: error('EXPORT_FAILED', 'b') },
      ]).code
    ).toBe('EXPORT_FAILED');
  });
});

describe('planExistingFiles', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-existing-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const fingerprint = 'a'.repeat(64);
  const planned = (format: 'png' | 'webp') => ({
    format,
    relativePath: `x.${format}`,
    path: path.join(dir, `x.${format}`),
    fingerprint,
  });
  const owner = { url: 'https://example.com/', viewport: 'desktop' };

  it('keeps matching files, rewrites stale ones with overwrite and writes missing ones', async () => {
    const image = await pngImage(20, 10);
    const [png, webp] = [planned('png'), planned('webp')];
    fs.writeFileSync(
      png.path,
      await encodeImage(image.buffer, 'png', QUALITY, MAX_PIXELS, fingerprint)
    );
    fs.writeFileSync(webp.path, 'not produced by us');
    const missing = { ...planned('png'), relativePath: 'y.png', path: path.join(dir, 'y.png') };

    const plan = await planExistingFiles([png, webp, missing], 'skip', owner);
    expect(plan.settled).toEqual([
      expect.objectContaining({ ...owner, format: 'png', status: 'skipped', reason: 'exists' }),
    ]);
    expect(plan.toWrite).toEqual([webp, missing]);
    expect([plan.commitPolicy(webp), plan.commitPolicy(missing)]).toEqual(['overwrite', 'skip']);
  });

  it('fails existing files with "error" and never marks them stale', async () => {
    const png = planned('png');
    fs.writeFileSync(png.path, 'existing');
    const plan = await planExistingFiles([png], 'error', owner);
    expect(plan.toWrite).toEqual([]);
    expect(plan.settled).toEqual([
      expect.objectContaining({
        status: 'failed',
        error: expect.objectContaining({ code: 'FILE_EXISTS' }),
      }),
    ]);
    expect(plan.commitPolicy(png)).toBe('error');
  });
});

describe('exportImage', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-export-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const options = (
    formats: Array<'png' | 'webp' | 'avif'>,
    existingFiles: 'skip' | 'overwrite' | 'error' = 'skip'
  ) => ({
    url: 'https://example.com/',
    viewport: 'desktop',
    files: formats.map((format) => ({
      format,
      relativePath: `index-desktop.${format}`,
      path: path.join(dir, `index-desktop.${format}`),
      fingerprint: 'f'.repeat(64),
    })),
    quality: QUALITY,
    maxPixels: MAX_PIXELS,
    policy: () => existingFiles,
  });

  it('writes one file per format from the same capture, without intermediate files', async () => {
    const image = await pngImage(400, 300);
    const { files, aborted } = await exportImage(image, options(['png', 'webp', 'avif']));
    expect(aborted).toBe(false);

    expect(fs.readdirSync(dir).sort()).toEqual([
      'index-desktop.avif',
      'index-desktop.png',
      'index-desktop.webp',
    ]);
    for (const file of files) {
      expect(file.status).toBe('success');
      if (file.status !== 'success') continue;
      expect(file).toMatchObject({
        url: 'https://example.com/',
        viewport: 'desktop',
        width: 400,
        height: 300,
        replaced: false,
      });
      expect(file.bytes).toBe(fs.statSync(file.path).size);
      expect(await readFingerprint(file.path, file.format)).toBe('f'.repeat(64));
    }
  });

  it('reports conversion failures per format and keeps the other files', async () => {
    // Decoding for WebP/AVIF is bounded by maxPixels; the PNG capture is written as is.
    const image = await pngImage(1000, 2000);
    const { files } = await exportImage(image, {
      ...options(['png', 'webp', 'avif']),
      maxPixels: 1_000_000,
    });
    expect(files.map((f) => [f.format, f.status])).toEqual([
      ['png', 'success'],
      ['webp', 'failed'],
      ['avif', 'failed'],
    ]);
    const webp = files[1];
    expect(webp?.status === 'failed' && webp.error.code).toBe('EXPORT_FAILED');
    expect(fs.readdirSync(dir)).toEqual(['index-desktop.png']);
  });

  it('crops files beyond their format limit with a warning; PNG keeps everything', async () => {
    // WebP and AVIF encode at most 16383 px per side; PNG has no such limit.
    const tall = await pngImage(100, 17_000);
    const { files, warnings } = await exportImage(tall, options(['png', 'webp', 'avif']));
    expect(files.map((f) => f.status === 'success' && [f.format, f.width, f.height])).toEqual([
      ['png', 100, 17_000],
      ['webp', 100, 16_383],
      ['avif', 100, 16_383],
    ]);
    expect(warnings.map((w) => w.code)).toEqual(['EXPORT_TRUNCATED', 'EXPORT_TRUNCATED']);
    expect(warnings[0]!.message).toMatch(/webp: the image is 100×17000 px .* 16383 px/);
    const webp = await sharp(path.join(dir, 'index-desktop.webp')).metadata();
    expect([webp.width, webp.height]).toEqual([100, 16_383]);
  });

  it('downscales proportionally with Lanczos3, never enlarging', async () => {
    const image = await pngImage(400, 301);
    const { files } = await exportImage(image, {
      ...options(['png', 'webp']),
      transform: { scale: 0.5 },
    });
    expect(files.map((f) => f.status === 'success' && [f.width, f.height])).toEqual([
      [200, 151],
      [200, 151],
    ]);
    const expected = await sharp(image.buffer)
      .resize({ width: 200, height: 151, fit: 'fill', kernel: 'lanczos3' })
      .raw()
      .toBuffer();
    const actual = await sharp(path.join(dir, 'index-desktop.webp')).removeAlpha().raw().toBuffer();
    expect(actual.equals(expected)).toBe(true);
  });

  it('stops when aborted and reports the files committed before', async () => {
    const image = await pngImage(100, 100);
    expect(
      await exportImage(image, { ...options(['png', 'webp']), signal: AbortSignal.abort() })
    ).toEqual({ files: [], warnings: [], aborted: true });
    expect(fs.readdirSync(dir)).toEqual([]);

    const controller = new AbortController();
    const result = await exportImage(image, {
      ...options(['png', 'webp', 'avif']),
      policy: (file) => {
        if (file.format === 'webp') controller.abort(); // abort while exporting the 2nd file
        return 'skip';
      },
      signal: controller.signal,
    });
    expect(result.aborted).toBe(true);
    expect(result.files.map((f) => [f.format, f.status])).toEqual([['png', 'success']]);
    expect(fs.readdirSync(dir)).toEqual(['index-desktop.png']);
  });

  it('applies the existing-file policy at commit time', async () => {
    fs.writeFileSync(path.join(dir, 'index-desktop.png'), 'existing');
    const image = await pngImage(50, 50);

    const [skipped] = (await exportImage(image, options(['png'], 'skip'))).files;
    expect(skipped).toMatchObject({ status: 'skipped', reason: 'exists', bytes: 8 });
    const [conflict] = (await exportImage(image, options(['png'], 'error'))).files;
    expect(conflict?.status === 'failed' && conflict.error.code).toBe('FILE_EXISTS');
    expect(fs.readFileSync(path.join(dir, 'index-desktop.png'), 'utf8')).toBe('existing');

    const [written] = (await exportImage(image, options(['png'], 'overwrite'))).files;
    expect(written).toMatchObject({ status: 'success', replaced: true });
    const saved = fs.readFileSync(path.join(dir, 'index-desktop.png'));
    expect(readPngSize(saved)).toEqual({ width: 50, height: 50 });
  });

  it('refuses to replace symbolic links', async (ctx) => {
    symlinkOrSkip(
      path.join(os.tmpdir(), 'bc-elsewhere.png'),
      path.join(dir, 'index-desktop.png'),
      ctx
    );
    const [file] = (await exportImage(await pngImage(50, 50), options(['png'], 'overwrite'))).files;
    expect(file?.status === 'failed' && file.error.code).toBe('OUTPUT_PATH_REJECTED');
  });
});

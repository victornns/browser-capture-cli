import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeImage, exportImage } from '../../src/screenshot/export.js';
import { type CapturedImage, readPngSize } from '../../src/screenshot/image.js';

const QUALITY = { webp: 90, avif: 80 };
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
    })),
    quality: QUALITY,
    maxPixels: MAX_PIXELS,
    existingFiles,
  });

  it('writes one file per format from the same capture, without intermediate files', async () => {
    const image = await pngImage(400, 300);
    const files = await exportImage(image, options(['png', 'webp', 'avif']));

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
      });
      expect(file.bytes).toBe(fs.statSync(file.path).size);
    }
    expect(fs.readFileSync(path.join(dir, 'index-desktop.png')).equals(image.buffer)).toBe(true);
  });

  it('reports conversion failures per format and keeps the other files', async () => {
    // WebP and AVIF cannot encode images taller than ~16383 px; PNG can.
    const tall = await pngImage(100, 17_000);
    const files = await exportImage(tall, options(['png', 'webp', 'avif']));

    expect(files.map((f) => [f.format, f.status])).toEqual([
      ['png', 'success'],
      ['webp', 'failed'],
      ['avif', 'failed'],
    ]);
    const webp = files[1];
    expect(webp?.status === 'failed' && webp.error.code).toBe('EXPORT_FAILED');
    expect(fs.readdirSync(dir)).toEqual(['index-desktop.png']);
  });

  it('stops when aborted', async () => {
    const image = await pngImage(100, 100);
    await expect(
      exportImage(image, { ...options(['png', 'webp']), signal: AbortSignal.abort() })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('applies the existing-file policy at commit time', async () => {
    fs.writeFileSync(path.join(dir, 'index-desktop.png'), 'existing');
    const image = await pngImage(50, 50);

    const [skipped] = await exportImage(image, options(['png'], 'skip'));
    expect(skipped).toMatchObject({ status: 'skipped', reason: 'exists' });
    const [conflict] = await exportImage(image, options(['png'], 'error'));
    expect(conflict?.status === 'failed' && conflict.error.code).toBe('FILE_EXISTS');
    expect(fs.readFileSync(path.join(dir, 'index-desktop.png'), 'utf8')).toBe('existing');

    const [written] = await exportImage(image, options(['png'], 'overwrite'));
    expect(written?.status).toBe('success');
    expect(fs.readFileSync(path.join(dir, 'index-desktop.png')).equals(image.buffer)).toBe(true);
  });

  it('refuses to replace symbolic links', async () => {
    fs.symlinkSync(path.join(os.tmpdir(), 'bc-elsewhere.png'), path.join(dir, 'index-desktop.png'));
    const [file] = await exportImage(await pngImage(50, 50), options(['png'], 'overwrite'));
    expect(file?.status === 'failed' && file.error.code).toBe('OUTPUT_PATH_REJECTED');
  });
});

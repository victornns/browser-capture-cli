import type { Page } from 'puppeteer';
import sharp from 'sharp';
import { CAPTURE_TILE_MAX_HEIGHT } from '../config/defaults.js';
import type { ResolvedTargetSettings, Viewport } from '../config/types.js';
import { maxCssHeight } from '../config/viewports.js';
import { BrowserCaptureError, type CaptureWarning } from '../errors.js';
import { documentHeight } from './readiness.js';

export interface CapturedImage {
  /** PNG bytes from Chromium (single capture, or tiles stitched losslessly). */
  buffer: Buffer;
  /** Physical pixel dimensions. */
  width: number;
  height: number;
}

const PNG_SIGNATURE = '89504e470d0a1a0a';

/** Reads the dimensions from a PNG header; `undefined` when the data is not a PNG. */
export function readPngSize(buffer: Uint8Array): { width: number; height: number } | undefined {
  const data = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (data.length < 24 || data.subarray(0, 8).toString('hex') !== PNG_SIGNATURE) return undefined;
  if (data.subarray(12, 16).toString('latin1') !== 'IHDR') return undefined;
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

/**
 * CSS height of one capture tile: the tallest whose physical height is a whole number of pixels
 * within {@link CAPTURE_TILE_MAX_HEIGHT}, so tiles join without gaps or overlaps.
 */
export function tileCssHeight(deviceScaleFactor: number): number {
  const max = Math.floor(CAPTURE_TILE_MAX_HEIGHT / deviceScaleFactor);
  for (let height = max; height > max - 1000 && height > 0; height--) {
    if (Number.isInteger(height * deviceScaleFactor)) return height;
  }
  return max;
}

/**
 * Captures the page once as PNG: the viewport, or the full page clipped to the capture limits.
 * Full pages taller than one Chromium capture allows are captured in tiles and stitched
 * losslessly. The viewport is never resized, so `100vh` layouts keep their real height.
 */
export async function captureImage(
  page: Page,
  viewport: Viewport,
  settings: ResolvedTargetSettings,
  warn: (warning: CaptureWarning) => void
): Promise<CapturedImage> {
  let buffer: Buffer;

  if (settings.fullPage) {
    const pageHeight = await documentHeight(page);
    const limit = maxCssHeight(viewport, settings.limits);
    const height = Math.min(pageHeight, limit);
    if (pageHeight > limit) {
      const scale = viewport.deviceScaleFactor;
      warn({
        code: 'PAGE_TRUNCATED',
        message:
          `Page is ${pageHeight}px tall; captured the first ${limit}px ` +
          `(${Math.round(limit * scale)} physical px at scale ${scale}; ` +
          'raise limits.maxHeight / limits.maxPixels or lower deviceScaleFactor)',
      });
    }
    const tile = tileCssHeight(viewport.deviceScaleFactor);
    const shoot = async (y: number, h: number) =>
      Buffer.from(
        await page.screenshot({
          type: 'png',
          clip: { x: 0, y, width: viewport.width, height: h },
          captureBeyondViewport: true,
        })
      );
    if (height <= tile) {
      buffer = await shoot(0, height);
    } else {
      const tiles: Array<{ input: Buffer; top: number; left: number }> = [];
      let top = 0;
      let width = 0;
      for (let y = 0; y < height; y += tile) {
        const input = await shoot(y, Math.min(tile, height - y));
        const size = readPngSize(input);
        if (!size)
          throw new BrowserCaptureError('Chromium returned an invalid PNG', 'CAPTURE_FAILED');
        tiles.push({ input, top, left: 0 });
        top += size.height;
        width = size.width;
      }
      // Keep Chromium's channel layout (RGB unless the page is transparent).
      const { channels } = await sharp(tiles[0]!.input).metadata();
      let stitched = sharp({
        create: { width, height: top, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
      }).composite(tiles);
      if (channels === 3) stitched = stitched.removeAlpha();
      buffer = await stitched.png().toBuffer();
    }
  } else {
    buffer = Buffer.from(await page.screenshot({ type: 'png', captureBeyondViewport: false }));
  }

  const size = readPngSize(buffer);
  if (!size || size.width === 0 || size.height === 0) {
    throw new BrowserCaptureError('Chromium returned an invalid or empty PNG', 'CAPTURE_FAILED');
  }
  return { buffer, ...size };
}

import type { Page } from 'puppeteer';
import type { ResolvedTargetSettings, Viewport } from '../config/types.js';
import { maxCssHeight } from '../config/viewports.js';
import { BrowserCaptureError, type CaptureWarning } from '../errors.js';
import { documentHeight } from './readiness.js';

export interface CapturedImage {
  /** PNG bytes straight from Chromium (single capture). */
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
 * Captures the page once as PNG: the viewport, or the full page clipped to the limits.
 * The viewport is never resized, so `100vh` layouts keep their real height.
 */
export async function captureImage(
  page: Page,
  viewport: Viewport,
  settings: ResolvedTargetSettings,
  warn: (warning: CaptureWarning) => void
): Promise<CapturedImage> {
  let data: Uint8Array;

  if (settings.fullPage) {
    const pageHeight = await documentHeight(page);
    const limit = maxCssHeight(viewport, settings.limits);
    const height = Math.min(pageHeight, limit);
    if (pageHeight > limit) {
      warn({
        code: 'PAGE_TRUNCATED',
        message: `Page is ${pageHeight}px tall; captured the first ${limit}px (limits.maxHeight / limits.maxPixels)`,
      });
    }
    data = await page.screenshot({
      type: 'png',
      clip: { x: 0, y: 0, width: viewport.width, height },
      captureBeyondViewport: true,
    });
  } else {
    data = await page.screenshot({ type: 'png', captureBeyondViewport: false });
  }

  const buffer = Buffer.from(data);
  const size = readPngSize(buffer);
  if (!size || size.width === 0 || size.height === 0) {
    throw new BrowserCaptureError('Chromium returned an invalid or empty PNG', 'CAPTURE_FAILED');
  }
  return { buffer, ...size };
}

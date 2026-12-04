import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { AVIF_CHROMA_SUBSAMPLING, JPEG_CHROMA_SUBSAMPLING } from '../config/defaults.js';
import { outputScale } from '../config/viewports.js';
import type {
  ImageFormat,
  QualitySettings,
  ResizeSettings,
  ResolvedTargetSettings,
  Viewport,
} from '../config/types.js';

/**
 * Capture fingerprints: a hash of everything that determines the pixels of an output file
 * (URL, emulation, capture and output scale, rendering options, format and quality), embedded in the file as XMP.
 *
 * With `existingFiles: 'skip'`, an existing file is only reused when its fingerprint matches
 * the current settings; files produced with other settings (or without a fingerprint) are
 * captured again and replaced. The fingerprint is a SHA-256 digest: it reveals nothing about
 * the settings or the URL. Timeouts, retries and the browser version are not part of it.
 */

/** Bump when the capture pipeline changes in a way that alters the output. */
const RENDER_VERSION = 2;
const XMP_NAMESPACE = 'urn:browser-capture:1.0';
const XMP_KEYWORD = 'XML:com.adobe.xmp';

function qualityKey(format: ImageFormat, quality: Required<QualitySettings>) {
  return format === 'webp'
    ? { webp: quality.webp }
    : format === 'avif'
      ? { avif: quality.avif, chroma: AVIF_CHROMA_SUBSAMPLING }
      : format === 'jpeg'
        ? { jpeg: quality.jpeg, chroma: JPEG_CHROMA_SUBSAMPLING }
        : null;
}

/**
 * Fingerprint of a converted file: the source content (SHA-256), the output format and
 * quality, and the resize settings. Same scheme and embedding as capture fingerprints.
 */
export function convertFingerprint(
  sourceSha256: string,
  format: ImageFormat,
  quality: Required<QualitySettings>,
  resize: ResizeSettings
): string {
  const input = {
    v: RENDER_VERSION,
    convert: sourceSha256,
    resize: {
      width: resize.width ?? null,
      height: resize.height ?? null,
      upscale: resize.upscale ?? false,
    },
    format,
    quality: qualityKey(format, quality),
  };
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export function captureFingerprint(
  url: string,
  viewport: Viewport,
  settings: ResolvedTargetSettings,
  format: ImageFormat
): string {
  const input = {
    v: RENDER_VERSION,
    url,
    viewport: {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.deviceScaleFactor,
      outputScaleFactor: outputScale(viewport),
      emulation: viewport.emulation,
      isMobile: viewport.isMobile,
      hasTouch: viewport.hasTouch,
      device: viewport.device ?? null,
    },
    userAgent: viewport.userAgent ?? settings.userAgent ?? null,
    fullPage: settings.fullPage,
    autoScroll: settings.autoScroll,
    waitForFonts: settings.waitForFonts,
    waitForImages: settings.waitForImages,
    delay: settings.delay,
    waitForSelector: settings.waitForSelector ?? null,
    hideSelectors: settings.hideSelectors,
    removeSelectors: settings.removeSelectors,
    animations: settings.animations,
    colorScheme: settings.colorScheme,
    maxHeight: settings.limits.maxHeight,
    maxPixels: settings.limits.maxPixels,
    allowPrivateNetwork: settings.network.allowPrivateNetwork,
    format,
    quality: qualityKey(format, settings.quality),
  };
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export function fingerprintXmp(fingerprint: string): string {
  return (
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    `<rdf:Description rdf:about="" xmlns:bc="${XMP_NAMESPACE}" bc:fingerprint="${fingerprint}"/>` +
    '</rdf:RDF></x:xmpmeta>'
  );
}

const PNG_IHDR_END = 8 + 4 + 4 + 13 + 4; // signature + IHDR (length, type, data, CRC)

/** Inserts an XMP `iTXt` chunk right after IHDR, leaving the image data untouched. */
export function embedPngXmp(png: Buffer, xmp: string): Buffer {
  // keyword \0, compression flag 0, method 0, empty language tag \0, empty translation \0
  const data = Buffer.concat([
    Buffer.from(`${XMP_KEYWORD}\0\0\0\0\0`, 'latin1'),
    Buffer.from(xmp, 'utf8'),
  ]);
  const typeAndData = Buffer.concat([Buffer.from('iTXt', 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([
    png.subarray(0, PNG_IHDR_END),
    length,
    typeAndData,
    crc,
    png.subarray(PNG_IHDR_END),
  ]);
}

const PNG_HEAD_BYTES = 64 * 1024;
const MAX_SCAN_BYTES = 64 * 1024 * 1024;

/**
 * Reads the fingerprint embedded in an output file; `undefined` when absent or unreadable.
 * The XMP packet is stored uncompressed: right after IHDR in PNG, in a metadata chunk/item in
 * WebP and AVIF.
 */
export async function readFingerprint(
  file: string,
  format: ImageFormat
): Promise<string | undefined> {
  try {
    const handle = await open(file, 'r');
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, format === 'png' ? PNG_HEAD_BYTES : MAX_SCAN_BYTES);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, 0);
      const text = buffer.toString('latin1', 0, bytesRead);
      if (!text.includes(XMP_NAMESPACE)) return undefined;
      return /\bbc:fingerprint="([0-9a-f]{64})"/.exec(text)?.[1];
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

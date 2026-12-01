import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { AVIF_CHROMA_SUBSAMPLING } from '../config/defaults.js';
import type { ImageFormat, QualitySettings } from '../config/types.js';
import { type OperationError, toOperationError } from '../errors.js';
import { resolveOutputFile } from '../security/output.js';
import type { CapturedImage } from './image.js';

interface FileBase {
  url: string;
  viewport: string;
  format: ImageFormat;
}

export interface FileSuccess extends FileBase {
  status: 'success';
  /** Absolute path. */
  path: string;
  /** Physical pixel dimensions. */
  width: number;
  height: number;
  bytes: number;
}

export interface FileFailure extends FileBase {
  status: 'failed';
  error: OperationError;
}

export type FileResult = FileSuccess | FileFailure;

/**
 * Encodes the captured PNG into another format. PNG is returned untouched.
 * No resizing: output dimensions always equal the capture.
 */
export async function encodeImage(
  png: Buffer,
  format: ImageFormat,
  quality: Required<QualitySettings>,
  maxPixels: number
): Promise<Buffer> {
  if (format === 'png') return png;
  const image = sharp(png, { limitInputPixels: maxPixels });
  return format === 'webp'
    ? image.webp({ quality: quality.webp }).toBuffer()
    : image.avif({ quality: quality.avif, chromaSubsampling: AVIF_CHROMA_SUBSAMPLING }).toBuffer();
}

export interface ExportOptions {
  url: string;
  viewport: string;
  formats: ImageFormat[];
  quality: Required<QualitySettings>;
  maxPixels: number;
  outputDir: string;
  /** Reserved file name without extension. */
  stem: string;
  signal?: AbortSignal;
}

/**
 * Derives every requested format from the single PNG capture and writes only the final files.
 * Each format succeeds or fails independently.
 */
export async function exportImage(
  image: CapturedImage,
  options: ExportOptions
): Promise<FileResult[]> {
  const results: FileResult[] = [];

  for (const format of options.formats) {
    options.signal?.throwIfAborted();
    const base: FileBase = { url: options.url, viewport: options.viewport, format };
    try {
      const data = await encodeImage(image.buffer, format, options.quality, options.maxPixels);
      options.signal?.throwIfAborted();
      const path = await resolveOutputFile(options.outputDir, `${options.stem}.${format}`);
      await writeFile(path, data);
      results.push({
        ...base,
        status: 'success',
        path,
        width: image.width,
        height: image.height,
        bytes: data.length,
      });
    } catch (error) {
      options.signal?.throwIfAborted();
      results.push({ ...base, status: 'failed', error: toOperationError(error, 'EXPORT_FAILED') });
    }
  }

  return results;
}

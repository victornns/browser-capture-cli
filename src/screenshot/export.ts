import sharp from 'sharp';
import { AVIF_CHROMA_SUBSAMPLING } from '../config/defaults.js';
import type { ExistingFilesPolicy, ImageFormat, QualitySettings } from '../config/types.js';
import { type OperationError, toOperationError } from '../errors.js';
import { commitFile } from '../security/output.js';
import type { CapturedImage } from './image.js';

interface FileBase {
  url: string;
  viewport: string;
  format: ImageFormat;
  /** Absolute path (planned path for failures). */
  path: string;
  /** Path relative to the output root, with forward slashes. */
  relativePath: string;
}

export interface FileSuccess extends FileBase {
  status: 'success';
  /** Physical pixel dimensions. */
  width: number;
  height: number;
  bytes: number;
}

/** The file already existed and was kept (`existingFiles: 'skip'`). */
export interface FileSkipped extends FileBase {
  status: 'skipped';
  reason: 'exists';
  bytes: number;
}

export interface FileFailure extends FileBase {
  status: 'failed';
  error: OperationError;
}

export type FileResult = FileSuccess | FileSkipped | FileFailure;

export interface PlannedFile {
  format: ImageFormat;
  path: string;
  relativePath: string;
}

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
  files: PlannedFile[];
  quality: Required<QualitySettings>;
  maxPixels: number;
  existingFiles: ExistingFilesPolicy;
  signal?: AbortSignal;
}

/**
 * Derives each planned format from the single PNG capture, one at a time (only one encoded
 * buffer is alive at once), and commits it atomically. Formats succeed or fail independently.
 */
export async function exportImage(
  image: CapturedImage,
  options: ExportOptions
): Promise<FileResult[]> {
  const results: FileResult[] = [];

  for (const file of options.files) {
    options.signal?.throwIfAborted();
    const base: FileBase = { url: options.url, viewport: options.viewport, ...file };
    try {
      const data = await encodeImage(image.buffer, file.format, options.quality, options.maxPixels);
      options.signal?.throwIfAborted();
      const outcome = await commitFile(file.path, data, options.existingFiles);
      if (outcome === 'written') {
        results.push({
          ...base,
          status: 'success',
          width: image.width,
          height: image.height,
          bytes: data.length,
        });
      } else if (options.existingFiles === 'skip') {
        results.push({ ...base, status: 'skipped', reason: 'exists', bytes: 0 });
      } else {
        results.push({ ...base, status: 'failed', error: fileExistsError(file.relativePath) });
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      results.push({ ...base, status: 'failed', error: toOperationError(error, 'EXPORT_FAILED') });
    }
  }

  return results;
}

export function fileExistsError(relativePath: string): OperationError {
  return {
    code: 'FILE_EXISTS',
    message: `File already exists: ${relativePath} (existingFiles: "error")`,
  };
}

import sharp from 'sharp';
import { AVIF_CHROMA_SUBSAMPLING } from '../config/defaults.js';
import type { ExistingFilesPolicy, ImageFormat, QualitySettings } from '../config/types.js';
import { type OperationError, toOperationError } from '../errors.js';
import { commitFile, existingFileSize } from '../security/output.js';
import { embedPngXmp, fingerprintXmp } from './fingerprint.js';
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
  /**
   * An existing file was replaced: `existingFiles: 'overwrite'`, or `skip` with a file that
   * was produced with different settings.
   */
  replaced: boolean;
}

/**
 * The file already existed with the same capture settings and was kept
 * (`existingFiles: 'skip'`).
 */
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
  /** Capture fingerprint embedded in the file (see `fingerprint.ts`). */
  fingerprint: string;
}

/**
 * Encodes the captured PNG into a format. No resizing: output dimensions always equal the
 * capture. PNG keeps Chromium's image data untouched; with `fingerprint`, an XMP packet with
 * it is embedded in every format.
 */
export async function encodeImage(
  png: Buffer,
  format: ImageFormat,
  quality: Required<QualitySettings>,
  maxPixels: number,
  fingerprint?: string
): Promise<Buffer> {
  const xmp = fingerprint ? fingerprintXmp(fingerprint) : undefined;
  if (format === 'png') return xmp ? embedPngXmp(png, xmp) : png;
  let image = sharp(png, { limitInputPixels: maxPixels });
  image =
    format === 'webp'
      ? image.webp(
          quality.webp === 'lossless' ? { lossless: true, exact: true } : { quality: quality.webp }
        )
      : image.avif({ quality: quality.avif, chromaSubsampling: AVIF_CHROMA_SUBSAMPLING });
  if (xmp) image = image.withXmp(xmp);
  return image.toBuffer();
}

export interface ExportOptions {
  url: string;
  viewport: string;
  files: PlannedFile[];
  quality: Required<QualitySettings>;
  maxPixels: number;
  /** Commit policy per file (`overwrite` for stale files under `skip`). */
  policy: (file: PlannedFile) => ExistingFilesPolicy;
  signal?: AbortSignal;
}

export interface ExportResult {
  /** One result per file that was processed, in order. */
  files: FileResult[];
  /** Set when `signal` aborted: the remaining files were not processed. */
  aborted: boolean;
}

/**
 * Derives each planned format from the single PNG capture, one at a time (only one encoded
 * buffer is alive at once), and commits it atomically. Formats succeed or fail independently.
 * An abort stops before the next file; files already committed are reported.
 */
export async function exportImage(
  image: CapturedImage,
  options: ExportOptions
): Promise<ExportResult> {
  const files: FileResult[] = [];

  for (const file of options.files) {
    if (options.signal?.aborted) return { files, aborted: true };
    const { fingerprint: _fingerprint, ...planned } = file;
    const base: FileBase = { url: options.url, viewport: options.viewport, ...planned };
    const policy = options.policy(file);
    try {
      const data = await encodeImage(
        image.buffer,
        file.format,
        options.quality,
        options.maxPixels,
        file.fingerprint
      );
      if (options.signal?.aborted) return { files, aborted: true };
      const outcome = await commitFile(file.path, data, policy);
      if (outcome !== 'exists') {
        files.push({
          ...base,
          status: 'success',
          width: image.width,
          height: image.height,
          bytes: data.length,
          replaced: outcome === 'replaced',
        });
      } else if (policy === 'skip') {
        // Created concurrently by another process after the existing-files check.
        const bytes = (await existingFileSize(file.path).catch(() => undefined)) ?? 0;
        files.push({ ...base, status: 'skipped', reason: 'exists', bytes });
      } else {
        files.push({ ...base, status: 'failed', error: fileExistsError(file.relativePath) });
      }
    } catch (error) {
      if (options.signal?.aborted) return { files, aborted: true };
      files.push({ ...base, status: 'failed', error: toOperationError(error, 'EXPORT_FAILED') });
    }
  }

  return { files, aborted: false };
}

export function fileExistsError(relativePath: string): OperationError {
  return {
    code: 'FILE_EXISTS',
    message: `File already exists: ${relativePath} (existingFiles: "error")`,
  };
}

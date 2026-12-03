import sharp from 'sharp';
import { AVIF_CHROMA_SUBSAMPLING, WEBP_LOSSLESS_EFFORT } from '../config/defaults.js';
import type {
  ExistingFilesPolicy,
  ImageFormat,
  QualitySettings,
  ResizeSettings,
} from '../config/types.js';
import { type OperationError, toOperationError } from '../errors.js';
import { commitFile, existingFileSize } from '../security/output.js';
import { embedPngXmp, fingerprintXmp, readFingerprint } from './fingerprint.js';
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
 * Changes applied while encoding. Without it, PNG data is written untouched (capture); with it
 * (`convert`), every format, PNG included, is encoded by Sharp.
 */
export interface ImageTransform {
  resize?: ResizeSettings;
}

interface Encoded {
  data: Buffer;
  /** Output dimensions; absent when the PNG was passed through unchanged. */
  width?: number;
  height?: number;
}

async function encode(
  input: Buffer,
  format: ImageFormat,
  quality: Required<QualitySettings>,
  maxPixels: number,
  fingerprint?: string,
  transform?: ImageTransform
): Promise<Encoded> {
  const xmp = fingerprint ? fingerprintXmp(fingerprint) : undefined;
  if (format === 'png' && !transform) return { data: xmp ? embedPngXmp(input, xmp) : input };

  let image = sharp(input, { limitInputPixels: maxPixels });
  const resize = transform?.resize;
  if (resize?.width || resize?.height) {
    image = image.resize({
      width: resize.width,
      height: resize.height,
      fit: 'inside',
      withoutEnlargement: !resize.upscale,
    });
  }
  if (format === 'png') {
    image = image.png({ compressionLevel: 9, adaptiveFiltering: true });
  } else if (format === 'webp') {
    image = image.webp(
      quality.webp === 'lossless'
        ? { lossless: true, exact: true, effort: WEBP_LOSSLESS_EFFORT }
        : { quality: quality.webp }
    );
  } else if (format === 'jpeg') {
    // No alpha channel: transparency is flattened onto white.
    image = image
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: quality.jpeg, chromaSubsampling: '4:4:4' });
  } else {
    image = image.avif({ quality: quality.avif, chromaSubsampling: AVIF_CHROMA_SUBSAMPLING });
  }
  if (xmp && format !== 'png') image = image.withXmp(xmp);
  const { data, info } = await image.toBuffer({ resolveWithObject: true });
  return {
    data: xmp && format === 'png' ? embedPngXmp(data, xmp) : data,
    width: info.width,
    height: info.height,
  };
}

/**
 * Encodes an image into a format. Without `transform`, no resizing happens: output
 * dimensions always equal the capture, and PNG keeps Chromium's image data untouched. With
 * `fingerprint`, an XMP packet with it is embedded in every format. Lossless PNG and WebP
 * keep every pixel.
 */
export async function encodeImage(
  input: Buffer,
  format: ImageFormat,
  quality: Required<QualitySettings>,
  maxPixels: number,
  fingerprint?: string,
  transform?: ImageTransform
): Promise<Buffer> {
  return (await encode(input, format, quality, maxPixels, fingerprint, transform)).data;
}

export type ExistingState =
  | { action: 'write'; stale: boolean }
  | { action: 'skip'; bytes: number }
  | { action: 'fail'; error: OperationError };

/**
 * Applies the existing-files policy to a planned file before any work is done. With `skip`,
 * an existing file is kept only when its fingerprint matches (otherwise it is `stale` and
 * will be replaced).
 */
export async function checkExisting(
  file: PlannedFile,
  policy: ExistingFilesPolicy
): Promise<ExistingState> {
  try {
    const size = await existingFileSize(file.path);
    if (size === undefined || policy === 'overwrite') return { action: 'write', stale: false };
    if (policy === 'skip') {
      return (await readFingerprint(file.path, file.format)) === file.fingerprint
        ? { action: 'skip', bytes: size }
        : { action: 'write', stale: true };
    }
    return { action: 'fail', error: fileExistsError(file.relativePath) };
  } catch (error) {
    return { action: 'fail', error: toOperationError(error, 'OUTPUT_PATH_REJECTED') };
  }
}

export interface ExportOptions {
  url: string;
  viewport: string;
  files: PlannedFile[];
  quality: Required<QualitySettings>;
  maxPixels: number;
  /** Resize and re-encode PNG (see {@link ImageTransform}). */
  transform?: ImageTransform;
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
 * Derives each planned format from the single source image, one at a time (only one encoded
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
      const { data, width, height } = await encode(
        image.buffer,
        file.format,
        options.quality,
        options.maxPixels,
        file.fingerprint,
        options.transform
      );
      if (options.signal?.aborted) return { files, aborted: true };
      const outcome = await commitFile(file.path, data, policy);
      if (outcome !== 'exists') {
        files.push({
          ...base,
          status: 'success',
          width: width ?? image.width,
          height: height ?? image.height,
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

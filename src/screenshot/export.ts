import sharp from 'sharp';
import {
  AVIF_CHROMA_SUBSAMPLING,
  FORMAT_MAX_DIMENSION,
  JPEG_CHROMA_SUBSAMPLING,
  WEBP_LOSSLESS_EFFORT,
} from '../config/defaults.js';
import type {
  ExistingFilesPolicy,
  ImageFormat,
  QualitySettings,
  ResizeSettings,
} from '../config/types.js';
import { type CaptureWarning, type OperationError, toOperationError } from '../errors.js';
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
 * Changes applied while encoding. Without it, PNG data is written untouched (capture at its
 * physical resolution); with it, every format, PNG included, is encoded by Sharp.
 */
export interface ImageTransform {
  /** Proportional resize to a bounding box (`convert`). */
  resize?: ResizeSettings;
  /** Proportional downscale factor (`≤ 1`), e.g. `0.5` for a 2× capture exported at 1×. */
  scale?: number;
}

/** Output size of `transform` applied to a `width` × `height` image (never enlarges unless asked). */
export function transformedSize(
  width: number,
  height: number,
  transform?: ImageTransform
): { width: number; height: number } {
  let factor = Math.min(transform?.scale ?? 1, 1);
  const resize = transform?.resize;
  if (resize?.width || resize?.height) {
    factor = Math.min(
      resize.width ? resize.width / width : Infinity,
      resize.height ? resize.height / height : Infinity
    );
    if (!resize.upscale) factor = Math.min(factor, 1);
  }
  if (factor === 1) return { width, height };
  return {
    width: Math.max(1, Math.round(width * factor)),
    height: Math.max(1, Math.round(height * factor)),
  };
}

interface Encoded {
  data: Buffer;
  width: number;
  height: number;
  /** Size before cropping to the format's maximum dimension. */
  truncatedFrom?: { width: number; height: number };
}

async function encode(
  source: CapturedImage,
  format: ImageFormat,
  quality: Required<QualitySettings>,
  maxPixels: number,
  fingerprint?: string,
  transform?: ImageTransform
): Promise<Encoded> {
  const xmp = fingerprint ? fingerprintXmp(fingerprint) : undefined;
  const limit = FORMAT_MAX_DIMENSION[format];
  const size = transformedSize(source.width, source.height, transform);
  const fits = size.width <= limit && size.height <= limit;
  if (format === 'png' && !transform && fits) {
    return { data: xmp ? embedPngXmp(source.buffer, xmp) : source.buffer, ...size };
  }

  let image = sharp(source.buffer, { limitInputPixels: maxPixels });
  if (size.width !== source.width || size.height !== source.height) {
    image = image.resize({ ...size, fit: 'fill', kernel: 'lanczos3' });
  }
  // Formats with a size limit keep the top-left part, reported as a warning by the caller.
  const output = { width: Math.min(size.width, limit), height: Math.min(size.height, limit) };
  if (!fits) image = image.extract({ left: 0, top: 0, ...output });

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
      .jpeg({ quality: quality.jpeg, chromaSubsampling: JPEG_CHROMA_SUBSAMPLING });
  } else {
    image = image.avif({ quality: quality.avif, chromaSubsampling: AVIF_CHROMA_SUBSAMPLING });
  }
  if (xmp && format !== 'png') image = image.withXmp(xmp);
  const { data, info } = await image.toBuffer({ resolveWithObject: true });
  return {
    data: xmp && format === 'png' ? embedPngXmp(data, xmp) : data,
    width: info.width,
    height: info.height,
    ...(fits ? {} : { truncatedFrom: size }),
  };
}

/**
 * Encodes an image into a format. Without `transform`, no resizing happens: output
 * dimensions equal the input, and PNG keeps Chromium's image data untouched. With
 * `fingerprint`, an XMP packet with it is embedded in every format. Lossless PNG and WebP
 * keep every pixel. Images beyond the format's maximum dimension keep their top-left part.
 */
export async function encodeImage(
  input: Buffer,
  format: ImageFormat,
  quality: Required<QualitySettings>,
  maxPixels: number,
  fingerprint?: string,
  transform?: ImageTransform
): Promise<Buffer> {
  const { width, height } = await sharp(input, { limitInputPixels: maxPixels }).metadata();
  const source = { buffer: input, width: width!, height: height! };
  return (await encode(source, format, quality, maxPixels, fingerprint, transform)).data;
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

export interface ExistingFilesPlan {
  /** Files that still need encoding and committing. */
  toWrite: PlannedFile[];
  /** Files settled before any work: kept (`skip`, fingerprint matches) or failed. */
  settled: FileResult[];
  /** Commit policy per file: stale files found under `skip` are replaced. */
  commitPolicy: (file: PlannedFile) => ExistingFilesPolicy;
}

/** Applies {@link checkExisting} to every planned file (shared by capture and convert). */
export async function planExistingFiles(
  files: PlannedFile[],
  policy: ExistingFilesPolicy,
  owner: Pick<FileBase, 'url' | 'viewport'>
): Promise<ExistingFilesPlan> {
  const toWrite: PlannedFile[] = [];
  const settled: FileResult[] = [];
  const stale = new Set<PlannedFile>();
  for (const file of files) {
    const { fingerprint: _fingerprint, ...fields } = file;
    const base: FileBase = { ...owner, ...fields };
    const state = await checkExisting(file, policy);
    if (state.action === 'write') {
      if (state.stale) stale.add(file);
      toWrite.push(file);
    } else if (state.action === 'skip') {
      settled.push({ ...base, status: 'skipped', reason: 'exists', bytes: state.bytes });
    } else {
      settled.push({ ...base, status: 'failed', error: state.error });
    }
  }
  return {
    toWrite,
    settled,
    commitPolicy: (file) => (stale.has(file) ? 'overwrite' : policy),
  };
}

/**
 * One error for several failed files: their common code (or `EXPORT_FAILED` when they
 * differ) and every message, prefixed by its format.
 */
export function combinedFileError(
  failures: ReadonlyArray<Pick<FileFailure, 'format' | 'error'>>
): OperationError {
  const code = failures.every((f) => f.error.code === failures[0]!.error.code)
    ? failures[0]!.error.code
    : 'EXPORT_FAILED';
  return { code, message: failures.map((f) => `${f.format}: ${f.error.message}`).join('; ') };
}

export interface ExportOptions {
  url: string;
  viewport: string;
  files: PlannedFile[];
  quality: Required<QualitySettings>;
  maxPixels: number;
  /** Resize/downscale and re-encode PNG (see {@link ImageTransform}). */
  transform?: ImageTransform;
  /** Commit policy per file (see {@link ExistingFilesPlan.commitPolicy}). */
  policy: (file: PlannedFile) => ExistingFilesPolicy;
  signal?: AbortSignal;
}

export interface ExportResult {
  /** One result per file that was processed, in order. */
  files: FileResult[];
  /** `EXPORT_TRUNCATED` for files cropped to their format's maximum dimension. */
  warnings: CaptureWarning[];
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
  const warnings: CaptureWarning[] = [];

  for (const file of options.files) {
    if (options.signal?.aborted) return { files, warnings, aborted: true };
    const { fingerprint: _fingerprint, ...planned } = file;
    const base: FileBase = { url: options.url, viewport: options.viewport, ...planned };
    const policy = options.policy(file);
    try {
      const { data, width, height, truncatedFrom } = await encode(
        image,
        file.format,
        options.quality,
        options.maxPixels,
        file.fingerprint,
        options.transform
      );
      if (options.signal?.aborted) return { files, warnings, aborted: true };
      const outcome = await commitFile(file.path, data, policy);
      if (outcome !== 'exists' && truncatedFrom) {
        const limit = FORMAT_MAX_DIMENSION[file.format];
        warnings.push({
          code: 'EXPORT_TRUNCATED',
          message:
            `${file.format}: the image is ${truncatedFrom.width}×${truncatedFrom.height} px and ` +
            `${file.format.toUpperCase()} encodes at most ${limit} px per side; kept the top-left ` +
            `${width}×${height} px (use PNG or a lower outputScaleFactor for the whole page)`,
        });
      }
      if (outcome !== 'exists') {
        files.push({
          ...base,
          status: 'success',
          width,
          height,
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
      if (options.signal?.aborted) return { files, warnings, aborted: true };
      files.push({ ...base, status: 'failed', error: toOperationError(error, 'EXPORT_FAILED') });
    }
  }

  return { files, warnings, aborted: false };
}

export function fileExistsError(relativePath: string): OperationError {
  return {
    code: 'FILE_EXISTS',
    message: `File already exists: ${relativePath} (existingFiles: "error")`,
  };
}

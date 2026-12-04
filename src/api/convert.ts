import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import sharp from 'sharp';
import {
  DEFAULT_TARGET_SETTINGS,
  FORMAT_LABELS,
  FORMAT_MAX_DIMENSION,
  IMAGE_FORMATS,
  SOURCE_EXTENSIONS,
} from '../config/defaults.js';
import { resolveConvertSettings } from '../config/resolve.js';
import { parseConfig, parseConvertOptions } from '../config/schema.js';
import type { ImageFormat, ResolvedConvertSettings } from '../config/types.js';
import {
  type CaptureWarning,
  errorMessage,
  InputError,
  type OperationError,
  toOperationError,
} from '../errors.js';
import {
  combinedFileError,
  exportImage,
  type FileResult,
  type PlannedFile,
  planExistingFiles,
  transformedSize,
} from '../screenshot/export.js';
import { convertFingerprint } from '../screenshot/fingerprint.js';
import { convertBaseName, OutputRegistry, type OutputPlan } from '../screenshot/naming.js';
import { ensureOutputDirectory, resolveOutputPath } from '../security/output.js';
import { buildConvertManifest, createRunId, writeManifest } from './manifest.js';
import { runQueue } from './queue.js';
import type {
  ConvertFileResult,
  ConvertImageResult,
  ConvertOptions,
  ConvertResult,
  RunWarning,
  TargetRejection,
} from './types.js';

interface SourceImage {
  /** Absolute path. */
  path: string;
  /** Directories below the output root (directory inputs keep their structure). */
  directory: string[];
  /** File name without extension. */
  stem: string;
  /** Path shown in manifests: relative to its input directory, or the file name. */
  label: string;
}

interface ConvertJob extends SourceImage {
  plan: OutputPlan;
}

const MAX_PIXELS = DEFAULT_TARGET_SETTINGS.limits.maxPixels;

const invalidImage = (message: string): OperationError => ({ code: 'INVALID_IMAGE', message });

/** "PNG", "PNG or WebP", "PNG, WebP or AVIF": the accepted source formats, in canonical order. */
function describeFormats(formats: readonly ImageFormat[]): string {
  const labels = IMAGE_FORMATS.filter((format) => formats.includes(format)).map(
    (format) => FORMAT_LABELS[format]
  );
  return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}` : labels[0]!;
}

/** Whether a file name has the extension of one of the selected source formats. */
function sourceFilter(formats: readonly ImageFormat[]): (file: string) => boolean {
  const extensions = new Set(formats.flatMap((format) => SOURCE_EXTENSIONS[format]));
  return (file) => extensions.has(path.extname(file).toLowerCase());
}

/** Images below `root`, sorted by name; symbolic links are not followed. */
async function scanDirectory(
  root: string,
  recursive: boolean,
  skip: string,
  isConvertible: (file: string) => boolean
): Promise<SourceImage[]> {
  const found: SourceImage[] = [];
  const walk = async (directory: string, relative: string[]): Promise<void> => {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isFile() && isConvertible(entry.name)) {
        found.push({
          path: full,
          directory: relative,
          stem: path.basename(entry.name, path.extname(entry.name)),
          label: [...relative, entry.name].join('/'),
        });
      } else if (recursive && entry.isDirectory() && full !== skip) {
        await walk(full, [...relative, entry.name]);
      }
    }
  };
  await walk(root, []);
  return found;
}

/** Expands files and directories into source images; unusable inputs are rejected, not thrown. */
async function collectSources(
  inputs: string[],
  settings: ResolvedConvertSettings,
  outputDir: string
): Promise<{ sources: SourceImage[]; rejected: TargetRejection[] }> {
  const sources: SourceImage[] = [];
  const rejected: TargetRejection[] = [];
  const seen = new Set<string>();
  const isConvertible = sourceFilter(settings.sourceFormats);
  const accepted = describeFormats(settings.sourceFormats);

  for (const input of inputs) {
    const absolute = path.resolve(input);
    const reject = (message: string) => rejected.push({ input, error: invalidImage(message) });
    try {
      const info = await stat(absolute);
      let found: SourceImage[];
      if (info.isDirectory()) {
        found = await scanDirectory(absolute, settings.recursive, outputDir, isConvertible);
        if (found.length === 0) {
          reject(
            `No ${accepted} images found` +
              (settings.recursive ? '' : ' (use recursive mode to search subdirectories)')
          );
          continue;
        }
      } else if (info.isFile() && isConvertible(absolute)) {
        const ext = path.extname(absolute);
        found = [
          {
            path: absolute,
            directory: [],
            stem: path.basename(absolute, ext),
            label: path.basename(absolute),
          },
        ];
      } else {
        reject(`Not a ${accepted} image or a directory`);
        continue;
      }
      for (const source of found) {
        if (seen.has(source.path)) continue;
        seen.add(source.path);
        sources.push(source);
      }
    } catch (error) {
      reject(
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? 'No such file or directory'
          : errorMessage(error)
      );
    }
  }
  return { sources, rejected };
}

const stripCaptureFields = (file: FileResult): ConvertFileResult => {
  const { url: _url, viewport: _viewport, ...rest } = file;
  return rest;
};

async function convertImage(
  job: ConvertJob,
  settings: ResolvedConvertSettings,
  outputDir: string,
  signal: AbortSignal | undefined
): Promise<ConvertImageResult> {
  const startedAt = performance.now();
  const warnings: CaptureWarning[] = [];
  if (job.plan.collided) {
    warnings.push({
      code: 'FILENAME_COLLISION',
      message: `Another image in this run has the same output name; this one is named "${job.plan.baseName}"`,
    });
  }
  let dimensions: { width: number; height: number } | undefined;

  const result = (files: ConvertFileResult[], error?: OperationError): ConvertImageResult => {
    const base = {
      source: job.path,
      ...dimensions,
      durationMs: Math.round(performance.now() - startedAt),
      files,
      warnings,
    };
    if (error) return { ...base, ok: false, status: 'failed', error };
    const failed = files.filter(
      (f): f is Extract<ConvertFileResult, { status: 'failed' }> => f.status === 'failed'
    );
    if (failed.length > 0) {
      return {
        ...base,
        ok: false,
        status: failed.length < files.length ? 'partial' : 'failed',
        error: combinedFileError(failed),
      };
    }
    return {
      ...base,
      ok: true,
      status: files.every((f) => f.status === 'skipped') ? 'skipped' : 'success',
    };
  };

  const failAll = (error: OperationError): ConvertImageResult =>
    result(
      settings.formats.map((format): ConvertFileResult => ({
        format,
        relativePath: job.plan.files[format]!,
        path: resolveOutputPathSafe(outputDir, job.plan.files[format]!),
        status: 'failed',
        error,
      })),
      error
    );

  // 1. Read the source and plan the files.
  let bytes: Buffer;
  let sourceInfo: Awaited<ReturnType<typeof stat>>;
  try {
    sourceInfo = await stat(job.path);
    bytes = await readFile(job.path);
  } catch (error) {
    return failAll(invalidImage(`Cannot read the image: ${errorMessage(error)}`));
  }
  const sourceHash = createHash('sha256').update(bytes).digest('hex');

  const planned: PlannedFile[] = [];
  try {
    for (const format of settings.formats) {
      const relativePath = job.plan.files[format]!;
      planned.push({
        format,
        relativePath,
        path: resolveOutputPath(outputDir, relativePath),
        fingerprint: convertFingerprint(sourceHash, format, settings.quality, settings.resize),
      });
    }
    await ensureOutputDirectory(outputDir, job.plan.directory);
    // The source is never replaced, whatever the existing-files policy.
    for (const file of planned) {
      const target = await stat(file.path).catch(() => undefined);
      if (target && target.ino === sourceInfo.ino && target.dev === sourceInfo.dev) {
        return failAll({
          code: 'OUTPUT_PATH_REJECTED',
          message: `${file.relativePath} would overwrite its source image`,
        });
      }
    }
  } catch (error) {
    return failAll(toOperationError(error, 'OUTPUT_PATH_REJECTED'));
  }

  // 2. Apply the existing-files policy.
  const owner = { url: job.path, viewport: '' };
  const existing = await planExistingFiles(planned, settings.existingFiles, owner);
  const { toWrite } = existing;
  const settled = existing.settled.map(stripCaptureFields);
  const ordered = (files: ConvertFileResult[]) =>
    settings.formats.map((format) => files.find((f) => f.format === format)!);
  if (toWrite.length === 0) return result(ordered(settled));

  // 3. Decode once, derive every format.
  try {
    const meta = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata();
    const supported =
      meta.format === 'png' ||
      meta.format === 'webp' ||
      meta.format === 'jpeg' ||
      (meta.format === 'heif' && meta.compression === 'av1');
    if (!supported || !meta.width || !meta.height) {
      return failAll(invalidImage('The file is not a valid PNG, WebP, AVIF or JPEG image'));
    }
    dimensions = { width: meta.width, height: meta.height };
  } catch (error) {
    return failAll(invalidImage(`Cannot decode the image: ${errorMessage(error)}`));
  }

  const exported = await exportImage(
    { buffer: bytes, ...dimensions },
    {
      ...owner,
      files: toWrite,
      quality: settings.quality,
      maxPixels: MAX_PIXELS,
      transform: { resize: settings.resize },
      policy: existing.commitPolicy,
      signal,
    }
  );
  warnings.push(...exported.warnings);
  if (exported.aborted) throw signal?.reason ?? new DOMException('Aborted', 'AbortError');
  return result(ordered([...settled, ...exported.files.map(stripCaptureFields)]));
}

function resolveOutputPathSafe(outputDir: string, relativePath: string): string {
  try {
    return resolveOutputPath(outputDir, relativePath);
  } catch {
    return '';
  }
}

/**
 * Converts existing PNG, WebP, AVIF and JPEG images (files and/or directories) to the requested
 * formats and, optionally, a smaller size. Needs no browser and no network.
 *
 * - Sources are never modified. Output goes to `<output>/converted` by default; directory
 *   inputs keep their structure, file inputs are written directly in the output directory.
 * - Dimensions are preserved unless `resize` is given (proportional, never enlarging unless
 *   `resize.upscale`).
 * - Same encoding pipeline, existing-files policy (`skip` compares a fingerprint of the
 *   source content and settings), concurrency, manifest and path safety as `capture()`.
 * - Name clashes between sources (e.g. `a/x.png` and `b/x.png` given as files) are resolved
 *   with a numeric suffix and a `FILENAME_COLLISION` warning, never by overwriting.
 *
 * Per-image problems are reported in the result; invalid options and "no images at all"
 * throw. A user abort rejects with an AbortError after the manifest has been written.
 */
export async function convert(
  inputs: string | string[],
  options: ConvertOptions = {}
): Promise<ConvertResult> {
  const startedAt = new Date();
  const cwd = process.cwd();
  const config = options.config === undefined ? undefined : parseConfig(options.config);
  const { signal } = options;
  const { config: _config, signal: _signal, onProgress: _onProgress, ...picked } = options;
  const settings = resolveConvertSettings(config, parseConvertOptions(picked));
  const outputDir = path.resolve(settings.output);
  const emit = options.onProgress ?? (() => undefined);
  signal?.throwIfAborted();

  const list = [inputs].flat();
  if (list.length === 0) throw new InputError('No images to convert. Pass files or directories.');

  const { sources, rejected } = await collectSources(list, settings, outputDir);
  for (const rejection of rejected) emit({ type: 'input:rejected', rejection });
  if (sources.length === 0 && rejected.length === 0) {
    throw new InputError('No images to convert.');
  }

  // Output names carry the final size of each file (same computation as the encoder, including
  // the crop of formats with a maximum dimension), so formats can get different names. An
  // unreadable image keeps its plain name; it fails later with INVALID_IMAGE.
  const registry = new OutputRegistry();
  const planOutput = async (source: SourceImage): Promise<OutputPlan> => {
    let size: { width: number; height: number } | undefined;
    try {
      const { width, height } = await sharp(source.path, {
        limitInputPixels: MAX_PIXELS,
      }).metadata();
      if (width && height) size = transformedSize(width, height, { resize: settings.resize });
    } catch {
      // Planned with its plain name.
    }
    if (!size) return registry.planFile(source.directory, source.stem, settings.formats);
    const byName = new Map<string, ImageFormat[]>();
    for (const format of settings.formats) {
      const limit = FORMAT_MAX_DIMENSION[format];
      const name = convertBaseName(
        source.stem,
        Math.min(size.width, limit),
        Math.min(size.height, limit)
      );
      byName.set(name, [...(byName.get(name) ?? []), format]);
    }
    const plans = [...byName].map(([name, formats]) =>
      registry.planFile(source.directory, name, formats)
    );
    return {
      directory: source.directory,
      baseName: (plans.find((plan) => plan.collided) ?? plans[0]!).baseName,
      files: Object.assign({}, ...plans.map((plan) => plan.files)),
      collided: plans.some((plan) => plan.collided),
    };
  };

  const jobs: ConvertJob[] = [];
  for (const source of sources) {
    signal?.throwIfAborted();
    jobs.push({ ...source, plan: await planOutput(source) });
  }
  const outcomes = new Array<ConvertImageResult | undefined>(jobs.length).fill(undefined);
  const runId = createRunId(startedAt);
  const runWarnings: RunWarning[] = [];

  const cancelled = (job: ConvertJob): ConvertImageResult => {
    const error: OperationError = { code: 'CANCELLED', message: 'Not run: the run was aborted' };
    return {
      source: job.path,
      status: 'cancelled',
      ok: false,
      error,
      durationMs: 0,
      files: settings.formats.map((format): ConvertFileResult => ({
        format,
        relativePath: job.plan.files[format]!,
        path: resolveOutputPathSafe(outputDir, job.plan.files[format]!),
        status: 'failed',
        error,
      })),
      warnings: [],
    };
  };

  const assemble = (): ConvertResult => {
    const images = jobs.map((job, i) => outcomes[i] ?? cancelled(job));
    const files = images.flatMap((image) => image.files);
    const count = (status: ConvertImageResult['status']) =>
      images.filter((image) => image.status === status).length;
    const filesWritten = files.filter((f) => f.status === 'success').length;
    const filesSkipped = files.filter((f) => f.status === 'skipped').length;
    return {
      ok: rejected.length === 0 && images.every((image) => image.ok),
      outputDir,
      images,
      files,
      rejected,
      run: { id: runId, warnings: runWarnings },
      stats: {
        images: images.length,
        succeeded: count('success'),
        skipped: count('skipped'),
        failed: images.filter((image) => !image.ok).length,
        partial: count('partial'),
        cancelled: count('cancelled'),
        rejected: rejected.length,
        files: files.length,
        filesWritten,
        filesSkipped,
        filesFailed: files.length - filesWritten - filesSkipped,
        warnings: images.filter((image) => image.warnings.length > 0).length,
      },
      startedAt: startedAt.toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
    };
  };

  const finalize = async (
    status: 'completed' | 'aborted' | 'failed',
    error?: unknown
  ): Promise<ConvertResult> => {
    const result = assemble();
    if (settings.manifest && jobs.length > 0) {
      try {
        const manifest = buildConvertManifest({
          status,
          result,
          settings,
          labels: jobs.map((job) => job.label),
          sources: jobs.map((job) => job.path),
          cwd,
          finishedAt: new Date(),
          error,
        });
        result.manifestPath = await writeManifest(outputDir, manifest);
        emit({ type: 'manifest', path: result.manifestPath });
      } catch (manifestError) {
        runWarnings.push({
          code: 'MANIFEST_FAILED',
          message: `Could not write the manifest: ${errorMessage(manifestError)}`,
        });
      }
    }
    return result;
  };

  try {
    if (jobs.length > 0) {
      await mkdir(outputDir, { recursive: true });
      let completed = 0;
      await runQueue(jobs, { concurrency: settings.concurrency, signal }, async (job, index) => {
        const result = await convertImage(job, settings, outputDir, signal);
        outcomes[index] = result;
        emit({ type: 'image', result, index: ++completed, total: jobs.length });
        return result;
      });
    }
  } catch (error) {
    await finalize(signal?.aborted ? 'aborted' : 'failed', error);
    throw error;
  }
  if (signal?.aborted) {
    await finalize('aborted', signal.reason);
    throw signal.reason;
  }
  return finalize('completed');
}

import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import { MANIFEST_DIR } from '../config/defaults.js';
import type {
  ResolvedConvertSettings,
  ResolvedRunSettings,
  ResolvedTargetSettings,
  Viewport,
} from '../config/types.js';
import { errorMessage, type OperationError } from '../errors.js';
import { commitFile, ensureOutputDirectory } from '../security/output.js';
import { redactText, redactUrl } from '../security/redact.js';
import { VERSION } from '../version.js';
import type { PreparedTarget } from './run.js';
import type { CaptureResult, ConvertFileResult, ConvertResult } from './types.js';

/**
 * One JSON manifest per `capture()` or `convert()` run: `<output>/_manifests/<runId>.json`.
 * Never overwrites (atomic exclusive commit). Contains effective, non-sensitive settings
 * and per-file results with paths relative to the output root (no absolute paths). URLs,
 * also inside error and warning messages, are redacted (credentials and sensitive query
 * parameter values); no headers, user agents, browser arguments or runtime objects.
 */

export const MANIFEST_SCHEMA_VERSION = 2;

export type ManifestStatus = 'completed' | 'fail-fast' | 'max-run-duration' | 'aborted' | 'failed';

/** `20261201T205503123Z-a1b2c3`: sortable, unique, file-name safe. */
export function createRunId(date: Date): string {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace('.', '');
  return `${stamp}-${randomBytes(3).toString('hex')}`;
}

/**
 * Redaction of free text: URLs inside it, the absolute output root (`<output>`) and any other
 * absolute path given in `paths` as `[absolute, replacement]`.
 */
function redactor(outputDir: string, paths: ReadonlyArray<readonly [string, string]> = []) {
  // Longest first, so a path inside another one is replaced as a whole.
  const replacements = [[outputDir, '<output>'] as const, ...paths].sort(
    (a, b) => b[0].length - a[0].length
  );
  const text = (message: string) => {
    let result = redactText(message);
    for (const [absolute, replacement] of replacements) {
      result = result.split(absolute).join(replacement);
    }
    return result;
  };
  return {
    text,
    error: (e: OperationError) => ({ ...e, message: text(e.message) }),
    warning: <W extends { message: string }>(w: W) => ({ ...w, message: text(w.message) }),
  };
}

/** Fields shared by every manifest: tool, run identity, status, timing and the run error. */
function runHeader(
  input: { status: ManifestStatus; finishedAt: Date; error?: unknown },
  result: { run: { id: string }; startedAt: string },
  text: (message: string) => string
) {
  return {
    tool: { name: 'browser-capture', version: VERSION },
    runId: result.run.id,
    status: input.status,
    startedAt: result.startedAt,
    finishedAt: input.finishedAt.toISOString(),
    durationMs: input.finishedAt.getTime() - Date.parse(result.startedAt),
    ...(input.error === undefined
      ? {}
      : {
          error: {
            name: input.error instanceof Error ? input.error.name : 'Error',
            message: text(errorMessage(input.error)),
          },
        }),
  };
}

/** A file entry (relative path only), shared by capture and convert manifests. */
function fileEntry(file: ConvertFileResult, error: (e: OperationError) => OperationError) {
  return {
    format: file.format,
    path: file.relativePath,
    status: file.status,
    replaced: file.status === 'success' ? file.replaced : false,
    bytes: file.status === 'failed' ? null : file.bytes,
    width: file.status === 'success' ? file.width : null,
    height: file.status === 'success' ? file.height : null,
    error: file.status === 'failed' ? error(file.error) : null,
  };
}

function targetSettingsSummary(settings: ResolvedTargetSettings) {
  return {
    viewports: settings.viewports.map(({ userAgent: _ua, ...viewport }) => viewport),
    deviceScaleFactor: settings.deviceScaleFactor ?? null,
    outputScaleFactor: settings.outputScaleFactor ?? null,
    formats: settings.formats,
    quality: settings.quality,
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
    limits: settings.limits,
    customUserAgent: settings.userAgent !== undefined,
    navigationTimeout: settings.navigationTimeout,
    timeout: settings.timeout,
    crawl: { ...settings.crawl, sitemaps: settings.crawl.sitemaps.map(redactUrl) },
    network: settings.network,
  };
}

function runSettingsSummary(settings: ResolvedRunSettings) {
  return {
    concurrency: settings.concurrency,
    retries: settings.retries,
    retryDelay: settings.retryDelay,
    existingFiles: settings.existingFiles,
    failFast: settings.failFast,
    maxJobs: settings.maxJobs,
    maxRunDuration: settings.maxRunDuration,
    shareSession: settings.shareSession,
    // Browser arguments and executable paths may contain secrets (e.g. proxy credentials).
    browser: {
      headless: settings.browser.headless,
      customExecutable: settings.browser.executablePath !== undefined,
      extraArgs: settings.browser.args.length,
    },
  };
}

/** A screenshot job, parallel to `CaptureResult.screenshots`. */
export interface ManifestJob {
  viewport: Viewport;
  settings: ResolvedTargetSettings;
}

export interface ManifestInput {
  status: ManifestStatus;
  result: CaptureResult;
  runSettings: ResolvedRunSettings;
  targets: PreparedTarget[];
  jobs: ManifestJob[];
  finishedAt: Date;
  error?: unknown;
}

export function buildManifest(input: ManifestInput) {
  const { result } = input;
  const { text, error, warning } = redactor(result.outputDir);

  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    ...runHeader(input, result, text),
    settings: {
      run: runSettingsSummary(input.runSettings),
      targets: input.targets.map((target) => ({
        url: redactUrl(target.href),
        ...targetSettingsSummary(target.settings),
      })),
    },
    targets: input.targets.map((target) => ({
      url: redactUrl(target.href),
      crawl: target.settings.crawl.enabled,
    })),
    rejected: result.rejected.map((r) => ({ input: redactUrl(r.input), error: error(r.error) })),
    ...(result.crawl
      ? {
          crawl: {
            stats: result.crawl.stats,
            seeds: result.crawl.seeds.map((s) => ({
              ...s,
              seed: redactUrl(s.seed),
              baseUrl: redactUrl(s.baseUrl),
              sitemaps: s.sitemaps.map(redactUrl),
            })),
            pages: result.crawl.pages.map((p) => ({
              url: redactUrl(p.url),
              requestedUrl: redactUrl(p.requestedUrl),
              status: p.status,
              depth: p.depth,
              source: p.source,
            })),
            errors: result.crawl.errors.map((e) => ({
              url: redactUrl(e.url),
              status: e.status ?? null,
              error: error(e.error),
            })),
            warnings: result.crawl.warnings.map((w) => ({
              code: w.code,
              message: text(w.message),
              url: w.url ? redactUrl(w.url) : null,
            })),
          },
        }
      : {}),
    screenshots: result.screenshots.map((shot, index) => {
      const job = input.jobs[index];
      const { userAgent: _ua, ...viewport } =
        job?.viewport ?? ({ name: shot.viewport } as Viewport);
      return {
        index,
        url: redactUrl(shot.url),
        finalUrl: shot.finalUrl ? redactUrl(shot.finalUrl) : null,
        viewport,
        fullPage: job?.settings.fullPage ?? null,
        colorScheme: job?.settings.colorScheme ?? null,
        status: shot.status,
        attempts: shot.attempts,
        durationMs: shot.durationMs,
        width: shot.width ?? null,
        height: shot.height ?? null,
        warnings: shot.warnings.map(warning),
        error: shot.ok ? null : error(shot.error),
        files: shot.files.map((file) => fileEntry(file, error)),
      };
    }),
    warnings: result.run.warnings.map(warning),
    stats: result.stats,
  };
}

export type RunManifest = ReturnType<typeof buildManifest>;

export interface ConvertManifestInput {
  status: Extract<ManifestStatus, 'completed' | 'aborted' | 'failed'>;
  result: ConvertResult;
  settings: ResolvedConvertSettings;
  /** Source path of each image as shown in the manifest (relative to its input, no absolute paths). */
  labels: string[];
  /** Absolute path of each image, parallel to `labels`; replaced by its label in messages. */
  sources: string[];
  /** Working directory the inputs were resolved against. */
  cwd: string;
  finishedAt: Date;
  error?: unknown;
}

/**
 * How a path given by the user is shown in a manifest: relative to `cwd` when it is inside it,
 * otherwise only its last segment. Never absolute, but still enough to tell the input apart.
 */
export function displayPath(absolute: string, cwd: string): string {
  const relative = path.relative(cwd, absolute);
  if (relative === '') return '.';
  if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    return relative.split(path.sep).join('/');
  }
  return path.basename(absolute) || absolute;
}

/** Manifest of a `convert()` run, written to the same `_manifests` directory. */
export function buildConvertManifest(input: ConvertManifestInput) {
  const { result, settings, cwd } = input;
  const inputs = result.rejected.map((rejection) => {
    const absolute = path.resolve(cwd, rejection.input);
    return { absolute, shown: displayPath(absolute, cwd) };
  });
  const { text, error, warning } = redactor(result.outputDir, [
    ...inputs.map(({ absolute, shown }) => [absolute, shown] as const),
    ...input.sources.map(
      (source, i) => [source, input.labels[i] ?? path.basename(source)] as const
    ),
  ]);

  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    command: 'convert' as const,
    ...runHeader(input, result, text),
    settings: {
      formats: settings.formats,
      sourceFormats: settings.sourceFormats,
      quality: settings.quality,
      resize: settings.resize,
      recursive: settings.recursive,
      concurrency: settings.concurrency,
      existingFiles: settings.existingFiles,
    },
    rejected: result.rejected.map((r, i) => ({ input: inputs[i]!.shown, error: error(r.error) })),
    images: result.images.map((image, index) => ({
      index,
      source: input.labels[index] ?? null,
      status: image.status,
      durationMs: image.durationMs,
      width: image.width ?? null,
      height: image.height ?? null,
      warnings: image.warnings.map(warning),
      error: image.error ? error(image.error) : null,
      files: image.files.map((file) => fileEntry(file, error)),
    })),
    warnings: result.run.warnings.map(warning),
    stats: result.stats,
  };
}

/** Writes the manifest atomically without ever replacing an existing one. Returns its path. */
export async function writeManifest(
  outputDir: string,
  manifest: { runId: string }
): Promise<string> {
  const directory = await ensureOutputDirectory(outputDir, [MANIFEST_DIR]);
  const file = path.join(directory, `${manifest.runId}.json`);
  const outcome = await commitFile(
    file,
    Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
    'error'
  );
  if (outcome === 'exists') throw new Error(`Manifest already exists: ${file}`);
  return file;
}

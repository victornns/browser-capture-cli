import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { Command, CommanderError, InvalidArgumentError } from 'commander';
import {
  BrowserCaptureError,
  type BrowserCaptureConfig,
  capture,
  ConfigError,
  convert,
  type CrawlScope,
  type CrawlSettings,
  type CrawlStrategy,
  type ExistingFilesPolicy,
  crawl,
  InputError,
  IMAGE_FORMATS,
  type ImageFormat,
  type QualitySettings,
  type WebpQuality,
  loadConfig,
  readUrlFile,
  type ViewportInput,
  VIEWPORTS,
  type ViewportName,
} from '../index.js';
import { createReporter } from './reporter.js';

/**
 * Exit codes:
 *   0   success
 *   1   finished with failures (rejected URLs, failed pages) or runtime error
 *   2   usage error (invalid arguments, invalid config, no URLs, unreadable input)
 *   130 interrupted
 */
export const EXIT = { OK: 0, FAILURE: 1, USAGE: 2, INTERRUPTED: 130 } as const;

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  signal?: AbortSignal;
}

interface CommonOptions {
  input?: string;
  config?: string;
  strategy?: CrawlStrategy;
  maxDepth?: number;
  maxPages?: number;
  maxDuration?: number;
  crawlDelay?: number;
  scope?: CrawlScope;
  include?: string[];
  exclude?: string[];
  ignoreRobotsTxt?: true;
  allowPrivateNetwork?: true;
}

interface CaptureCliOptions extends CommonOptions {
  output?: string;
  viewports?: ViewportInput[];
  scale?: number;
  outputScale?: number;
  formats?: ImageFormat[];
  webpQuality?: WebpQuality;
  avifQuality?: number;
  jpegQuality?: number;
  fullPage?: boolean;
  crawl?: true;
  concurrency?: number;
  retries?: number;
  retryDelay?: number;
  existing?: ExistingFilesPolicy;
  manifest?: boolean;
  failFast?: true;
  maxJobs?: number;
  maxRunDuration?: number;
  shareSession?: true;
}

interface ConvertCliOptions {
  config?: string;
  output?: string;
  formats?: ImageFormat[];
  webpQuality?: WebpQuality;
  avifQuality?: number;
  jpegQuality?: number;
  width?: number;
  height?: number;
  upscale?: true;
  recursive?: true;
  concurrency?: number;
  existing?: ExistingFilesPolicy;
  manifest?: boolean;
}

interface CrawlCliOptions extends CommonOptions {
  output?: string;
}

const VIEWPORT_NAMES = Object.keys(VIEWPORTS) as ViewportName[];
const CUSTOM_VIEWPORT = /^([A-Za-z0-9][A-Za-z0-9_-]{0,31})=(\d+)x(\d+)(?:@(\d+(?:\.\d+)?))?$/;

function splitList(value: string): string[] {
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0) throw new InvalidArgumentError('Expected at least one value.');
  return items;
}

/**
 * Viewport list: preset names and/or custom `name=WIDTHxHEIGHT[@SCALE]` entries,
 * e.g. `mobile,desktop,og=1200x630@2`. Bounds and duplicates are validated by the API.
 */
export function parseViewports(value: string): ViewportInput[] {
  return splitList(value).map((item): ViewportInput => {
    if ((VIEWPORT_NAMES as string[]).includes(item)) return item as ViewportName;
    const match = CUSTOM_VIEWPORT.exec(item);
    if (!match) {
      throw new InvalidArgumentError(
        `Invalid viewport "${item}". Use a preset (${VIEWPORT_NAMES.join(', ')}) ` +
          'or name=WIDTHxHEIGHT[@SCALE], e.g. og=1200x630@2.'
      );
    }
    const [, name, width, height, scale] = match;
    return {
      name: name!,
      width: Number(width),
      height: Number(height),
      ...(scale ? { deviceScaleFactor: Number(scale) } : {}),
    };
  });
}

export function parseFormats(value: string): ImageFormat[] {
  // "jpg" is accepted as an alias of "jpeg" (files are written with the .jpg extension).
  const formats = splitList(value).map((format) => (format === 'jpg' ? 'jpeg' : format));
  for (const format of formats) {
    if (!(IMAGE_FORMATS as readonly string[]).includes(format)) {
      throw new InvalidArgumentError(
        `Unknown format "${format}". Available: ${IMAGE_FORMATS.join(', ')}.`
      );
    }
  }
  return [...new Set(formats)] as ImageFormat[];
}

function parseWebpQuality(value: string): WebpQuality {
  if (value === 'lossless') return value;
  try {
    return parseQuality(value);
  } catch {
    throw new InvalidArgumentError('Expected "lossless" or an integer between 1 and 100.');
  }
}

function parseQuality(value: string): number {
  const quality = Number(value);
  if (!/^\d+$/.test(value) || quality < 1 || quality > 100) {
    throw new InvalidArgumentError('Expected an integer between 1 and 100.');
  }
  return quality;
}

/** A positive decimal such as `2` or `1.5` (bounds are validated by the API). */
function parseScale(value: string): number {
  if (!/^\d+(?:\.\d+)?$/.test(value) || Number(value) <= 0) {
    throw new InvalidArgumentError('Expected a positive number, e.g. 2 or 1.5.');
  }
  return Number(value);
}

function parsePositiveInt(value: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    throw new InvalidArgumentError('Expected a positive integer.');
  }
  return Number(value);
}

function parseNonNegativeInt(value: string): number {
  if (!/^\d+$/.test(value)) throw new InvalidArgumentError('Expected a non-negative integer.');
  return Number(value);
}

function parseChoice<T extends string>(choices: readonly T[]) {
  return (value: string): T => {
    if (!(choices as readonly string[]).includes(value)) {
      throw new InvalidArgumentError(`Expected one of: ${choices.join(', ')}.`);
    }
    return value as T;
  };
}

/** Crawl settings from flags; only flags that were given are set (so config values still apply). */
function crawlSettingsFromFlags(options: CommonOptions, enabled?: true): CrawlSettings | undefined {
  const settings: CrawlSettings = {
    enabled,
    strategy: options.strategy,
    maxDepth: options.maxDepth,
    maxPages: options.maxPages,
    maxDuration: options.maxDuration,
    crawlDelay: options.crawlDelay,
    scope: options.scope,
    allowedPaths: options.include,
    excludedPaths: options.exclude,
    respectRobotsTxt: options.ignoreRobotsTxt ? false : undefined,
  };
  return Object.values(settings).some((value) => value !== undefined) ? settings : undefined;
}

function readVersion(): string {
  const pkg = createRequire(import.meta.url)('../../package.json') as { version: string };
  return pkg.version;
}

async function collectInputs(urls: string[], options: CommonOptions) {
  const config: BrowserCaptureConfig | undefined = options.config
    ? await loadConfig(options.config)
    : undefined;
  const fromFile = options.input ? await readUrlFile(options.input) : [];
  const targets = [...urls, ...fromFile];
  return {
    config,
    // No positional/file URLs: fall back to `urls` from the config file.
    targets: targets.length > 0 ? targets : undefined,
    network: options.allowPrivateNetwork ? { allowPrivateNetwork: true } : undefined,
  };
}

async function runCapture(urls: string[], options: CaptureCliOptions, io: CliIO): Promise<number> {
  const { config, targets, network } = await collectInputs(urls, options);
  const crawlSettings = crawlSettingsFromFlags(options, options.crawl);

  const reporter = createReporter(io.stderr);
  const result = await capture(targets, {
    config,
    output: options.output,
    viewports: options.viewports,
    deviceScaleFactor: options.scale,
    outputScaleFactor: options.outputScale,
    formats: options.formats,
    quality: qualityFromFlags(options),
    fullPage: options.fullPage,
    crawl: crawlSettings,
    concurrency: options.concurrency,
    retries: options.retries,
    retryDelay: options.retryDelay,
    existingFiles: options.existing,
    manifest: options.manifest,
    failFast: options.failFast,
    maxJobs: options.maxJobs,
    maxRunDuration: options.maxRunDuration,
    shareSession: options.shareSession,
    network,
    signal: io.signal,
    onProgress: reporter.onProgress,
  });
  reporter.captureSummary(result);
  return result.ok ? EXIT.OK : EXIT.FAILURE;
}

/** Quality settings from flags; only flags that were given are set. */
function qualityFromFlags(options: {
  webpQuality?: WebpQuality;
  avifQuality?: number;
  jpegQuality?: number;
}): QualitySettings | undefined {
  return options.webpQuality !== undefined ||
    options.avifQuality !== undefined ||
    options.jpegQuality !== undefined
    ? { webp: options.webpQuality, avif: options.avifQuality, jpeg: options.jpegQuality }
    : undefined;
}

async function runConvert(paths: string[], options: ConvertCliOptions, io: CliIO): Promise<number> {
  const config = options.config ? await loadConfig(options.config) : undefined;
  const reporter = createReporter(io.stderr);
  const result = await convert(paths, {
    config,
    output: options.output,
    formats: options.formats,
    quality: qualityFromFlags(options),
    resize:
      options.width !== undefined || options.height !== undefined || options.upscale
        ? { width: options.width, height: options.height, upscale: options.upscale }
        : undefined,
    recursive: options.recursive,
    concurrency: options.concurrency,
    existingFiles: options.existing,
    manifest: options.manifest,
    signal: io.signal,
    onProgress: reporter.onConvertProgress,
  });
  reporter.convertSummary(result);
  return result.ok ? EXIT.OK : EXIT.FAILURE;
}

async function runCrawl(urls: string[], options: CrawlCliOptions, io: CliIO): Promise<number> {
  const { config, targets, network } = await collectInputs(urls, options);
  const reporter = createReporter(io.stderr);
  const result = await crawl(targets, {
    config,
    crawl: crawlSettingsFromFlags(options),
    network,
    signal: io.signal,
    onProgress: reporter.onProgress,
  });

  const list = result.pages.map((page) => page.url).join('\n') + (result.pages.length ? '\n' : '');
  let destination: string | undefined;
  if (options.output) {
    destination = path.resolve(options.output);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, list, 'utf8');
  } else {
    io.stdout(list);
  }

  reporter.crawlSummary(result, destination);
  return result.ok ? EXIT.OK : EXIT.FAILURE;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function createProgram(io: CliIO, setExitCode: (code: number) => void): Command {
  const program = new Command('browser-capture')
    .description('Crawl websites and capture full-page screenshots with Puppeteer.')
    .version(readVersion())
    .exitOverride()
    .configureOutput({ writeOut: io.stdout, writeErr: io.stderr })
    .showHelpAfterError('(run with --help for usage)');

  const addCommonOptions = (command: Command) =>
    command
      .option('-i, --input <file>', 'read URLs from a file (one per line, "#" starts a comment)')
      .option('-c, --config <file>', 'configuration file (.json, .js, .mjs, .cjs, .ts, .mts)')
      .option(
        '--strategy <name>',
        'crawl discovery: auto, links or sitemap (default: auto)',
        parseChoice(['auto', 'links', 'sitemap'] as const)
      )
      .option('--max-depth <n>', 'maximum crawl depth (default: 3)', parseNonNegativeInt)
      .option(
        '--max-pages <n>',
        'maximum valid pages per target (default: 50)',
        parseNonNegativeInt
      )
      .option(
        '--max-duration <ms>',
        'maximum crawl time per target (default: 120000)',
        parseNonNegativeInt
      )
      .option(
        '--crawl-delay <ms>',
        'delay between page navigations (default: 500)',
        parseNonNegativeInt
      )
      .option(
        '--scope <scope>',
        'crawl scope: origin, hostname or subdomains (default: origin)',
        parseChoice(['origin', 'hostname', 'subdomains'] as const)
      )
      .option(
        '--include <paths>',
        'only follow these paths (comma-separated; "*", "**" globs)',
        splitList
      )
      .option(
        '--exclude <paths>',
        'never follow these paths (comma-separated; "*", "**" globs)',
        splitList
      )
      .option('--ignore-robots-txt', 'do not honour robots.txt (it is respected by default)')
      .option(
        '--allow-private-network',
        'allow localhost and private network addresses (local development only)'
      );

  addCommonOptions(
    program
      .command('capture')
      .description('capture screenshots of URLs')
      .argument('[urls...]', 'URLs to capture (default: "urls" from the config file)')
      .option('-o, --output <dir>', 'output directory (default: "output")')
      .option(
        '-v, --viewports <list>',
        `comma-separated presets (${VIEWPORT_NAMES.join(', ')}) and/or custom ` +
          'name=WIDTHxHEIGHT[@SCALE] (default: all presets)',
        parseViewports
      )
      .option(
        '--scale <n>',
        'capture scale (device pixel ratio) for presets and custom viewports without @SCALE, ' +
          '0.5-4 (default: presets 2, custom 1)',
        parseScale
      )
      .option(
        '--output-scale <n>',
        'output pixels per CSS pixel, at most the capture scale; lower values downscale ' +
          'with Lanczos3 (supersampling), e.g. --scale 2 --output-scale 1 (default: capture scale)',
        parseScale
      )
      .option(
        '-f, --formats <list>',
        `comma-separated formats: ${IMAGE_FORMATS.join(', ')}; jpg = jpeg (default: "png,webp")`,
        parseFormats
      )
      .option(
        '--webp-quality <n>',
        'WebP quality: "lossless" or 1-100 (default: lossless)',
        parseWebpQuality
      )
      .option('--avif-quality <n>', 'AVIF quality 1-100 (default: 80)', parseQuality)
      .option('--jpeg-quality <n>', 'JPEG quality 1-100 (default: 90)', parseQuality)
      .option('--full-page', 'capture the full scrollable page (default)')
      .option('--no-full-page', 'capture only the viewport')
      .option('--crawl', 'crawl each URL and capture the discovered pages')
      .option(
        '--concurrency <n>',
        'screenshots captured in parallel (default: 2)',
        parseNonNegativeInt
      )
      .option(
        '--retries <n>',
        'extra attempts for transient failures (default: 1)',
        parseNonNegativeInt
      )
      .option('--retry-delay <ms>', 'initial retry backoff (default: 1000)', parseNonNegativeInt)
      .option(
        '--existing <policy>',
        'existing files: skip, overwrite or error (default: skip)',
        parseChoice(['skip', 'overwrite', 'error'] as const)
      )
      .option('--manifest', 'write a run manifest (default)')
      .option('--no-manifest', 'do not write a run manifest')
      .option('--fail-fast', 'stop after the first failed screenshot')
      .option(
        '--max-jobs <n>',
        'maximum screenshot jobs per run (default: 1000)',
        parseNonNegativeInt
      )
      .option(
        '--max-run-duration <ms>',
        'maximum run duration (default: 3600000)',
        parseNonNegativeInt
      )
      .option(
        '--share-session',
        'share cookies and storage between all pages of the run (default: isolated per job)'
      )
  ).action(async (urls: string[], options: CaptureCliOptions) => {
    setExitCode(await runCapture(urls, options, io));
  });

  program
    .command('convert')
    .description('convert existing PNG, WebP and AVIF images, without opening a browser')
    .argument('<paths...>', 'image files and/or directories')
    .option('-r, --recursive', 'search subdirectories of directory inputs')
    .option(
      '-o, --output <dir>',
      'output directory (default: "output/converted"); directories keep their structure'
    )
    .option('-c, --config <file>', 'configuration file (formats, quality, output, ...)')
    .option(
      '-f, --formats <list>',
      `comma-separated formats: ${IMAGE_FORMATS.join(', ')}; jpg = jpeg (default: "png,webp")`,
      parseFormats
    )
    .option(
      '--webp-quality <n>',
      'WebP quality: "lossless" or 1-100 (default: lossless)',
      parseWebpQuality
    )
    .option('--avif-quality <n>', 'AVIF quality 1-100 (default: 80)', parseQuality)
    .option('--jpeg-quality <n>', 'JPEG quality 1-100 (default: 90)', parseQuality)
    .option(
      '--width <px>',
      'resize to at most this width, keeping proportions (default: original)',
      parsePositiveInt
    )
    .option(
      '--height <px>',
      'resize to at most this height, keeping proportions (default: original)',
      parsePositiveInt
    )
    .option('--upscale', 'allow enlarging images smaller than --width/--height (default: never)')
    .option('--concurrency <n>', 'images converted in parallel (default: 2)', parseNonNegativeInt)
    .option(
      '--existing <policy>',
      'existing files: skip, overwrite or error (default: skip)',
      parseChoice(['skip', 'overwrite', 'error'] as const)
    )
    .option('--manifest', 'write a run manifest (default)')
    .option('--no-manifest', 'do not write a run manifest')
    .action(async (paths: string[], options: ConvertCliOptions) => {
      setExitCode(await runConvert(paths, options, io));
    });

  addCommonOptions(
    program
      .command('crawl')
      .description('discover pages by crawling URLs and print them, one per line')
      .argument('[urls...]', 'URLs to crawl from (default: "urls" from the config file)')
      .option('-o, --output <file>', 'write the URL list to a file instead of stdout')
  ).action(async (urls: string[], options: CrawlCliOptions) => {
    setExitCode(await runCrawl(urls, options, io));
  });

  return program;
}

/**
 * Runs the CLI and returns the exit code. Never calls `process.exit`.
 */
export async function runCli(argv: string[], io: CliIO): Promise<number> {
  let exitCode: number = EXIT.OK;
  const program = createProgram(io, (code) => {
    exitCode = code;
  });

  try {
    await program.parseAsync(argv, { from: 'user' });
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.code === 'commander.helpDisplayed' || error.code === 'commander.version'
        ? EXIT.OK
        : EXIT.USAGE;
    }
    if (isAbortError(error) || io.signal?.aborted) {
      io.stderr('Interrupted.\n');
      return EXIT.INTERRUPTED;
    }
    if (error instanceof ConfigError || error instanceof InputError) {
      io.stderr(`error: ${error.message}\n`);
      return EXIT.USAGE;
    }
    if (error instanceof BrowserCaptureError) {
      io.stderr(`error: ${error.message}\n`);
      return EXIT.FAILURE;
    }
    io.stderr(
      `error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`
    );
    return EXIT.FAILURE;
  }
}

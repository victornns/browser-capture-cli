import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { Command, CommanderError, InvalidArgumentError } from 'commander';
import {
  BrowserCaptureError,
  type BrowserCaptureConfig,
  capture,
  ConfigError,
  type CrawlSettings,
  crawl,
  InputError,
  loadConfig,
  readUrlFile,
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
  maxDepth?: number;
  allowPrivateNetwork?: true;
}

interface CaptureCliOptions extends CommonOptions {
  output?: string;
  viewports?: ViewportName[];
  crawl?: true;
}

interface CrawlCliOptions extends CommonOptions {
  output?: string;
}

const VIEWPORT_NAMES = Object.keys(VIEWPORTS) as ViewportName[];

function parseViewports(value: string): ViewportName[] {
  const names = value
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length === 0) throw new InvalidArgumentError('Expected at least one viewport.');
  for (const name of names) {
    if (!(VIEWPORT_NAMES as string[]).includes(name)) {
      throw new InvalidArgumentError(
        `Unknown viewport "${name}". Available: ${VIEWPORT_NAMES.join(', ')}.`
      );
    }
  }
  return [...new Set(names)] as ViewportName[];
}

function parseDepth(value: string): number {
  if (!/^\d+$/.test(value)) throw new InvalidArgumentError('Expected a non-negative integer.');
  return Number(value);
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
  const crawlSettings: CrawlSettings | undefined =
    options.crawl || options.maxDepth !== undefined
      ? { enabled: options.crawl, maxDepth: options.maxDepth }
      : undefined;

  const reporter = createReporter(io.stderr);
  const result = await capture(targets, {
    config,
    output: options.output,
    viewports: options.viewports,
    crawl: crawlSettings,
    network,
    signal: io.signal,
    onProgress: reporter.onProgress,
  });
  reporter.captureSummary(result);
  return result.ok ? EXIT.OK : EXIT.FAILURE;
}

async function runCrawl(urls: string[], options: CrawlCliOptions, io: CliIO): Promise<number> {
  const { config, targets, network } = await collectInputs(urls, options);
  const reporter = createReporter(io.stderr);
  const result = await crawl(targets, {
    config,
    crawl: options.maxDepth !== undefined ? { maxDepth: options.maxDepth } : undefined,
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
      .option('--max-depth <n>', 'maximum crawl depth', parseDepth)
      .option(
        '--allow-private-network',
        'allow localhost and private network addresses (local development only)'
      );

  addCommonOptions(
    program
      .command('capture')
      .description('capture full-page screenshots of URLs')
      .argument('[urls...]', 'URLs to capture (default: "urls" from the config file)')
      .option('-o, --output <dir>', 'output directory (default: "output/screenshots")')
      .option(
        '-v, --viewports <list>',
        `comma-separated viewports: ${VIEWPORT_NAMES.join(', ')} (default: "desktop")`,
        parseViewports
      )
      .option('--crawl', 'crawl each URL and capture the discovered pages')
  ).action(async (urls: string[], options: CaptureCliOptions) => {
    setExitCode(await runCapture(urls, options, io));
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

import { KnownDevices } from 'puppeteer';
import { z } from 'zod';
import { ConfigError } from '../errors.js';
import { IMAGE_FORMATS, RUN_LIMITS, VIEWPORT_BOUNDS, VIEWPORT_NAMES } from './defaults.js';
import type {
  BrowserCaptureConfig,
  BrowserSettings,
  ImageFormat,
  RunSettings,
  TargetSettings,
  UrlConfig,
  ViewportInput,
  ViewportName,
} from './types.js';

const positiveInt = z.number().int().positive();
const pathPrefix = z.string().startsWith('/', { message: 'Path prefixes must start with "/"' });
const selector = z.string().trim().min(1).max(1000);
const quality = z.number().int().min(1).max(100);

const viewportName = z.enum(VIEWPORT_NAMES as [ViewportName, ...ViewportName[]]);
const customName = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/,
    'Viewport names may contain letters, digits, "-" and "_" (max. 32 characters)'
  );
const dimension = z.number().int().min(VIEWPORT_BOUNDS.minSize).max(VIEWPORT_BOUNDS.maxSize);

const customViewportSchema = z.strictObject({
  name: customName,
  width: dimension,
  height: dimension,
  deviceScaleFactor: z
    .number()
    .min(VIEWPORT_BOUNDS.minScale)
    .max(VIEWPORT_BOUNDS.maxScale)
    .optional(),
});

const deviceViewportSchema = z.strictObject({
  name: customName,
  device: z.string().refine((device) => Object.hasOwn(KnownDevices, device), {
    message: 'Unknown device. Use a Puppeteer KnownDevices name, e.g. "iPhone 15 Pro".',
  }),
});

export function viewportInputName(viewport: ViewportInput): string {
  return typeof viewport === 'string' ? viewport : viewport.name;
}

const viewportsSchema = z
  .array(z.union([viewportName, customViewportSchema, deviceViewportSchema]))
  .min(1)
  .max(VIEWPORT_BOUNDS.maxViewports)
  .superRefine((viewports, ctx) => {
    const seen = new Set<string>();
    for (const viewport of viewports) {
      const name = viewportInputName(viewport).toLowerCase();
      if (seen.has(name)) {
        ctx.addIssue({ code: 'custom', message: `Duplicate viewport name "${name}"` });
      }
      seen.add(name);
    }
  });

const formatsSchema = z
  .array(z.enum(IMAGE_FORMATS as [ImageFormat, ...ImageFormat[]]))
  .min(1)
  .refine((formats) => new Set(formats).size === formats.length, {
    message: 'Duplicate formats',
  });

const pathPatterns = z.array(pathPrefix.max(1000)).max(200);

const crawlSettingsSchema = z.strictObject({
  enabled: z.boolean().optional(),
  strategy: z.enum(['auto', 'links', 'sitemap']).optional(),
  maxDepth: z.number().int().min(0).max(100).optional(),
  maxPages: z.number().int().min(1).max(100_000).optional(),
  maxDuration: z
    .number()
    .int()
    .min(1000)
    .max(24 * 60 * 60 * 1000)
    .optional(),
  crawlDelay: z.number().int().min(0).max(60_000).optional(),
  delay: z.number().int().min(0).max(60_000).optional(),
  respectRobotsTxt: z.boolean().optional(),
  scope: z.enum(['origin', 'hostname', 'subdomains']).optional(),
  allowedPaths: pathPatterns.optional(),
  excludedPaths: pathPatterns.optional(),
  maxQueryVariants: z.number().int().min(0).max(10_000).optional(),
  sitemaps: z
    .array(z.url({ protocol: /^https?$/ }))
    .max(100)
    .optional(),
});

const limitsSchema = z.strictObject({
  maxHeight: z.number().int().min(100).max(65_535).optional(),
  maxPixels: z.number().int().min(100_000).max(250_000_000).optional(),
  scrollTimeout: z.number().int().min(0).max(300_000).optional(),
  readyTimeout: z.number().int().min(0).max(300_000).optional(),
});

const targetShape = {
  viewports: viewportsSchema.optional(),
  deviceScaleFactor: z
    .number()
    .min(VIEWPORT_BOUNDS.minScale)
    .max(VIEWPORT_BOUNDS.maxScale)
    .optional(),
  outputScaleFactor: z
    .number()
    .min(VIEWPORT_BOUNDS.minOutputScale)
    .max(VIEWPORT_BOUNDS.maxScale)
    .optional(),
  formats: formatsSchema.optional(),
  quality: z
    .strictObject({
      webp: z.union([quality, z.literal('lossless')]).optional(),
      avif: quality.optional(),
      jpeg: quality.optional(),
    })
    .optional(),
  fullPage: z.boolean().optional(),
  autoScroll: z.boolean().optional(),
  waitForFonts: z.boolean().optional(),
  waitForImages: z.boolean().optional(),
  delay: z.number().int().min(0).max(60_000).optional(),
  waitForSelector: selector.optional(),
  hideSelectors: z.array(selector).max(100).optional(),
  removeSelectors: z.array(selector).max(100).optional(),
  animations: z.enum(['allow', 'disable']).optional(),
  colorScheme: z.enum(['light', 'dark']).optional(),
  limits: limitsSchema.optional(),
  userAgent: z.string().min(1).optional(),
  navigationTimeout: positiveInt.optional(),
  timeout: positiveInt.optional(),
  crawl: z.union([z.boolean(), crawlSettingsSchema]).optional(),
  network: z.strictObject({ allowPrivateNetwork: z.boolean().optional() }).optional(),
};

/** Keys of {@link TargetSettings}, used to pick target-level options. */
export const TARGET_SETTING_KEYS = Object.keys(targetShape) as Array<keyof TargetSettings>;

export const targetSettingsSchema = z.strictObject(targetShape) satisfies z.ZodType<TargetSettings>;

export const urlConfigSchema = z.strictObject({
  url: z.string().min(1),
  ...targetShape,
}) satisfies z.ZodType<UrlConfig>;

export const browserSettingsSchema = z.strictObject({
  headless: z.boolean().optional(),
  executablePath: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
}) satisfies z.ZodType<BrowserSettings>;

const runShape = {
  output: z.string().min(1).optional(),
  concurrency: z.number().int().min(1).max(RUN_LIMITS.maxConcurrency).optional(),
  retries: z.number().int().min(0).max(RUN_LIMITS.maxRetries).optional(),
  retryDelay: z.number().int().min(0).max(RUN_LIMITS.maxRetryDelay).optional(),
  existingFiles: z.enum(['skip', 'overwrite', 'error']).optional(),
  manifest: z.boolean().optional(),
  failFast: z.boolean().optional(),
  maxJobs: z.number().int().min(1).max(1_000_000).optional(),
  maxRunDuration: z
    .number()
    .int()
    .min(1000)
    .max(7 * 24 * 60 * 60 * 1000)
    .optional(),
  shareSession: z.boolean().optional(),
};

/** Keys of {@link RunSettings}, used to pick execution-level options. */
export const RUN_SETTING_KEYS = Object.keys(runShape) as Array<keyof RunSettings>;

export const configSchema = z.strictObject({
  ...targetShape,
  ...runShape,
  browser: browserSettingsSchema.optional(),
  domains: z.record(z.string().min(1), targetSettingsSchema).optional(),
  urls: z.array(z.union([z.string().min(1), urlConfigSchema])).optional(),
}) satisfies z.ZodType<BrowserCaptureConfig>;

/** Execution-level settings accepted by `capture()` / `crawl()` options. */
export const runOptionsSchema = z.strictObject({
  ...targetShape,
  ...runShape,
  launch: browserSettingsSchema.optional(),
});

export type RunSettingsInput = z.infer<typeof runOptionsSchema>;

const resizeSchema = z.strictObject({
  width: z.number().int().min(1).max(65_535).optional(),
  height: z.number().int().min(1).max(65_535).optional(),
  upscale: z.boolean().optional(),
});

/** Options accepted by `convert()`: shared encoding and run settings, plus resize. */
export const convertOptionsSchema = z.strictObject({
  formats: targetShape.formats,
  sourceFormats: targetShape.formats,
  quality: targetShape.quality,
  resize: resizeSchema.optional(),
  recursive: z.boolean().optional(),
  output: runShape.output,
  concurrency: runShape.concurrency,
  existingFiles: runShape.existingFiles,
  manifest: runShape.manifest,
});

export type ConvertOptionsInput = z.infer<typeof convertOptionsSchema>;

/** @throws {ConfigError} */
export function parseConvertOptions(input: unknown): ConvertOptionsInput {
  return parseWith(convertOptionsSchema, input, 'options');
}

function parseWith<T>(schema: z.ZodType<T>, input: unknown, label: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ConfigError(
      `Invalid ${label}:\n${z.prettifyError(result.error)}`,
      result.error.issues
    );
  }
  return result.data;
}

/**
 * Validates a configuration object. Returns a validated copy; the input is not modified.
 * @throws {ConfigError}
 */
export function parseConfig(input: unknown, source?: string): BrowserCaptureConfig {
  return parseWith(configSchema, input, source ? `configuration (${source})` : 'configuration');
}

/** @throws {ConfigError} */
export function parseRunOptions(input: unknown): RunSettingsInput {
  return parseWith(runOptionsSchema, input, 'options');
}

/** @throws {ConfigError} */
export function parseUrlConfig(input: unknown): UrlConfig {
  return parseWith(urlConfigSchema, input, 'URL target');
}

/**
 * Typed helper for configuration files. Returns the config unchanged;
 * validation happens when the config is loaded or used.
 */
export function defineConfig(config: BrowserCaptureConfig): BrowserCaptureConfig {
  return config;
}

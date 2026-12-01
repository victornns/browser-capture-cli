import { z } from 'zod';
import { ConfigError } from '../errors.js';
import type {
  BrowserCaptureConfig,
  BrowserSettings,
  TargetSettings,
  UrlConfig,
  ViewportName,
} from './types.js';

const viewportName = z.enum(['mobile', 'tablet', 'desktop', '4k'] satisfies ViewportName[]);
const positiveInt = z.number().int().positive();
const pathPrefix = z.string().startsWith('/', { message: 'Path prefixes must start with "/"' });

const crawlSettingsSchema = z.strictObject({
  enabled: z.boolean().optional(),
  maxDepth: z.number().int().min(0).optional(),
  allowedPaths: z.array(pathPrefix).optional(),
  excludedPaths: z.array(pathPrefix).optional(),
  delay: z.number().int().min(0).optional(),
});

const targetShape = {
  viewports: z.array(viewportName).min(1).optional(),
  userAgent: z.string().min(1).optional(),
  navigationTimeout: positiveInt.optional(),
  timeout: positiveInt.optional(),
  crawl: z.union([z.boolean(), crawlSettingsSchema]).optional(),
  network: z.strictObject({ allowPrivateNetwork: z.boolean().optional() }).optional(),
};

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

export const configSchema = z.strictObject({
  ...targetShape,
  output: z.string().min(1).optional(),
  browser: browserSettingsSchema.optional(),
  domains: z.record(z.string().min(1), targetSettingsSchema).optional(),
  urls: z.array(z.union([z.string().min(1), urlConfigSchema])).optional(),
}) satisfies z.ZodType<BrowserCaptureConfig>;

/** Execution-level settings accepted by `capture()` / `crawl()` options. */
export const runOptionsSchema = z.strictObject({
  ...targetShape,
  output: z.string().min(1).optional(),
  launch: browserSettingsSchema.optional(),
});

export type RunSettingsInput = z.infer<typeof runOptionsSchema>;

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

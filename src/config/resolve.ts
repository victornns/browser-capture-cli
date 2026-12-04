import { normalizeUrl } from '../crawler/url.js';
import * as path from 'node:path';
import {
  CONVERTED_DIR,
  DEFAULT_RUN_SETTINGS,
  DEFAULT_TARGET_SETTINGS,
  IMAGE_FORMATS,
} from './defaults.js';
import { type ConvertOptionsInput, RUN_SETTING_KEYS, TARGET_SETTING_KEYS } from './schema.js';
import type {
  BrowserCaptureConfig,
  BrowserSettings,
  MergedTargetSettings,
  ResolvedConvertSettings,
  ResolvedRunSettings,
  ResolvedTargetSettings,
  RunSettings,
  TargetSettings,
} from './types.js';
import { resolveViewports } from './viewports.js';

type DeepPartial<T> = T extends unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneValue) as T;
  if (isPlainObject(value)) {
    const out: PlainObject = {};
    for (const [key, child] of Object.entries(value)) out[key] = cloneValue(child);
    return out as T;
  }
  return value;
}

function mergeValue(base: unknown, override: unknown): unknown {
  if (override === undefined) return cloneValue(base);
  if (isPlainObject(override)) {
    const out: PlainObject = isPlainObject(base) ? cloneValue(base) : {};
    for (const [key, child] of Object.entries(override)) {
      if (child === undefined) continue;
      out[key] = mergeValue(out[key], child);
    }
    return out;
  }
  // Arrays replace (never concatenate); primitives, including falsy values, override.
  return cloneValue(override);
}

/**
 * Deep-merges layers from lowest to highest precedence.
 * - plain objects merge recursively
 * - arrays are replaced
 * - `undefined` never overrides; other falsy values (`false`, `0`, `''`) do
 * - inputs are never mutated; the result shares no references with them
 */
export function mergeSettings<T>(base: T, ...layers: Array<DeepPartial<T> | undefined>): T {
  let result = cloneValue(base);
  for (const layer of layers) {
    if (layer !== undefined) result = mergeValue(result, layer) as T;
  }
  return result;
}

/**
 * Extracts target-level keys and normalizes shorthands: `crawl: boolean` and the
 * deprecated `crawl.delay` alias of `crawl.crawlDelay` (`crawlDelay` wins in the same layer).
 */
function toTargetLayer(settings?: TargetSettings): DeepPartial<MergedTargetSettings> | undefined {
  if (!settings) return undefined;
  const layer: Record<string, unknown> = {};
  for (const key of TARGET_SETTING_KEYS) layer[key] = settings[key];
  const { crawl } = settings;
  if (typeof crawl === 'boolean') {
    layer.crawl = { enabled: crawl };
  } else if (crawl) {
    const { delay, ...rest } = crawl;
    layer.crawl = { ...rest, crawlDelay: rest.crawlDelay ?? delay };
  }
  return layer as DeepPartial<MergedTargetSettings>;
}

export function findDomainSettings(
  domains: BrowserCaptureConfig['domains'],
  hostname: string
): TargetSettings | undefined {
  if (!domains) return undefined;
  const host = hostname.toLowerCase();
  for (const [key, settings] of Object.entries(domains)) {
    if (key.toLowerCase() === host) return settings;
  }
  return undefined;
}

/** Indexes `config.urls` entries with settings by normalized URL. */
export function indexUrlConfigs(urls: BrowserCaptureConfig['urls']): Map<string, TargetSettings> {
  const index = new Map<string, TargetSettings>();
  for (const entry of urls ?? []) {
    if (typeof entry === 'string') continue;
    const { url, ...settings } = entry;
    index.set(normalizeUrl(url), settings);
  }
  return index;
}

export interface TargetSettingsLayers {
  /** Global configuration (level 4); its `domains` provide level 3. */
  config?: BrowserCaptureConfig;
  /** Per-URL settings (level 2), lowest to highest precedence. */
  urlSettings?: Array<TargetSettings | undefined>;
  /** Explicit execution options (level 1). */
  explicit?: TargetSettings;
}

/**
 * Merges the settings layers for one URL. Precedence, highest first:
 * explicit options > per-URL > domain > global config > internal defaults.
 */
export function mergeTargetSettings(
  url: URL,
  layers: TargetSettingsLayers = {}
): MergedTargetSettings {
  return mergeSettings<MergedTargetSettings>(
    DEFAULT_TARGET_SETTINGS,
    toTargetLayer(layers.config),
    toTargetLayer(findDomainSettings(layers.config?.domains, url.hostname)),
    ...(layers.urlSettings ?? []).map(toTargetLayer),
    toTargetLayer(layers.explicit)
  );
}

/**
 * Resolves the settings for one URL ({@link mergeTargetSettings}); viewports are resolved last
 * and validated against the resolved limits.
 * @throws {ConfigError} for duplicate viewport names or viewports above the limits.
 */
export function resolveTargetSettings(
  url: URL,
  layers: TargetSettingsLayers = {}
): ResolvedTargetSettings {
  const merged = mergeTargetSettings(url, layers);
  return {
    ...merged,
    viewports: resolveViewports(merged.viewports, merged.limits, {
      deviceScaleFactor: merged.deviceScaleFactor,
      outputScaleFactor: merged.outputScaleFactor,
    }),
  };
}

/**
 * Resolves execution-wide settings: explicit options > global config > internal defaults.
 */
export function resolveRunSettings(
  config?: BrowserCaptureConfig,
  explicit?: RunSettings & { launch?: BrowserSettings }
): ResolvedRunSettings {
  const pick = (source?: RunSettings) => {
    const layer: Record<string, unknown> = {};
    for (const key of RUN_SETTING_KEYS) layer[key] = source?.[key];
    return layer as Partial<RunSettings>;
  };
  return mergeSettings<ResolvedRunSettings>(
    DEFAULT_RUN_SETTINGS,
    { ...pick(config), browser: config?.browser },
    { ...pick(explicit), browser: explicit?.launch }
  );
}

/**
 * Resolves `convert()` settings: explicit options > global config > internal defaults.
 * Without an explicit `output`, files go to `<output>/converted` (`output` from the config or
 * the default).
 */
export function resolveConvertSettings(
  config?: BrowserCaptureConfig,
  explicit: ConvertOptionsInput = {}
): ResolvedConvertSettings {
  const target = mergeSettings<MergedTargetSettings>(
    DEFAULT_TARGET_SETTINGS,
    toTargetLayer(config),
    toTargetLayer({ formats: explicit.formats, quality: explicit.quality })
  );
  const run = resolveRunSettings(config, explicit);
  return {
    formats: target.formats,
    sourceFormats: explicit.sourceFormats ?? [...IMAGE_FORMATS],
    quality: target.quality,
    resize: { ...explicit.resize, upscale: explicit.resize?.upscale ?? false },
    recursive: explicit.recursive ?? false,
    output: explicit.output ?? path.join(run.output, CONVERTED_DIR),
    concurrency: run.concurrency,
    existingFiles: run.existingFiles,
    manifest: run.manifest,
  };
}

import { normalizeUrl } from '../crawler/url.js';
import { DEFAULT_RUN_SETTINGS, DEFAULT_TARGET_SETTINGS } from './defaults.js';
import type {
  BrowserCaptureConfig,
  BrowserSettings,
  ResolvedRunSettings,
  ResolvedTargetSettings,
  TargetSettings,
} from './types.js';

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

/** Extracts target-level keys and normalizes the `crawl: boolean` shorthand. */
function toTargetLayer(settings?: TargetSettings): DeepPartial<ResolvedTargetSettings> | undefined {
  if (!settings) return undefined;
  const { viewports, userAgent, navigationTimeout, timeout, crawl, network } = settings;
  return {
    viewports,
    userAgent,
    navigationTimeout,
    timeout,
    crawl: typeof crawl === 'boolean' ? { enabled: crawl } : crawl,
    network,
  };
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
 * Resolves the settings for one URL. Precedence, highest first:
 * explicit options > per-URL > domain > global config > internal defaults.
 */
export function resolveTargetSettings(
  url: URL,
  layers: TargetSettingsLayers = {}
): ResolvedTargetSettings {
  return mergeSettings<ResolvedTargetSettings>(
    DEFAULT_TARGET_SETTINGS,
    toTargetLayer(layers.config),
    toTargetLayer(findDomainSettings(layers.config?.domains, url.hostname)),
    ...(layers.urlSettings ?? []).map(toTargetLayer),
    toTargetLayer(layers.explicit)
  );
}

/**
 * Resolves execution-wide settings: explicit options > global config > internal defaults.
 */
export function resolveRunSettings(
  config?: BrowserCaptureConfig,
  explicit?: { output?: string; launch?: BrowserSettings }
): ResolvedRunSettings {
  return mergeSettings<ResolvedRunSettings>(
    DEFAULT_RUN_SETTINGS,
    { output: config?.output, browser: config?.browser },
    { output: explicit?.output, browser: explicit?.launch }
  );
}

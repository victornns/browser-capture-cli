import { indexUrlConfigs, resolveRunSettings, resolveTargetSettings } from '../config/resolve.js';
import {
  parseConfig,
  parseRunOptions,
  parseUrlConfig,
  RUN_SETTING_KEYS,
  TARGET_SETTING_KEYS,
} from '../config/schema.js';
import type {
  BrowserCaptureConfig,
  ResolvedRunSettings,
  ResolvedTargetSettings,
  TargetSettings,
} from '../config/types.js';
import { normalizeUrl } from '../crawler/url.js';
import { InputError } from '../errors.js';
import { createNetworkGuard, type NetworkGuard } from '../security/network.js';
import { validateTargetUrl } from '../security/url.js';
import type { CaptureOptions, ProgressEvent, Target, TargetRejection } from './types.js';

/**
 * Shared preparation for `capture()` and `crawl()`: validates options and config,
 * resolves settings per target and applies URL validation and network policy
 * before any browser is launched.
 */

export interface PreparedTarget {
  url: URL;
  /** Normalized URL. */
  href: string;
  settings: ResolvedTargetSettings;
}

export interface PreparedRun {
  runSettings: ResolvedRunSettings;
  targets: PreparedTarget[];
  rejected: TargetRejection[];
  guard: NetworkGuard;
  emit: (event: ProgressEvent) => void;
}

interface TargetEntry {
  input: string;
  settings?: TargetSettings;
}

function toEntries(
  targets: Target | Target[] | undefined,
  config: BrowserCaptureConfig | undefined
): TargetEntry[] {
  const list = targets === undefined ? (config?.urls ?? []) : [targets].flat();
  return list.map((target): TargetEntry => {
    if (typeof target === 'string') return { input: target };
    if (target instanceof URL) return { input: target.href };
    const { url, ...settings } = parseUrlConfig(target);
    return { input: url, settings };
  });
}

export async function prepareRun(
  targets: Target | Target[] | undefined,
  options: CaptureOptions
): Promise<PreparedRun> {
  const config = options.config === undefined ? undefined : parseConfig(options.config);
  const picked: Record<string, unknown> = { launch: options.launch };
  for (const key of [...TARGET_SETTING_KEYS, ...RUN_SETTING_KEYS]) {
    picked[key] = (options as Record<string, unknown>)[key];
  }
  const parsed = parseRunOptions(picked);
  const runExplicit: Record<string, unknown> = { launch: parsed.launch };
  const explicit: Record<string, unknown> = {};
  for (const key of RUN_SETTING_KEYS) runExplicit[key] = parsed[key];
  for (const key of TARGET_SETTING_KEYS) explicit[key] = parsed[key];

  const entries = toEntries(targets, config);
  if (entries.length === 0) {
    throw new InputError('No URLs to process. Pass URLs or set "urls" in the configuration.');
  }

  const emit = (event: ProgressEvent) => options.onProgress?.(event);
  const guard = createNetworkGuard();
  const urlIndex = indexUrlConfigs(config?.urls);
  const prepared: PreparedTarget[] = [];
  const rejected: TargetRejection[] = [];
  const seen = new Set<string>();

  const reject = (rejection: TargetRejection) => {
    rejected.push(rejection);
    emit({ type: 'target:rejected', rejection });
  };

  for (const entry of entries) {
    const validation = validateTargetUrl(entry.input);
    if (!validation.ok) {
      reject({ input: entry.input, error: validation.error });
      continue;
    }

    const href = normalizeUrl(validation.url.href);
    if (seen.has(href)) continue;
    seen.add(href);

    const settings = resolveTargetSettings(validation.url, {
      config,
      urlSettings: [urlIndex.get(href), entry.settings],
      explicit,
    });

    const decision = await guard.check(href, settings.network);
    if (!decision.allowed) {
      reject({
        input: entry.input,
        error: { code: 'BLOCKED_URL', message: `Blocked by network policy: ${decision.reason}` },
      });
      continue;
    }

    prepared.push({ url: validation.url, href, settings });
  }

  return {
    runSettings: resolveRunSettings(config, runExplicit),
    targets: prepared,
    rejected,
    guard,
    emit,
  };
}

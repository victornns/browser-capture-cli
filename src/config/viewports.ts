import { KnownDevices } from 'puppeteer';
import { ConfigError } from '../errors.js';
import { VIEWPORTS } from './defaults.js';
import type { CaptureLimits, Viewport, ViewportInput } from './types.js';

/** Largest image width WebP/AVIF can encode, in physical pixels. */
export const MAX_PHYSICAL_WIDTH = 16_383;

function toViewport(input: ViewportInput): Viewport {
  if (typeof input === 'string') return { ...VIEWPORTS[input] };

  if ('device' in input) {
    const descriptor = KnownDevices[input.device as keyof typeof KnownDevices];
    if (!descriptor) throw new ConfigError(`Unknown device "${input.device}"`);
    const { viewport, userAgent } = descriptor;
    return {
      name: input.name,
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
      emulation: 'device',
      isMobile: viewport.isMobile ?? false,
      hasTouch: viewport.hasTouch ?? false,
      device: input.device,
      userAgent,
    };
  }

  return {
    name: input.name,
    width: input.width,
    height: input.height,
    deviceScaleFactor: input.deviceScaleFactor ?? 1,
    emulation: 'responsive',
    isMobile: false,
    hasTouch: false,
  };
}

/**
 * Largest CSS height that fits the image limits for a viewport.
 */
export function maxCssHeight(viewport: Viewport, limits: Required<CaptureLimits>): number {
  const physicalWidth = viewport.width * viewport.deviceScaleFactor;
  const maxPhysicalHeight = Math.min(
    limits.maxHeight,
    Math.floor(limits.maxPixels / physicalWidth)
  );
  return Math.max(1, Math.floor(maxPhysicalHeight / viewport.deviceScaleFactor));
}

/**
 * Resolves presets, custom and device viewports and enforces name and resource limits.
 * @throws {ConfigError}
 */
export function resolveViewports(
  inputs: ViewportInput[],
  limits: Required<CaptureLimits>
): Viewport[] {
  const seen = new Set<string>();

  return inputs.map((input) => {
    const viewport = toViewport(input);
    const key = viewport.name.toLowerCase();
    if (seen.has(key)) throw new ConfigError(`Duplicate viewport name "${viewport.name}"`);
    seen.add(key);

    const physicalWidth = Math.round(viewport.width * viewport.deviceScaleFactor);
    const physicalHeight = Math.round(viewport.height * viewport.deviceScaleFactor);
    if (physicalWidth > MAX_PHYSICAL_WIDTH) {
      throw new ConfigError(
        `Viewport "${viewport.name}" is ${physicalWidth}px wide at scale ${viewport.deviceScaleFactor}; ` +
          `the maximum is ${MAX_PHYSICAL_WIDTH} physical pixels`
      );
    }
    if (physicalHeight > limits.maxHeight || physicalWidth * physicalHeight > limits.maxPixels) {
      throw new ConfigError(
        `Viewport "${viewport.name}" (${physicalWidth}×${physicalHeight} physical pixels) exceeds ` +
          `limits.maxHeight (${limits.maxHeight}) or limits.maxPixels (${limits.maxPixels})`
      );
    }
    return viewport;
  });
}

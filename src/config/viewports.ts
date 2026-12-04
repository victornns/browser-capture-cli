import { KnownDevices } from 'puppeteer';
import { ConfigError } from '../errors.js';
import { CAPTURE_TILE_MAX_HEIGHT, VIEWPORTS } from './defaults.js';
import type { CaptureLimits, Viewport, ViewportInput } from './types.js';

/** Widest capture, in physical pixels (also within every export format's limit). */
export const MAX_PHYSICAL_WIDTH = CAPTURE_TILE_MAX_HEIGHT;

export interface ScaleSettings {
  /** Global capture scale (presets and custom viewports without their own). */
  deviceScaleFactor?: number;
  /** Global output scale. */
  outputScaleFactor?: number;
}

function toViewport(input: ViewportInput, scale: ScaleSettings): Viewport {
  if (typeof input === 'string') {
    const preset = { ...VIEWPORTS[input] };
    if (scale.deviceScaleFactor !== undefined) preset.deviceScaleFactor = scale.deviceScaleFactor;
    return preset;
  }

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
    deviceScaleFactor: input.deviceScaleFactor ?? scale.deviceScaleFactor ?? 1,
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

/** Pixels per CSS pixel of the exported files. */
export function outputScale(viewport: Pick<Viewport, 'deviceScaleFactor' | 'outputScaleFactor'>) {
  return viewport.outputScaleFactor ?? viewport.deviceScaleFactor;
}

/**
 * Resolves presets, custom and device viewports, applies the global capture and output scales
 * and enforces name and resource limits. The output scale never exceeds the capture scale
 * (no upscaling).
 * @throws {ConfigError}
 */
export function resolveViewports(
  inputs: ViewportInput[],
  limits: Required<CaptureLimits>,
  scale: ScaleSettings = {}
): Viewport[] {
  const seen = new Set<string>();

  return inputs.map((input) => {
    const viewport = toViewport(input, scale);
    viewport.outputScaleFactor = scale.outputScaleFactor ?? viewport.deviceScaleFactor;
    if (viewport.outputScaleFactor > viewport.deviceScaleFactor) {
      throw new ConfigError(
        `outputScaleFactor ${viewport.outputScaleFactor} exceeds the capture scale ` +
          `${viewport.deviceScaleFactor} of viewport "${viewport.name}"; upscaling is not supported ` +
          '(raise deviceScaleFactor or lower outputScaleFactor)'
      );
    }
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

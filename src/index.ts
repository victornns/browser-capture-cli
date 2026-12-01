/**
 * browser-capture public API.
 */

export { capture } from './api/capture.js';
export { crawl } from './api/crawl.js';
export type {
  CaptureOptions,
  CaptureResult,
  CaptureStats,
  CrawlOptions,
  CrawlResult,
  ProgressEvent,
  RunOptions,
  Target,
  TargetRejection,
} from './api/types.js';

export { defineConfig } from './config/schema.js';
export { loadConfig } from './config/load.js';
export { DEFAULT_RUN_SETTINGS, DEFAULT_TARGET_SETTINGS, VIEWPORTS } from './config/defaults.js';
export type {
  BrowserCaptureConfig,
  BrowserSettings,
  CrawlSettings,
  NetworkSettings,
  TargetSettings,
  UrlConfig,
  Viewport,
  ViewportName,
} from './config/types.js';

export { readUrlFile, parseUrlList } from './input/url-file.js';

export type { CrawledPage, CrawlFailure } from './crawler/crawler.js';
export type {
  ScreenshotFailure,
  ScreenshotOutcome,
  ScreenshotSuccess,
} from './screenshot/screenshot.js';

export { BrowserCaptureError, ConfigError, InputError } from './errors.js';
export type { OperationError, OperationErrorCode, ThrownErrorCode } from './errors.js';

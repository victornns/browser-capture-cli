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
  CrawlReport,
  CrawlResult,
  CrawlTotals,
  ProgressEvent,
  RunOptions,
  Target,
  TargetRejection,
} from './api/types.js';

export { defineConfig } from './config/schema.js';
export { loadConfig } from './config/load.js';
export {
  DEFAULT_RUN_SETTINGS,
  DEFAULT_TARGET_SETTINGS,
  IMAGE_FORMATS,
  VIEWPORTS,
} from './config/defaults.js';
export type {
  AnimationMode,
  BrowserCaptureConfig,
  BrowserSettings,
  CaptureLimits,
  ColorScheme,
  CrawlScope,
  CrawlSettings,
  CrawlStrategy,
  CustomViewport,
  DeviceViewport,
  ImageFormat,
  NetworkSettings,
  QualitySettings,
  TargetSettings,
  UrlConfig,
  Viewport,
  ViewportInput,
  ViewportName,
} from './config/types.js';

export { readUrlFile, parseUrlList } from './input/url-file.js';

export type {
  CrawledPage,
  CrawlFailure,
  CrawlSkip,
  CrawlStats,
  CrawlStopReason,
  CrawlWarning,
  CrawlWarningCode,
  DiscoverySource,
  RobotsStatus,
  SeedCrawlSummary,
  SkipReason,
} from './crawler/types.js';
export type {
  ScreenshotFailure,
  ScreenshotOutcome,
  ScreenshotSuccess,
} from './screenshot/screenshot.js';
export type { FileFailure, FileResult, FileSuccess } from './screenshot/export.js';

export { BrowserCaptureError, ConfigError, InputError } from './errors.js';
export type {
  CaptureWarning,
  CaptureWarningCode,
  OperationError,
  OperationErrorCode,
  ThrownErrorCode,
} from './errors.js';

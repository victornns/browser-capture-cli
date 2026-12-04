/**
 * Browser Capture public API.
 */

export { capture } from './api/capture.js';
export { convert } from './api/convert.js';
export { crawl } from './api/crawl.js';
export type {
  CaptureOptions,
  CaptureResult,
  CaptureStats,
  ConvertFileResult,
  ConvertImageResult,
  ConvertOptions,
  ConvertProgressEvent,
  ConvertResult,
  ConvertStats,
  CrawlOptions,
  CrawlReport,
  CrawlResult,
  CrawlTotals,
  ProgressEvent,
  RunInfo,
  RunOptions,
  RunStopReason,
  RunWarning,
  Target,
  TargetRejection,
  ViewportSize,
} from './api/types.js';

export { defineConfig } from './config/schema.js';
export { loadConfig } from './config/load.js';
export {
  DEFAULT_RUN_SETTINGS,
  DEFAULT_TARGET_SETTINGS,
  CONVERTED_DIR,
  IMAGE_FORMATS,
  MANIFEST_DIR,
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
  ExistingFilesPolicy,
  ImageFormat,
  NetworkSettings,
  QualitySettings,
  ResizeSettings,
  WebpQuality,
  RunSettings,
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
  ScreenshotSkipped,
  ScreenshotSuccess,
} from './screenshot/screenshot.js';
export type { FileFailure, FileResult, FileSkipped, FileSuccess } from './screenshot/export.js';
export { captureBaseName, pageDirectory } from './screenshot/naming.js';
export type { ManifestStatus, RunManifest } from './api/manifest.js';

export { BrowserCaptureError, ConfigError, InputError } from './errors.js';
export type {
  CaptureWarning,
  CaptureWarningCode,
  OperationError,
  OperationErrorCode,
  ThrownErrorCode,
} from './errors.js';

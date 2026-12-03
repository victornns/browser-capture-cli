/**
 * Error codes attached to definitive per-operation failures (returned in results, never thrown).
 */
export type OperationErrorCode =
  | 'INVALID_URL'
  | 'BLOCKED_URL'
  | 'NAVIGATION_FAILED'
  | 'HTTP_ERROR'
  | 'SELECTOR_TIMEOUT'
  | 'CAPTURE_FAILED'
  | 'EXPORT_FAILED'
  | 'OUTPUT_PATH_REJECTED'
  | 'FILE_EXISTS'
  | 'CANCELLED';

/**
 * Recoverable conditions: the capture still succeeds, but may be incomplete or imperfect.
 */
export type CaptureWarningCode =
  | 'NETWORK_IDLE_TIMEOUT'
  | 'FONTS_TIMEOUT'
  | 'IMAGES_TIMEOUT'
  | 'LAYOUT_UNSTABLE'
  | 'AUTOSCROLL_LIMIT'
  | 'PAGE_TRUNCATED'
  | 'FILENAME_COLLISION';

export interface CaptureWarning {
  code: CaptureWarningCode;
  message: string;
}

/**
 * Error codes of errors thrown by the public API.
 */
export type ThrownErrorCode = 'INVALID_CONFIG' | 'INVALID_INPUT' | 'BROWSER_LAUNCH_FAILED';

export interface OperationError {
  code: OperationErrorCode;
  message: string;
}

/**
 * Base class for errors raised by browser-capture.
 */
export class BrowserCaptureError extends Error {
  readonly code: OperationErrorCode | ThrownErrorCode;

  constructor(
    message: string,
    code: OperationErrorCode | ThrownErrorCode,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'BrowserCaptureError';
    this.code = code;
  }
}

/**
 * Thrown when a configuration object, config file or option is invalid.
 */
export class ConfigError extends BrowserCaptureError {
  readonly issues: readonly unknown[];

  constructor(message: string, issues: readonly unknown[] = [], options?: { cause?: unknown }) {
    super(message, 'INVALID_CONFIG', options);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

/**
 * Thrown when no usable input was provided (e.g. no URLs, unreadable URL file).
 */
export class InputError extends BrowserCaptureError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, 'INVALID_INPUT', options);
    this.name = 'InputError';
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const OPERATION_CODES: ReadonlySet<string> = new Set<OperationErrorCode>([
  'INVALID_URL',
  'BLOCKED_URL',
  'NAVIGATION_FAILED',
  'HTTP_ERROR',
  'SELECTOR_TIMEOUT',
  'CAPTURE_FAILED',
  'EXPORT_FAILED',
  'OUTPUT_PATH_REJECTED',
  'FILE_EXISTS',
  'CANCELLED',
]);

export function toOperationError(error: unknown, fallback: OperationErrorCode): OperationError {
  if (error instanceof BrowserCaptureError && OPERATION_CODES.has(error.code)) {
    return { code: error.code as OperationErrorCode, message: error.message };
  }
  return { code: fallback, message: errorMessage(error) };
}

import { RUN_LIMITS, TRANSIENT_HTTP_STATUSES } from '../config/defaults.js';
import type { OperationError } from '../errors.js';

/**
 * Retry policy: only transient failures are retried (network hiccups, timeouts, browser
 * target crashes, HTTP 408/429/500/502/503/504). Blocked URLs, invalid input, other HTTP
 * statuses, non-HTML responses, missing selectors, file conflicts, export errors and
 * cancellations are permanent and never retried.
 */

const TRANSIENT_NETWORK =
  /ERR_(CONNECTION_(RESET|CLOSED|REFUSED|ABORTED|TIMED_OUT|FAILED)|TUNNEL_CONNECTION_FAILED|TIMED_OUT|NETWORK_CHANGED|EMPTY_RESPONSE|INTERNET_DISCONNECTED|NETWORK_IO_SUSPENDED|SOCKET_NOT_CONNECTED|HTTP2_PROTOCOL_ERROR|QUIC_PROTOCOL_ERROR|ADDRESS_UNREACHABLE)\b|Navigation timeout|timeout of \d+ ?ms exceeded/i;
const TRANSIENT_BROWSER = /Target closed|Session closed|Connection closed|Protocol error|crash/i;

export function isTransientError(error: OperationError): boolean {
  switch (error.code) {
    case 'NAVIGATION_FAILED':
      return TRANSIENT_NETWORK.test(error.message) || TRANSIENT_BROWSER.test(error.message);
    case 'CAPTURE_FAILED':
      return TRANSIENT_BROWSER.test(error.message) || /timed? ?out/i.test(error.message);
    case 'HTTP_ERROR':
      return error.status !== undefined && TRANSIENT_HTTP_STATUSES.has(error.status);
    default:
      return false;
  }
}

/** Exponential backoff: `base × 2^(attempt-1)`, capped. `attempt` starts at 1. */
export function retryBackoff(attempt: number, base: number): number {
  return Math.min(base * RUN_LIMITS.retryBackoffFactor ** (attempt - 1), RUN_LIMITS.maxRetryDelay);
}

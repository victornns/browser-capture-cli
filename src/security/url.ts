import type { OperationError } from '../errors.js';

export const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

export type UrlValidation = { ok: true; url: URL } | { ok: false; error: OperationError };

function invalid(message: string): UrlValidation {
  return { ok: false, error: { code: 'INVALID_URL', message } };
}

/**
 * Validates a target URL: absolute, http/https only, with a host and without embedded credentials.
 */
export function validateTargetUrl(input: string): UrlValidation {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return invalid(`Invalid URL: "${input}"`);
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    return invalid(
      `Unsupported protocol "${url.protocol}" in "${input}". Only http and https are allowed.`
    );
  }
  if (!url.hostname) {
    return invalid(`URL has no host: "${input}"`);
  }
  if (url.username || url.password) {
    return invalid(`URLs with embedded credentials are not allowed: "${url.host}"`);
  }

  return { ok: true, url };
}

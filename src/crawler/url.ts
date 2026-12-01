/**
 * URL helpers used by the crawler.
 */

export function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    // Remove trailing slash
    if (parsed.pathname.endsWith('/') && parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    // Remove hash
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return url;
  }
}

export function isSameDomain(url1: string, url2: string): boolean {
  try {
    return new URL(url1).hostname === new URL(url2).hostname;
  } catch {
    return false;
  }
}

export function isAllowedPath(url: string, allowedPaths: string[]): boolean {
  try {
    const { pathname } = new URL(url);
    if (allowedPaths.length === 0) {
      return true;
    }
    return allowedPaths.some((allowed) => pathname.startsWith(allowed));
  } catch {
    return false;
  }
}

export function isExcludedPath(url: string, excludedPaths: string[]): boolean {
  try {
    const { pathname } = new URL(url);
    return excludedPaths.some((excluded) => pathname.startsWith(excluded));
  } catch {
    return false;
  }
}

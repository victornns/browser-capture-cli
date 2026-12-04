import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Removes a temporary test directory, best effort. On Windows a file that Sharp or Chromium has
 * not released yet makes `rm` fail with EPERM/EBUSY: that is retried briefly and then ignored,
 * because a leftover directory in the OS temp folder must not fail the test that used it.
 */
export function removeTempDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Left for the OS (or the CI runner) to clean up.
  }
}

/** Files under `dir`, relative with forward slashes, sorted. Manifests excluded unless asked. */
export function listFiles(dir: string, options: { manifests?: boolean } = {}): string[] {
  if (!fs.existsSync(dir)) return [];
  const walk = (current: string, prefix: string): string[] =>
    fs.readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!options.manifests && !prefix && entry.name === '_manifests') return [];
        return walk(path.join(current, entry.name), relative);
      }
      return [relative];
    });
  return walk(dir, '').sort();
}

/** Host directory used for a local test server URL, e.g. `http_127.0.0.1_51234`. */
export function hostDir(url: string): string {
  const { hostname, port, protocol } = new URL(url);
  return `${protocol === 'http:' ? 'http_' : ''}${hostname}${port ? `_${port}` : ''}`;
}

/**
 * Creates a symbolic link, or skips the current test where the platform does not allow it
 * (Windows without the "create symbolic links" privilege).
 */
export function symlinkOrSkip(
  target: string,
  link: string,
  context: { skip: (note?: string) => void },
  type?: 'dir' | 'file' | 'junction'
): void {
  try {
    fs.symlinkSync(target, link, type);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') context.skip('symlinks not permitted');
    throw error;
  }
}

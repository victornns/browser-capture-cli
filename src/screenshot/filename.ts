/**
 * Screenshot file naming (unchanged scheme: path segments joined by dashes + viewport suffix).
 */

export function getFilenameFromUrl(url: string, extension: string = ''): string {
  try {
    let pathname = new URL(url).pathname;

    // Remove leading slash
    if (pathname.startsWith('/')) {
      pathname = pathname.slice(1);
    }

    // Replace slashes with dashes
    let filename = pathname.replace(/\//g, '-');

    // If empty, use 'index'
    if (filename === '' || filename === '-') {
      filename = 'index';
    }

    // Add extension if provided
    if (extension && !filename.endsWith(extension)) {
      filename += extension;
    }

    return filename;
  } catch {
    return 'unknown' + extension;
  }
}

/** `<path-segments>-<viewport>.png`, e.g. `docs-intro-desktop.png`. */
export function screenshotFilename(url: string, viewport: string): string {
  const base = getFilenameFromUrl(url, '.png').slice(0, -'.png'.length);
  return `${base}-${viewport}.png`;
}

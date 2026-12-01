/**
 * Screenshot file naming (unchanged scheme: path segments joined by dashes + viewport suffix).
 */

export function getFilenameFromUrl(url: string, extension: string = ''): string {
  try {
    let pathname = new URL(url).pathname;

    // Remove leading and trailing slashes (`/about/` and `/about` share a name; the run's
    // FilenameRegistry keeps both files if both are captured)
    pathname = pathname.replace(/^\/+|\/+$/g, '');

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

/** File name without extension: `<path-segments>-<viewport>`, e.g. `docs-intro-desktop`. */
export function screenshotStem(url: string, viewport: string): string {
  const base = getFilenameFromUrl(url, '.png').slice(0, -'.png'.length);
  return `${base}-${viewport}`;
}

/**
 * Reserves file stems for one run so that two captures never write the same file.
 * Stems are compared case-insensitively (case-insensitive file systems); a colliding
 * stem receives a numeric suffix (`-2`, `-3`, …). Each format then adds its own extension.
 */
export class FilenameRegistry {
  readonly #used = new Set<string>();

  reserve(stem: string): { stem: string; collided: boolean } {
    let candidate = stem;
    for (let n = 2; this.#used.has(candidate.toLowerCase()); n++) {
      candidate = `${stem}-${n}`;
    }
    this.#used.add(candidate.toLowerCase());
    return { stem: candidate, collided: candidate !== stem };
  }
}

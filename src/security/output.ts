import { lstat } from 'node:fs/promises';
import * as path from 'node:path';
import { BrowserCaptureError } from '../errors.js';

function reject(message: string): never {
  throw new BrowserCaptureError(message, 'OUTPUT_PATH_REJECTED');
}

/**
 * Resolves a generated file name inside the output directory.
 * Rejects names that are not a single path segment, escape the directory,
 * or point to an existing symbolic link.
 */
export async function resolveOutputFile(outputDir: string, filename: string): Promise<string> {
  const root = path.resolve(outputDir);

  if (!filename || filename === '.' || filename === '..' || filename !== path.basename(filename)) {
    reject(`Rejected output file name "${filename}"`);
  }

  const target = path.resolve(root, filename);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    reject(`Output file "${filename}" escapes the output directory ${root}`);
  }

  try {
    if ((await lstat(target)).isSymbolicLink()) {
      reject(`Refusing to write through symbolic link ${target}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  return target;
}

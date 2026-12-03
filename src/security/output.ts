import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import type { ExistingFilesPolicy } from '../config/types.js';
import { BrowserCaptureError } from '../errors.js';

/**
 * Output confinement and safe writes.
 *
 * - every path is relative to the output root and made of validated segments;
 * - directories are created one level at a time and must be real directories (no symlinks),
 *   so nothing can be redirected outside the root;
 * - files are written to a temporary sibling and then committed atomically: with
 *   `overwrite` by rename, otherwise by hard link, which fails if the file appeared meanwhile
 *   (no clobbering, no partially written files at the final path).
 */

function reject(message: string): never {
  throw new BrowserCaptureError(message, 'OUTPUT_PATH_REJECTED');
}

// Characters invalid on Windows (plus control characters) and path separators.
const UNSAFE_SEGMENT = /[<>:"/\\|?*]|\p{Cc}/u;

export function assertSafeSegment(segment: string): void {
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    UNSAFE_SEGMENT.test(segment) ||
    /[. ]$/.test(segment) ||
    segment.length > 255
  ) {
    reject(`Rejected output path segment "${segment}"`);
  }
}

/** Resolves a forward-slash relative path inside `root`, validating each segment. */
export function resolveOutputPath(root: string, relativePath: string): string {
  const base = path.resolve(root);
  const segments = relativePath.split('/');
  segments.forEach(assertSafeSegment);
  const target = path.resolve(base, ...segments);
  const relative = path.relative(base, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    reject(`Output path "${relativePath}" escapes the output directory ${base}`);
  }
  return target;
}

/**
 * Creates `segments` below `root`, one directory at a time. Existing components must be real
 * directories: symbolic links and files are rejected. Safe under concurrent creation.
 */
export async function ensureOutputDirectory(root: string, segments: string[]): Promise<string> {
  let current = path.resolve(root);
  await mkdir(current, { recursive: true });
  for (const segment of segments) {
    assertSafeSegment(segment);
    current = path.join(current, segment);
    try {
      await mkdir(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      reject(`Output directory component is not a plain directory: ${current}`);
    }
  }
  return current;
}

/** Size of an existing regular file, or `undefined` when there is none. Symlinks are rejected. */
export async function existingFileSize(file: string): Promise<number | undefined> {
  try {
    const info = await lstat(file);
    if (info.isSymbolicLink()) reject(`Refusing to use symbolic link ${file}`);
    if (!info.isFile()) reject(`Output path exists and is not a file: ${file}`);
    return info.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EINVAL']);

/**
 * Writes `data` to `file` atomically.
 * @returns `written` (new file), `replaced` (an existing file was replaced, `overwrite` only)
 *   or `exists` when the policy is not `overwrite` and the file already exists (also when it
 *   was created concurrently).
 */
export async function commitFile(
  file: string,
  data: Uint8Array,
  policy: ExistingFilesPolicy
): Promise<'written' | 'replaced' | 'exists'> {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, data, { flag: 'wx' });
    if (policy === 'overwrite') {
      const existed = (await existingFileSize(file)) !== undefined; // rejects symlinks, non-files
      await rename(temp, file); // atomic replace (also on Windows via MoveFileEx)
      return existed ? 'replaced' : 'written';
    }
    try {
      await link(temp, file);
      return 'written';
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (code === 'EEXIST') return 'exists';
      if (!LINK_UNSUPPORTED.has(code)) throw error;
    }
    // File systems without hard links: exclusive copy (still never clobbers).
    try {
      await copyFile(temp, file, constants.COPYFILE_EXCL);
      return 'written';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'exists';
      throw error;
    }
  } finally {
    await rm(temp, { force: true });
  }
}

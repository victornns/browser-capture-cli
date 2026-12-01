import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { errorMessage, InputError } from '../errors.js';

/**
 * Parses a URL list: one URL per line; blank lines and lines starting with `#` are ignored.
 */
export function parseUrlList(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

/**
 * Reads a URL list file (see {@link parseUrlList}).
 * @throws {InputError} when the file cannot be read.
 */
export async function readUrlFile(file: string, cwd: string = process.cwd()): Promise<string[]> {
  const absolute = path.resolve(cwd, file);
  let content: string;
  try {
    content = await readFile(absolute, 'utf8');
  } catch (error) {
    throw new InputError(`Cannot read URL file ${absolute}: ${errorMessage(error)}`, {
      cause: error,
    });
  }
  return parseUrlList(content);
}

import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConfigError, errorMessage } from '../errors.js';
import { parseConfig } from './schema.js';
import type { BrowserCaptureConfig } from './types.js';

const MODULE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts']);

/**
 * Loads and validates a configuration file.
 * Supports `.json` and JavaScript/TypeScript modules with a default export
 * (TypeScript files rely on Node.js native type stripping).
 * @throws {ConfigError}
 */
export async function loadConfig(
  file: string,
  cwd: string = process.cwd()
): Promise<BrowserCaptureConfig> {
  const absolute = path.resolve(cwd, file);
  const extension = path.extname(absolute).toLowerCase();

  let raw: unknown;
  try {
    if (extension === '.json') {
      raw = JSON.parse(await readFile(absolute, 'utf8'));
    } else if (MODULE_EXTENSIONS.has(extension)) {
      const mod = (await import(pathToFileURL(absolute).href)) as { default?: unknown };
      if (mod.default === undefined) {
        throw new ConfigError(`Config file ${absolute} must have a default export`);
      }
      raw = mod.default;
    } else {
      throw new ConfigError(
        `Unsupported config file extension "${extension}" (${absolute}). ` +
          'Use .json, .js, .mjs, .cjs, .ts or .mts.'
      );
    }
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`Failed to load config file ${absolute}: ${errorMessage(error)}`, [], {
      cause: error,
    });
  }

  return parseConfig(raw, absolute);
}

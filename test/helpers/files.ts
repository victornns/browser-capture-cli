import * as fs from 'node:fs';
import * as path from 'node:path';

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

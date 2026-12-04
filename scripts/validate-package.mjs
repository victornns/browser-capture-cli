#!/usr/bin/env node
/**
 * Validates the publishable package the way a user receives it:
 *
 * 1. `npm pack` (which runs the build) and checks the tarball contents;
 * 2. installs the tarball into a clean consumer project in a temporary directory;
 * 3. imports the API from ESM and CommonJS, type-checks a TypeScript consumer
 *    (ESM and CommonJS, `skipLibCheck: false`) and runs the CLI (help, version, usage error);
 * 4. captures a page served locally with the installed package (real Chromium and Sharp).
 *
 * Usage: node scripts/validate-package.mjs [--keep]
 */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const keep = process.argv.includes('--keep');
const windows = process.platform === 'win32';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-package-'));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? work,
    encoding: 'utf8',
    shell: windows && command === 'npm', // npm is a .cmd shim on Windows
    env: { ...process.env, ...options.env },
  });
  if (result.status !== (options.expectStatus ?? 0)) {
    throw new Error(
      `${command} ${args.join(' ')} exited with ${result.status}\n${result.stdout}\n${result.stderr}`
    );
  }
  return result.stdout;
}

function step(name) {
  console.log(`\n▶ ${name}`);
}

function check(condition, message) {
  if (!condition) throw new Error(`Check failed: ${message}`);
  console.log(`  ✓ ${message}`);
}

try {
  step('npm pack');
  const [packed] = JSON.parse(
    run('npm', ['pack', '--json', '--pack-destination', work], { cwd: root })
  );
  const files = packed.files.map((file) => file.path);
  const tarball = path.join(work, packed.filename);
  console.log(`  ${packed.filename}: ${files.length} files, ${(packed.size / 1024).toFixed(1)} kB`);
  for (const required of [
    'package.json',
    'README.md',
    'LICENSE',
    'CHANGELOG.md',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/cli/main.js',
  ]) {
    check(files.includes(required), `tarball contains ${required}`);
  }
  check(
    files.every(
      (file) =>
        file === 'package.json' || /^(dist\/|README\.md$|LICENSE$|CHANGELOG\.md$)/.test(file)
    ),
    'tarball contains only dist/, README.md, CHANGELOG.md, LICENSE and package.json'
  );
  check(!files.some((file) => file.endsWith('.test.js') || file.includes('/test/')), 'no tests');
  check(
    !files.some((file) => file.endsWith('.map') || file.endsWith('.tsbuildinfo')),
    'no build artifacts'
  );

  step('install into a clean consumer project');
  const consumer = path.join(work, 'consumer');
  fs.mkdirSync(consumer);
  fs.writeFileSync(
    path.join(consumer, 'package.json'),
    JSON.stringify({ name: 'consumer', private: true, type: 'module' }, null, 2)
  );
  run('npm', ['install', '--no-audit', '--no-fund', tarball], { cwd: consumer });
  check(fs.existsSync(path.join(consumer, 'node_modules', 'browser-capture')), 'installed');

  step('ESM and CommonJS entry points');
  fs.writeFileSync(
    path.join(consumer, 'esm.mjs'),
    `import { capture, crawl, defineConfig, VIEWPORTS, DEFAULT_RUN_SETTINGS } from 'browser-capture';
     if (typeof capture !== 'function' || typeof crawl !== 'function') throw new Error('exports');
     if (VIEWPORTS.desktop.width !== 1440 || DEFAULT_RUN_SETTINGS.concurrency !== 2) throw new Error('defaults');
     defineConfig({ viewports: ['mobile'] });
     console.log('esm ok');`
  );
  fs.writeFileSync(
    path.join(consumer, 'cjs.cjs'),
    `const api = require('browser-capture');
     if (typeof api.capture !== 'function') throw new Error('require(esm) failed');
     console.log('cjs ok');`
  );
  check(run(process.execPath, ['esm.mjs'], { cwd: consumer }).includes('esm ok'), 'ESM import');
  check(run(process.execPath, ['cjs.cjs'], { cwd: consumer }).includes('cjs ok'), 'CJS require');

  step('TypeScript consumers (skipLibCheck: false)');
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const typeRoots = [path.join(root, 'node_modules', '@types')];
  fs.writeFileSync(
    path.join(consumer, 'consumer.mts'),
    `import { capture, type CaptureResult, type BrowserCaptureConfig, type ScreenshotOutcome } from 'browser-capture';
     const config: BrowserCaptureConfig = { viewports: ['mobile', { name: 'og', width: 1200, height: 630 }], shareSession: false };
     const result: CaptureResult = await capture('https://example.com', { config, formats: ['png', 'webp'] });
     const first: ScreenshotOutcome | undefined = result.screenshots[0];
     if (first && !first.ok) console.log(first.error.code, first.error.status);
     export {};`
  );
  fs.writeFileSync(
    path.join(consumer, 'consumer.cts'),
    `import type { CaptureOptions } from 'browser-capture';
     const options: CaptureOptions = { concurrency: 1, existingFiles: 'overwrite' };
     export = options;`
  );
  for (const file of ['consumer.mts', 'consumer.cts']) {
    run(
      process.execPath,
      [
        tsc,
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        'false',
        '--module',
        'nodenext',
        '--moduleResolution',
        'nodenext',
        '--target',
        'es2024',
        '--lib',
        'es2024,dom',
        '--types',
        'node',
        '--typeRoots',
        typeRoots.join(','),
        file,
      ],
      { cwd: consumer }
    );
    check(true, `${file} type-checks`);
  }

  step('CLI');
  const cli = path.join(consumer, 'node_modules', 'browser-capture', 'dist', 'cli', 'main.js');
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  check(
    run(process.execPath, [cli, '--version'], { cwd: consumer }).trim() === version,
    '--version'
  );
  check(
    run(process.execPath, [cli, 'capture', '--help'], { cwd: consumer }).includes(
      '--share-session'
    ),
    'capture --help'
  );
  run(process.execPath, [cli, 'capture'], { cwd: consumer, expectStatus: 2 });
  check(true, 'usage error exits with 2');
  check(
    fs.existsSync(
      path.join(
        consumer,
        'node_modules',
        '.bin',
        windows ? 'browser-capture.cmd' : 'browser-capture'
      )
    ),
    'bin "browser-capture" is linked'
  );

  step('real capture with the installed package');
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>Package</title><h1 style="height:1500px">Hello</h1>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    // Asynchronous: the server above runs in this process and must keep answering.
    const child = spawn(
      process.execPath,
      [
        cli,
        'capture',
        url,
        '-v',
        'mobile',
        '-f',
        'png,webp,avif',
        '--allow-private-network',
        '-o',
        'shots',
      ],
      { cwd: consumer, stdio: 'inherit' }
    );
    const [code] = await once(child, 'exit');
    check(code === 0, 'capture exited with 0');
  } finally {
    server.close();
  }
  const shots = fs.readdirSync(path.join(consumer, 'shots'), { recursive: true }).map(String);
  for (const format of ['png', 'webp', 'avif']) {
    check(
      shots.some((file) => file.endsWith(`mobile-420@2x-fullpage.${format}`)),
      `${format} written`
    );
  }
  check(
    shots.some((file) => file.startsWith('_manifests') && file.endsWith('.json')),
    'manifest written'
  );

  step('offline convert with the installed package');
  const convertChild = spawn(
    process.execPath,
    [cli, 'convert', 'shots', '-r', '--width', '100', '-o', 'converted'],
    { cwd: consumer, stdio: 'inherit' }
  );
  const [convertCode] = await once(convertChild, 'exit');
  check(convertCode === 0, 'convert exited with 0');
  const converted = fs
    .readdirSync(path.join(consumer, 'converted'), { recursive: true })
    .map(String);
  for (const format of ['png', 'webp']) {
    check(
      converted.some((file) => new RegExp(`mobile-\\d+x\\d+@2x\\.${format}$`).test(file)),
      `converted ${format} written`
    );
  }

  console.log('\nPackage validation passed.');
} finally {
  if (keep) console.log(`\nKept ${work}`);
  else fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserCaptureError } from '../../src/errors.js';
import { createNetworkGuard, isPrivateAddress } from '../../src/security/network.js';
import {
  commitFile,
  ensureOutputDirectory,
  existingFileSize,
  resolveOutputPath,
} from '../../src/security/output.js';
import { validateTargetUrl } from '../../src/security/url.js';
import { symlinkOrSkip } from '../helpers/files.js';

const BLOCK = { allowPrivateNetwork: false };
const ALLOW_PRIVATE = { allowPrivateNetwork: true };

describe('validateTargetUrl', () => {
  it.each(['https://example.com/', 'http://example.com:8080/path?q=1'])('accepts %s', (input) => {
    const result = validateTargetUrl(input);
    expect(result.ok).toBe(true);
  });

  it.each([
    ['ftp://example.com/', 'Unsupported protocol'],
    ['file:///etc/passwd', 'Unsupported protocol'],
    ['javascript:alert(1)', 'Unsupported protocol'],
    ['data:text/html,hi', 'Unsupported protocol'],
    ['chrome://settings', 'Unsupported protocol'],
    ['/relative/path', 'Invalid URL'],
    ['', 'Invalid URL'],
    ['https://user:secret@example.com/', 'embedded credentials'],
  ])('rejects %s', (input, message) => {
    const result = validateTargetUrl(input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('INVALID_URL');
      expect(result.error.message).toContain(message);
    }
  });

  it('does not leak credentials in the error message', () => {
    const result = validateTargetUrl('https://user:secret@example.com/');
    expect(!result.ok && result.error.message).not.toContain('secret');
  });
});

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fd00::1',
    'fe80::1',
    'ff02::1',
    '::127.0.0.1', // IPv4-compatible
    '64:ff9b::a00:1', // NAT64 of 10.0.0.1
    '2002:a00:1::1', // 6to4 of 10.0.0.1
    '2001:db8::1',
    'fec0::1',
    '192.0.2.1',
    '198.51.100.7',
    '203.0.113.9',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
  ])('blocks %s', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each([
    '93.184.216.34',
    '8.8.8.8',
    '172.32.0.1',
    '192.169.0.1',
    '2606:4700::1111',
    '::ffff:8.8.8.8',
  ])('allows %s', (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });

  it('returns false for non-IP input', () => {
    expect(isPrivateAddress('example.com')).toBe(false);
  });
});

describe('createNetworkGuard', () => {
  const publicLookup = vi.fn(async () => ['93.184.216.34']);

  beforeEach(() => publicLookup.mockClear());

  it.each([
    'http://localhost:3000/',
    'http://app.localhost/',
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://0x7f.1/',
    'http://2130706433/',
  ])('blocks %s by default', async (url) => {
    const decision = await createNetworkGuard({ lookup: publicLookup }).check(url, BLOCK);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toMatch(/allowPrivateNetwork/);
  });

  it('allows private addresses when opted in', async () => {
    const guard = createNetworkGuard({ lookup: publicLookup });
    expect((await guard.check('http://127.0.0.1:8080/', ALLOW_PRIVATE)).allowed).toBe(true);
    expect((await guard.check('http://localhost/', ALLOW_PRIVATE)).allowed).toBe(true);
  });

  it('allows public hosts and IP literals', async () => {
    const guard = createNetworkGuard({ lookup: publicLookup });
    expect((await guard.check('https://example.com/', BLOCK)).allowed).toBe(true);
    expect((await guard.check('http://93.184.216.34/', BLOCK)).allowed).toBe(true);
  });

  it('blocks hostnames that resolve to private addresses', async () => {
    const guard = createNetworkGuard({ lookup: async () => ['93.184.216.34', '10.0.0.5'] });
    const decision = await guard.check('https://internal.example/', BLOCK);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('10.0.0.5');
  });

  it('fails closed when a hostname cannot be resolved', async () => {
    const guard = createNetworkGuard({
      lookup: async () => {
        throw new Error('ENOTFOUND');
      },
    });
    const decision = await guard.check('https://does-not-exist.example/', BLOCK);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('could not be resolved');
  });

  it('caches DNS decisions per host', async () => {
    const guard = createNetworkGuard({ lookup: publicLookup });
    await guard.check('https://example.com/a', BLOCK);
    await guard.check('https://example.com/b', BLOCK);
    expect(publicLookup).toHaveBeenCalledTimes(1);
  });

  it('allows inline protocols used by subresources', async () => {
    const guard = createNetworkGuard({ lookup: publicLookup });
    expect((await guard.check('data:image/png;base64,AAAA', BLOCK)).allowed).toBe(true);
    expect((await guard.check('about:blank', BLOCK)).allowed).toBe(true);
  });

  it('blocks non-web protocols even when private networks are allowed', async () => {
    const guard = createNetworkGuard({ lookup: publicLookup });
    expect((await guard.check('file:///etc/passwd', ALLOW_PRIVATE)).allowed).toBe(false);
    expect((await guard.check('ftp://example.com/', ALLOW_PRIVATE)).allowed).toBe(false);
  });
});

describe('output confinement and safe writes', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-output-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('resolves validated relative paths inside the output directory', () => {
    expect(resolveOutputPath(dir, 'example.com/index/desktop-1440x900.png')).toBe(
      path.join(path.resolve(dir), 'example.com', 'index', 'desktop-1440x900.png')
    );
  });

  it.each([
    '',
    '.',
    '..',
    '../escape.png',
    'a/../../escape.png',
    'a//b.png',
    '/etc/passwd',
    'a\\b.png',
    'c:/x.png',
    'name?.png',
    'trailing./x.png',
    'null\u0000/x.png',
  ])('rejects %j', (relative) => {
    expect(() => resolveOutputPath(dir, relative)).toThrow(BrowserCaptureError);
  });

  it('creates nested directories and rejects symbolic links along the path', async (ctx) => {
    await ensureOutputDirectory(dir, ['example.com', 'docs']);
    expect(fs.statSync(path.join(dir, 'example.com', 'docs')).isDirectory()).toBe(true);

    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-outside-'));
    try {
      // A junction on Windows (no privilege needed); a plain symlink elsewhere.
      symlinkOrSkip(outside, path.join(dir, 'evil.com'), ctx, 'junction');
      await expect(ensureOutputDirectory(dir, ['evil.com', 'x'])).rejects.toMatchObject({
        code: 'OUTPUT_PATH_REJECTED',
      });
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('commits atomically and applies the existing-file policy', async () => {
    const file = path.join(dir, 'a.png');
    expect(await commitFile(file, Buffer.from('one'), 'skip')).toBe('written');
    expect(await commitFile(file, Buffer.from('two'), 'skip')).toBe('exists');
    expect(await commitFile(file, Buffer.from('two'), 'error')).toBe('exists');
    expect(fs.readFileSync(file, 'utf8')).toBe('one');
    expect(await commitFile(file, Buffer.from('three'), 'overwrite')).toBe('replaced');
    expect(await commitFile(path.join(dir, 'b.png'), Buffer.from('b'), 'overwrite')).toBe(
      'written'
    );
    fs.rmSync(path.join(dir, 'b.png'));
    expect(fs.readFileSync(file, 'utf8')).toBe('three');
    // No temporary files are left behind.
    expect(fs.readdirSync(dir)).toEqual(['a.png']);
  });

  it('never lets concurrent writers clobber each other', async () => {
    const file = path.join(dir, 'race.png');
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, (_, i) => commitFile(file, Buffer.from(`w${i}`), 'skip'))
    );
    expect(outcomes.filter((o) => o === 'written')).toHaveLength(1);
    expect(fs.readFileSync(file, 'utf8')).toMatch(/^w\d$/);
    expect(fs.readdirSync(dir)).toEqual(['race.png']);
  });

  it('refuses to use or replace symbolic links', async (ctx) => {
    const outside = path.join(os.tmpdir(), `bc-outside-${process.pid}.png`);
    fs.writeFileSync(outside, 'outside');
    try {
      symlinkOrSkip(outside, path.join(dir, 'link.png'), ctx);
      await expect(existingFileSize(path.join(dir, 'link.png'))).rejects.toMatchObject({
        code: 'OUTPUT_PATH_REJECTED',
      });
      await expect(
        commitFile(path.join(dir, 'link.png'), Buffer.from('x'), 'overwrite')
      ).rejects.toMatchObject({ code: 'OUTPUT_PATH_REJECTED' });
      expect(await commitFile(path.join(dir, 'link.png'), Buffer.from('x'), 'skip')).toBe('exists');
      expect(fs.readFileSync(outside, 'utf8')).toBe('outside');
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });
});

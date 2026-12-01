import type { LookupAddress, LookupOptions } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BrowserCaptureError } from '../../src/errors.js';
import { createPinnedLookup, fetchResource, type FetchOptions } from '../../src/security/http.js';
import { createNetworkGuard, type NetworkGuard } from '../../src/security/network.js';
import { startServer, type TestServer } from '../helpers/server.js';

const ALLOW = { allowPrivateNetwork: true };
const BLOCK = { allowPrivateNetwork: false };

describe('fetchResource', () => {
  let server: TestServer;
  const guard = createNetworkGuard();

  const options = (overrides: Partial<FetchOptions> = {}): FetchOptions => ({
    guard,
    policy: ALLOW,
    timeout: 5000,
    maxBytes: 1024 * 1024,
    userAgent: 'test-agent',
    ...overrides,
  });

  beforeAll(async () => {
    server = await startServer({
      '/robots.txt': { headers: { 'Content-Type': 'text/plain' }, body: 'User-agent: *\n' },
      '/hop1': { status: 301, headers: { Location: '/hop2' } },
      '/hop2': { status: 302, headers: { Location: '/robots.txt' } },
      '/loop': { status: 302, headers: { Location: '/loop' } },
      '/big': { headers: { 'Content-Type': 'text/plain' }, body: 'x'.repeat(5000) },
      '/sitemap.xml.gz': {
        headers: { 'Content-Type': 'application/gzip' },
        body: gzipSync('<urlset><url><loc>https://e.com/a</loc></url></urlset>'),
      },
      '/encoded': {
        headers: { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' },
        body: gzipSync('decoded body'),
      },
      '/bomb.gz': {
        headers: { 'Content-Type': 'application/gzip' },
        body: gzipSync('a'.repeat(200_000)),
      },
      '/slow': { delay: 2000, body: 'late' },
      '/to-private': (origin) => ({ status: 302, headers: { Location: `${origin}/robots.txt` } }),
    });
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    server.requests.length = 0;
  });

  it('fetches a resource and sends the user agent', async () => {
    const res = await fetchResource(server.url('/robots.txt'), options());
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe('User-agent: *\n');
    expect(server.requests[0]?.userAgent).toBe('test-agent');
  });

  it('follows redirects and reports the final URL', async () => {
    const res = await fetchResource(server.url('/hop1'), options());
    expect(res.url).toBe(server.url('/robots.txt'));
    expect(res.redirects).toEqual([server.url('/hop1'), server.url('/hop2')]);
  });

  it('limits redirects', async () => {
    await expect(fetchResource(server.url('/loop'), options({ maxRedirects: 3 }))).rejects.toThrow(
      /Too many redirects/
    );
  });

  it('decompresses gzip files and gzip content-encoding', async () => {
    const gz = await fetchResource(server.url('/sitemap.xml.gz'), options());
    expect(gz.body.toString()).toContain('<urlset>');
    const encoded = await fetchResource(server.url('/encoded'), options());
    expect(encoded.body.toString()).toBe('decoded body');
  });

  it('limits the size before and after decompression', async () => {
    await expect(fetchResource(server.url('/big'), options({ maxBytes: 1000 }))).rejects.toThrow(
      /exceeds 1000 bytes/
    );
    await expect(
      fetchResource(server.url('/bomb.gz'), options({ maxBytes: 10_000 }))
    ).rejects.toThrow(/oversized gzip/);
  });

  it('times out and honours abort', async () => {
    await expect(fetchResource(server.url('/slow'), options({ timeout: 200 }))).rejects.toThrow(
      /timed out/
    );
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    await expect(
      fetchResource(server.url('/slow'), options({ signal: controller.signal }))
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('blocks private targets without the opt-in', async () => {
    const error = await fetchResource(server.url('/robots.txt'), options({ policy: BLOCK })).catch(
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(BrowserCaptureError);
    expect((error as BrowserCaptureError).code).toBe('BLOCKED_URL');
    expect(server.requests).toEqual([]);
  });

  it('checks every redirect hop against the policy', async () => {
    // "public.test" is allowed by this guard and connected to the local server;
    // its redirect to 127.0.0.1 must be blocked by the real policy.
    const realGuard = createNetworkGuard();
    const publicGuard: NetworkGuard = {
      check: (url, policy) =>
        new URL(url).hostname === 'public.test'
          ? Promise.resolve({ allowed: true })
          : realGuard.check(url, policy),
    };
    const toLocal = ((
      _host: string,
      opts: LookupOptions,
      cb: (e: Error | null, a: string | LookupAddress[], f?: number) => void
    ) =>
      opts.all
        ? cb(null, [{ address: '127.0.0.1', family: 4 }])
        : cb(null, '127.0.0.1', 4)) as unknown as LookupFunction;

    const error = await fetchResource(
      `http://public.test:${server.port}/to-private`,
      options({ guard: publicGuard, policy: BLOCK, lookup: toLocal })
    ).catch((e: unknown) => e);

    expect((error as BrowserCaptureError).code).toBe('BLOCKED_URL');
    expect(server.requests.map((r) => r.path)).toEqual(['/to-private']);
  });
});

describe('createPinnedLookup', () => {
  const run = (lookup: LookupFunction, all: boolean) =>
    new Promise<{ error: NodeJS.ErrnoException | null; address: unknown }>((resolve) => {
      (
        lookup as unknown as (
          h: string,
          o: LookupOptions,
          cb: (e: NodeJS.ErrnoException | null, a: unknown) => void
        ) => void
      )('host.test', { all }, (error, address) => resolve({ error, address }));
    });

  it('refuses hostnames resolving to private addresses at connection time', async () => {
    const result = await run(
      createPinnedLookup(async () => ['93.184.216.34', '10.0.0.1']),
      false
    );
    expect(result.error?.code).toBe('EBLOCKED');
  });

  it('returns public addresses (single and all)', async () => {
    const lookup = createPinnedLookup(async () => ['93.184.216.34']);
    expect((await run(lookup, false)).address).toBe('93.184.216.34');
    expect((await run(lookup, true)).address).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });
});

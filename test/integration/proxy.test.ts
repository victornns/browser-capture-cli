import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import type { Browser } from 'puppeteer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertHtmlDocument, navigate, preparePage } from '../../src/browser/page.js';
import { launchBrowser, withPage, withSession } from '../../src/browser/session.js';
import { DEFAULT_RUN_SETTINGS } from '../../src/config/defaults.js';
import { resolveTargetSettings } from '../../src/config/resolve.js';
import { createNetworkGuard, isPrivateAddress } from '../../src/security/network.js';
import { type PolicyProxyOptions, startPolicyProxy } from '../../src/security/proxy.js';

/**
 * The policy proxy, end to end. Hostnames are resolved by test resolvers:
 * - `public.test` → 127.0.0.1, treated as a public address by the proxy under test;
 * - `internal.test` → 10.0.0.1 (private: never contacted);
 * - `rebind.test` → public for the request-interception guard, private for the proxy
 *   (a DNS rebinding between the policy check and the connection).
 */

const DNS: Record<string, string[]> = {
  'public.test': ['127.0.0.1'],
  'internal.test': ['10.0.0.1'],
  'rebind.test': ['10.0.0.2'],
};
const proxyOptions: PolicyProxyOptions = {
  resolve: async (host) => DNS[host] ?? [],
  isBlocked: (address) => address !== '127.0.0.1' && isPrivateAddress(address),
};
const guard = createNetworkGuard({
  lookup: async (host) => (host in DNS ? ['93.184.216.34'] : []),
});
const settings = resolveTargetSettings(new URL('http://public.test/'));

describe('policy proxy', () => {
  let server: http.Server;
  let port: number;
  const hits: string[] = [];
  const upgrades: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hits.push(`${req.headers.host?.split(':')[0]}${req.url}`);
      const pages: Record<string, string> = {
        '/': '<!doctype html><title>ok</title><p>ok</p>',
        '/ws': `<!doctype html><script>
          for (const host of ['public.test', 'internal.test']) {
            new WebSocket('ws://' + host + ':' + location.port + '/socket');
          }
          navigator.serviceWorker.register('/sw.js');
        </script>`,
      };
      if (req.url === '/sw.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(
          "self.addEventListener('install', () => { fetch('http://internal.test:' + location.port + '/from-sw').catch(() => {}); fetch('/sw-public').catch(() => {}); });"
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(pages[req.url ?? ''] ?? 'ok');
    });
    server.on('upgrade', (req, socket) => {
      upgrades.push(`${req.headers.host?.split(':')[0]}${req.url}`);
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  describe('as a forward proxy (no browser)', () => {
    const viaProxy = (proxyUrl: string, target: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const { hostname, port: proxyPort } = new URL(proxyUrl);
        const req = http.request(
          {
            host: hostname,
            port: proxyPort,
            path: target,
            headers: { host: new URL(target).host },
          },
          (res) => {
            let body = '';
            res.on('data', (chunk: Buffer) => (body += chunk.toString()));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          }
        );
        req.on('error', reject);
        req.end();
      });

    const tunnel = (proxyUrl: string, authority: string) =>
      new Promise<string>((resolve, reject) => {
        const { hostname, port: proxyPort } = new URL(proxyUrl);
        const socket = connect(Number(proxyPort), hostname, () => {
          socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
        });
        socket.once('data', (data) => {
          resolve(data.toString().split('\r\n')[0]!);
          socket.destroy();
        });
        socket.on('error', reject);
      });

    it('forwards allowed requests and refuses private destinations before connecting', async () => {
      const proxy = await startPolicyProxy(proxyOptions);
      try {
        hits.length = 0;
        const allowed = await viaProxy(proxy.url, `http://public.test:${port}/`);
        expect(allowed).toMatchObject({ status: 200, body: expect.stringContaining('ok') });
        const refused = await viaProxy(proxy.url, `http://internal.test:${port}/`);
        expect(refused.status).toBe(403);
        const loopback = await viaProxy(proxy.url, `http://localhost:${port}/`);
        expect(loopback.status).toBe(403);
        expect(await tunnel(proxy.url, `public.test:${port}`)).toMatch(/^HTTP\/1\.1 200/);
        expect(await tunnel(proxy.url, `internal.test:443`)).toMatch(/^HTTP\/1\.1 403/);
        expect(await tunnel(proxy.url, `127.0.0.2:443`)).toMatch(/^HTTP\/1\.1 403/);
        expect(hits).toEqual(['public.test/']);
        expect(proxy.blocked).toBe(4);
      } finally {
        await proxy.close();
      }
    });

    it('uses the real address policy by default', async () => {
      const proxy = await startPolicyProxy();
      try {
        expect((await viaProxy(proxy.url, `http://127.0.0.1:${port}/`)).status).toBe(403);
        expect(await tunnel(proxy.url, `[::1]:${port}`)).toMatch(/^HTTP\/1\.1 403/);
      } finally {
        await proxy.close();
      }
    });
  });

  describe('in Chromium', () => {
    let browser: Browser;

    beforeAll(async () => {
      browser = await launchBrowser({
        ...DEFAULT_RUN_SETTINGS.browser,
        // Service workers need a secure context.
        args: [
          ...DEFAULT_RUN_SETTINGS.browser.args,
          `--unsafely-treat-insecure-origin-as-secure=http://public.test:${port}`,
        ],
      });
    });

    afterAll(async () => {
      await browser?.close();
    });

    it('blocks WebSockets and service worker requests to private addresses', async () => {
      hits.length = 0;
      upgrades.length = 0;
      await withSession(
        { browser, settings: DEFAULT_RUN_SETTINGS.browser, proxy: proxyOptions },
        (session) =>
          session.withContext({ allowPrivateNetwork: false }, (context) =>
            withPage(context, async (page) => {
              const diagnostics = await preparePage(page, settings, guard);
              await navigate(page, `http://public.test:${port}/ws`, diagnostics, 'load');
              await new Promise((resolve) => setTimeout(resolve, 1500));
            })
          )
      );
      expect(upgrades).toEqual(['public.test/socket']);
      expect(hits).toContain('public.test/sw.js');
      expect(hits).toContain('public.test/sw-public');
      expect(hits.some((hit) => hit.startsWith('internal.test'))).toBe(false);
    });

    it('blocks a hostname rebound to a private address after the policy check', async () => {
      hits.length = 0;
      const error = await withSession(
        { browser, settings: DEFAULT_RUN_SETTINGS.browser, proxy: proxyOptions },
        (session) =>
          session.withContext({ allowPrivateNetwork: false }, (context) =>
            withPage(context, async (page) => {
              const diagnostics = await preparePage(page, settings, guard);
              const response = await navigate(page, `http://rebind.test:${port}/`, diagnostics);
              return assertHtmlDocument(page, response).catch((e: unknown) => e);
            })
          )
      );
      expect(error).toMatchObject({ code: 'HTTP_ERROR', status: 403 });
      expect(hits).toEqual([]);
    });
  });
});

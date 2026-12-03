import type { Browser, BrowserContext } from 'puppeteer';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { navigate, preparePage } from '../../src/browser/page.js';
import { launchBrowser, withPage } from '../../src/browser/session.js';
import { DEFAULT_RUN_SETTINGS } from '../../src/config/defaults.js';
import { resolveTargetSettings } from '../../src/config/resolve.js';
import type { ResolvedTargetSettings } from '../../src/config/types.js';
import { BrowserCaptureError } from '../../src/errors.js';
import { createNetworkGuard } from '../../src/security/network.js';
import { html, startServer, type TestServer } from '../helpers/server.js';

/**
 * Simulates a public site that tries to reach the local network:
 * Chromium maps `public.test` to 127.0.0.1, while the guard's resolver reports a
 * public address for it. Requests to 127.0.0.1 itself must be blocked by policy.
 */
describe('network policy enforcement in Chromium', () => {
  let server: TestServer;
  let browser: Browser;
  let context: BrowserContext;
  const lookup = async (host: string) => (host === 'public.test' ? ['93.184.216.34'] : []);

  const settings = (allowPrivateNetwork: boolean): ResolvedTargetSettings =>
    resolveTargetSettings(new URL('http://public.test/'), {
      explicit: { network: { allowPrivateNetwork } },
    });

  const publicUrl = (path: string) => `http://public.test:${server.port}${path}`;

  beforeAll(async () => {
    server = await startServer({
      '/page': (origin) => ({
        body: html(
          'Public page',
          `<img src="${origin}/pixel.png"><iframe src="${origin}/frame"></iframe>` +
            '<img src="/local-asset.png">'
        ),
      }),
      '/redirect': (origin) => ({ status: 302, headers: { Location: `${origin}/secret` } }),
      '/secret': html('Secret'),
      '/frame': html('Frame'),
      '/pixel.png': { headers: { 'Content-Type': 'image/png' }, body: '' },
      '/local-asset.png': { headers: { 'Content-Type': 'image/png' }, body: '' },
    });
    browser = await launchBrowser({
      ...DEFAULT_RUN_SETTINGS.browser,
      args: [`--host-resolver-rules=MAP public.test 127.0.0.1`],
    });
    context = await browser.createBrowserContext();
  });

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  beforeEach(() => {
    server.requests.length = 0;
    server.hits.length = 0;
  });

  const privateHits = () =>
    server.requests.filter((r) => r.host.startsWith('127.0.0.1')).map((r) => r.path);

  it('blocks private subresources and iframes of a public page', async () => {
    const guard = createNetworkGuard({ lookup });
    const blocked = await withPage(context, async (page) => {
      const diagnostics = await preparePage(page, settings(false), guard);
      await navigate(page, publicUrl('/page'), diagnostics);
      return diagnostics.blockedRequests;
    });

    expect(server.hits).toContain('/page');
    expect(server.hits).toContain('/local-asset.png'); // same public origin: allowed
    expect(privateHits()).toEqual([]);
    expect(blocked).toEqual(
      expect.arrayContaining([server.url('/pixel.png'), server.url('/frame')])
    );
  });

  it('blocks redirects from a public URL to a private address', async () => {
    const guard = createNetworkGuard({ lookup });
    const error = await withPage(context, async (page) => {
      const diagnostics = await preparePage(page, settings(false), guard);
      return navigate(page, publicUrl('/redirect'), diagnostics).catch((e: unknown) => e);
    });

    expect(error).toBeInstanceOf(BrowserCaptureError);
    expect((error as BrowserCaptureError).code).toBe('BLOCKED_URL');
    expect(server.hits).toEqual(['/redirect']);
  });

  it('allows everything on the private network when opted in', async () => {
    const guard = createNetworkGuard({ lookup });
    await withPage(context, async (page) => {
      const diagnostics = await preparePage(page, settings(true), guard);
      await navigate(page, publicUrl('/redirect'), diagnostics);
      expect(diagnostics.blockedRequests).toEqual([]);
    });
    expect(privateHits()).toContain('/secret');
  });
});

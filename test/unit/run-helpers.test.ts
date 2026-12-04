import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createRunId, displayPath } from '../../src/api/manifest.js';
import * as path from 'node:path';
import { resolveTargetSettings } from '../../src/config/resolve.js';
import type { TargetSettings } from '../../src/config/types.js';
import { captureFingerprint } from '../../src/screenshot/fingerprint.js';
import { redactText, redactUrl } from '../../src/security/redact.js';
import { runQueue } from '../../src/api/queue.js';
import { isTransientError, retryBackoff } from '../../src/api/retry.js';
import { DEFAULT_RUN_SETTINGS } from '../../src/config/defaults.js';
import { resolveRunSettings } from '../../src/config/resolve.js';
import { parseConfig } from '../../src/config/schema.js';
import { ConfigError, type OperationError } from '../../src/errors.js';

describe('isTransientError', () => {
  const error = (code: OperationError['code'], message: string): OperationError => ({
    code,
    message,
  });

  it.each([
    ['NAVIGATION_FAILED', 'Navigation failed: net::ERR_CONNECTION_RESET at http://x/'],
    ['NAVIGATION_FAILED', 'Navigation failed: net::ERR_EMPTY_RESPONSE at http://x/'],
    ['NAVIGATION_FAILED', 'Navigation failed: net::ERR_TIMED_OUT at http://x/'],
    ['NAVIGATION_FAILED', 'Navigation failed: Navigation timeout of 60000 ms exceeded'],
    ['NAVIGATION_FAILED', 'Navigation failed: Protocol error (Page.navigate): Target closed'],
    ['CAPTURE_FAILED', 'Protocol error (Page.captureScreenshot): Session closed'],
    ['NAVIGATION_FAILED', 'Navigation failed: net::ERR_TUNNEL_CONNECTION_FAILED at https://x/'],
  ] as const)('retries %s: %s', (code, message) => {
    expect(isTransientError(error(code, message))).toBe(true);
  });

  it.each([408, 429, 500, 502, 503, 504])('retries HTTP %i', (status) => {
    expect(isTransientError({ code: 'HTTP_ERROR', message: `HTTP ${status}`, status })).toBe(true);
  });

  it.each([400, 401, 403, 404, 410, 501])('never retries HTTP %i', (status) => {
    expect(isTransientError({ code: 'HTTP_ERROR', message: `HTTP ${status}`, status })).toBe(false);
  });

  it.each([
    ['NAVIGATION_FAILED', 'Navigation failed: net::ERR_NAME_NOT_RESOLVED at http://x/'],
    ['NAVIGATION_FAILED', 'Navigation failed: net::ERR_CERT_DATE_INVALID at https://x/'],
    ['BLOCKED_URL', 'Blocked by network policy: timeout'],
    ['SELECTOR_TIMEOUT', 'Selector "#x" did not appear within 1000ms: timed out'],
    ['EXPORT_FAILED', 'webp: Processed image is too large'],
    ['FILE_EXISTS', 'File already exists'],
    ['OUTPUT_PATH_REJECTED', 'Rejected output path segment'],
    ['CANCELLED', 'Interrupted: fail-fast'],
    ['INVALID_URL', 'Invalid URL'],
    ['UNSUPPORTED_CONTENT_TYPE', 'Unsupported content type "application/pdf"'],
    ['HTTP_ERROR', 'No HTTP response for the page'],
  ] as const)('never retries %s: %s', (code, message) => {
    expect(isTransientError(error(code, message))).toBe(false);
  });
});

describe('retryBackoff', () => {
  it('doubles from the base delay and is capped at 30 s', () => {
    expect([1, 2, 3].map((attempt) => retryBackoff(attempt, 1000))).toEqual([1000, 2000, 4000]);
    expect(retryBackoff(10, 1000)).toBe(30_000);
    expect(retryBackoff(1, 0)).toBe(0);
  });
});

describe('runQueue', () => {
  it('keeps input order and never exceeds the concurrency', async () => {
    let running = 0;
    let peak = 0;
    const results = await runQueue([50, 10, 30, 5, 20], { concurrency: 2 }, async (ms, index) => {
      running++;
      peak = Math.max(peak, running);
      await sleep(ms);
      running--;
      return index * 10;
    });
    expect(results).toEqual([0, 10, 20, 30, 40]);
    expect(peak).toBe(2);
  });

  it('stops starting jobs when canStart() turns false, leaving them undefined', async () => {
    let stop = false;
    const results = await runQueue(
      [1, 2, 3, 4],
      { concurrency: 1, canStart: () => !stop },
      async (n) => {
        if (n === 2) stop = true;
        return n;
      }
    );
    expect(results).toEqual([1, 2, undefined, undefined]);
  });

  it('rethrows the first error after the jobs in flight settle', async () => {
    const settled: number[] = [];
    await expect(
      runQueue([1, 2, 3], { concurrency: 2 }, async (n) => {
        if (n === 1) throw new Error('boom');
        await sleep(30);
        settled.push(n);
        return n;
      })
    ).rejects.toThrow('boom');
    expect(settled).toEqual([2]); // job 3 was never started
  });

  it('does nothing once the signal is aborted', async () => {
    const results = await runQueue(
      [1, 2],
      { concurrency: 2, signal: AbortSignal.abort() },
      async (n) => n
    );
    expect(results).toEqual([undefined, undefined]);
  });
});

describe('manifest helpers', () => {
  it('creates sortable, unique, file-name safe run ids', () => {
    const date = new Date('2026-12-02T01:02:03.456Z');
    const ids = new Set(Array.from({ length: 50 }, () => createRunId(date)));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^20261202T010203456Z-[0-9a-f]{6}$/);
  });

  it('redacts sensitive query parameter values and credentials only', () => {
    expect(
      redactUrl('https://u:p@example.com/a?token=abc&page=2&api_key=k&x-signature=s&q=hello')
    ).toBe(
      'https://example.com/a?token=REDACTED&page=2&api_key=REDACTED&x-signature=REDACTED&q=hello'
    );
    expect(redactUrl('https://example.com/a?keyword=shoes')).toBe(
      'https://example.com/a?keyword=shoes'
    );
    expect(redactUrl('not a url')).toBe('not a url');
  });

  it('redacts URLs inside messages and the absolute output root', () => {
    expect(
      redactText(
        'net::ERR_FAILED at https://u:p@x.com/a?token=s3cr3t&page=2. Saved in /home/me/out/a.png',
        '/home/me/out'
      )
    ).toBe('net::ERR_FAILED at https://x.com/a?token=REDACTED&page=2. Saved in <output>/a.png');
    // URLs without anything to redact are left exactly as written.
    expect(redactText('see https://example.com (docs)')).toBe('see https://example.com (docs)');
  });
});

describe('captureFingerprint', () => {
  const url = 'https://example.com/';
  const settings = (overrides: TargetSettings = {}) =>
    resolveTargetSettings(new URL(url), { explicit: overrides });
  const fp = (s = settings(), format: 'png' | 'webp' | 'avif' = 'png') =>
    captureFingerprint(url, s.viewports[0]!, s, format);

  it('is stable and depends on what changes the pixels', () => {
    expect(fp()).toBe(fp());
    expect(fp()).toMatch(/^[0-9a-f]{64}$/);
    expect(fp(settings({ hideSelectors: ['.ad'] }))).not.toBe(fp());
    expect(fp(settings({ colorScheme: 'dark' }))).not.toBe(fp());
    expect(fp(settings({ userAgent: 'Custom' }))).not.toBe(fp());
    expect(fp(settings(), 'webp')).not.toBe(fp());
    expect(fp(settings({ quality: { webp: 10 } }), 'webp')).not.toBe(fp(settings(), 'webp'));
    // Capture scale and output scale are distinct inputs.
    expect(fp(settings({ deviceScaleFactor: 1 }))).not.toBe(fp());
    expect(fp(settings({ outputScaleFactor: 1 }))).not.toBe(fp());
    expect(fp(settings({ deviceScaleFactor: 1 }))).not.toBe(fp(settings({ outputScaleFactor: 1 })));
  });

  it('ignores settings that do not affect a given file', () => {
    // WebP quality does not change the PNG; timeouts and crawl settings change nothing.
    expect(fp(settings({ quality: { webp: 10 } }))).toBe(fp());
    expect(fp(settings({ navigationTimeout: 5000, timeout: 1000 }))).toBe(fp());
    expect(fp(settings({ crawl: { enabled: true, maxPages: 3 } }))).toBe(fp());
  });
});

describe('run settings', () => {
  it('uses the documented defaults', () => {
    expect(resolveRunSettings()).toEqual(DEFAULT_RUN_SETTINGS);
    expect(DEFAULT_RUN_SETTINGS).toMatchObject({
      output: 'output',
      concurrency: 2,
      retries: 1,
      retryDelay: 1000,
      existingFiles: 'skip',
      manifest: true,
      failFast: false,
      maxJobs: 1000,
      maxRunDuration: 3_600_000,
    });
  });

  it('applies explicit > config > defaults and preserves false and 0', () => {
    const settings = resolveRunSettings(
      { concurrency: 4, manifest: false, retries: 3, existingFiles: 'error' },
      { concurrency: 1, retries: 0 }
    );
    expect(settings).toMatchObject({
      concurrency: 1,
      retries: 0,
      manifest: false,
      existingFiles: 'error',
    });
  });

  it.each<[string, unknown]>([
    ['zero concurrency', { concurrency: 0 }],
    ['excessive concurrency', { concurrency: 64 }],
    ['too many retries', { retries: 10 }],
    ['unknown policy', { existingFiles: 'replace' }],
    ['tiny run duration', { maxRunDuration: 10 }],
    ['zero jobs', { maxJobs: 0 }],
  ])('rejects %s', (_label, input) => {
    expect(() => parseConfig(input)).toThrow(ConfigError);
  });
});

describe('displayPath', () => {
  const cwd = path.resolve('project');

  it('shows paths inside the working directory relative to it, with forward slashes', () => {
    expect(displayPath(path.join(cwd, 'shots', 'a.png'), cwd)).toBe('shots/a.png');
    expect(displayPath(path.join(cwd, '..foo', 'a.png'), cwd)).toBe('..foo/a.png');
    expect(displayPath(cwd, cwd)).toBe('.');
  });

  it('shows only the last segment of paths outside it, never an absolute path', () => {
    expect(displayPath(path.resolve('other', 'shots', 'a.png'), cwd)).toBe('a.png');
    expect(displayPath(path.resolve(cwd, '..'), cwd)).toBe(path.basename(path.resolve(cwd, '..')));
    expect(path.isAbsolute(displayPath(path.resolve('elsewhere', 'x'), cwd))).toBe(false);
  });
});

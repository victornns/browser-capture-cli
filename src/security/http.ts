import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { NetworkSettings } from '../config/types.js';
import { BrowserCaptureError, errorMessage } from '../errors.js';
import { isPrivateAddress, type NetworkGuard } from './network.js';

/**
 * Minimal, policy-enforcing HTTP(S) GET used for robots.txt and sitemaps (outside Chromium).
 *
 * - every URL (including each redirect hop) is checked by the network guard;
 * - without `allowPrivateNetwork`, the connection itself resolves DNS through a pinned lookup
 *   that rejects private addresses, so a hostname cannot be re-resolved to a private address
 *   between the policy check and the connection (DNS rebinding);
 * - responses are size-limited before and after gzip decompression;
 * - timeouts and the caller's AbortSignal apply to the whole request chain.
 */

const gunzipAsync = promisify(gunzip);

export type HostResolver = (hostname: string) => Promise<string[]>;

const systemResolver: HostResolver = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses.map((a) => a.address));
    });
  });

/** A `net` lookup function that refuses to connect to private or reserved addresses. */
export function createPinnedLookup(resolver: HostResolver = systemResolver): LookupFunction {
  const lookup = (
    hostname: string,
    options: LookupOptions,
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number
    ) => void
  ) => {
    resolver(hostname).then(
      (addresses) => {
        const blocked = addresses.find(isPrivateAddress);
        if (blocked || addresses.length === 0) {
          const error: NodeJS.ErrnoException = new Error(
            blocked
              ? `${hostname} resolves to private or reserved address ${blocked}`
              : `${hostname} did not resolve`
          );
          error.code = 'EBLOCKED';
          callback(error, '', 0);
          return;
        }
        const entries = addresses.map((address) => ({ address, family: isIP(address) }));
        if (options.all) callback(null, entries);
        else callback(null, entries[0]!.address, entries[0]!.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, '', 0)
    );
  };
  return lookup as unknown as LookupFunction;
}

const pinnedSystemLookup = createPinnedLookup();

export interface FetchOptions {
  guard: NetworkGuard;
  policy: Required<NetworkSettings>;
  timeout: number;
  maxBytes: number;
  userAgent: string;
  accept?: string;
  maxRedirects?: number;
  signal?: AbortSignal;
  /** Connection-time DNS lookup override (tests). */
  lookup?: LookupFunction;
}

export interface FetchResponse {
  /** Final URL after redirects. */
  url: string;
  status: number;
  contentType: string;
  /** Decompressed body. */
  body: Buffer;
  redirects: string[];
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function requestOnce(url: URL, options: FetchOptions, signal: AbortSignal): Promise<RawResponse> {
  const client = url.protocol === 'https:' ? https : http;
  const lookup =
    options.lookup ?? (options.policy.allowPrivateNetwork ? undefined : pinnedSystemLookup);

  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const fail = (error: unknown) => settle(() => reject(error));

    const request = client.get(
      url,
      {
        signal,
        lookup,
        headers: {
          'user-agent': options.userAgent,
          accept: options.accept ?? '*/*',
          'accept-encoding': 'gzip',
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume();
          settle(() => resolve({ status, headers: response.headers, body: Buffer.alloc(0) }));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > options.maxBytes) {
            fail(new Error(`Response exceeds ${options.maxBytes} bytes`));
            request.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () =>
          settle(() => resolve({ status, headers: response.headers, body: Buffer.concat(chunks) }))
        );
        response.on('error', fail);
        response.on('aborted', () => fail(new Error('Response aborted')));
      }
    );
    request.on('error', fail);
  });
}

async function decompress(body: Buffer, maxBytes: number): Promise<Buffer> {
  try {
    return await gunzipAsync(body, { maxOutputLength: maxBytes });
  } catch (error) {
    throw new Error(`Invalid or oversized gzip data: ${errorMessage(error)}`, { cause: error });
  }
}

function isGzip(body: Buffer): boolean {
  return body.length > 2 && body[0] === 0x1f && body[1] === 0x8b;
}

/**
 * GETs a resource under the network policy, following up to `maxRedirects` redirects.
 * @throws {BrowserCaptureError} `BLOCKED_URL` when a hop is denied by the policy.
 * @throws the caller's abort reason when `options.signal` aborts.
 */
export async function fetchResource(rawUrl: string, options: FetchOptions): Promise<FetchResponse> {
  options.signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(Math.max(1, options.timeout));
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const maxRedirects = options.maxRedirects ?? 5;
  const redirects: string[] = [];
  let url = new URL(rawUrl);

  for (let hop = 0; ; hop++) {
    const decision = await options.guard.check(url.href, options.policy);
    if (!decision.allowed) {
      throw new BrowserCaptureError(`Blocked by network policy: ${decision.reason}`, 'BLOCKED_URL');
    }

    let response: RawResponse;
    try {
      response = await requestOnce(url, options, signal);
    } catch (error) {
      options.signal?.throwIfAborted();
      if (timeout.aborted) {
        throw new Error(`Request timed out after ${options.timeout}ms`, { cause: error });
      }
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EBLOCKED') {
        throw new BrowserCaptureError(
          `Blocked by network policy: ${errorMessage(error)}`,
          'BLOCKED_URL',
          { cause: error }
        );
      }
      throw error;
    }

    const location = response.headers.location;
    if (response.status >= 300 && response.status < 400 && location) {
      if (hop >= maxRedirects) throw new Error(`Too many redirects (> ${maxRedirects})`);
      redirects.push(url.href);
      url = new URL(location, url);
      continue;
    }

    let body = response.body;
    if (/\bgzip\b/i.test(String(response.headers['content-encoding'] ?? ''))) {
      body = await decompress(body, options.maxBytes);
    }
    if (isGzip(body)) body = await decompress(body, options.maxBytes);

    return {
      url: url.href,
      status: response.status,
      contentType: String(response.headers['content-type'] ?? ''),
      body,
      redirects,
    };
  }
}

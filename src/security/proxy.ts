import { lookup as dnsLookup } from 'node:dns';
import * as http from 'node:http';
import { isIP, type Socket, connect as netConnect } from 'node:net';
import type { Duplex } from 'node:stream';
import { DNS_LOOKUP_TIMEOUT } from '../config/defaults.js';
import { isPrivateAddress } from './network.js';

/**
 * Local forward proxy that enforces the private-network policy at connection time.
 *
 * Browser contexts that must not reach private addresses send all of their traffic through
 * it (pages, subresources, workers, service workers, WebSockets). For every connection the
 * proxy resolves the hostname itself, refuses it when any address is private or reserved,
 * and connects to the address it checked. This closes the gaps request interception cannot
 * cover: DNS rebinding between the policy check and Chromium's own resolution, WebSocket
 * connections and requests made by service workers.
 *
 * - `CONNECT host:port` (HTTPS, WSS and WS tunnels): checked, then tunnelled.
 * - `GET http://host/…` (plain HTTP): checked, then forwarded; refused requests get a 403.
 * The proxy listens on 127.0.0.1 only, on a random port, for the duration of a session.
 */

export type ProxyResolver = (hostname: string) => Promise<string[]>;

export interface PolicyProxyOptions {
  /** DNS resolver override (tests). */
  resolve?: ProxyResolver;
  /** Address policy override (tests). Default: {@link isPrivateAddress}. */
  isBlocked?: (address: string) => boolean;
}

export interface PolicyProxy {
  /** `http://127.0.0.1:<port>` */
  url: string;
  /** Connections refused by the policy so far. */
  readonly blocked: number;
  close(): Promise<void>;
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const systemResolve: ProxyResolver = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses.map((a) => a.address));
    });
  });

class PolicyRefusal extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`DNS lookup timed out after ${ms}ms`)), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Parses `host:port` / `[v6]:port` from a CONNECT request. */
function parseAuthority(authority: string): { host: string; port: number } | undefined {
  try {
    const url = new URL(`http://${authority}`);
    const port = Number(url.port || 80);
    if (!url.hostname || url.username || url.password || url.pathname !== '/') return undefined;
    return { host: url.hostname.replace(/^\[|\]$/g, ''), port };
  } catch {
    return undefined;
  }
}

function filterHeaders(raw: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    if (!HOP_BY_HOP.has(raw[i]!.toLowerCase())) out.push(raw[i]!, raw[i + 1]!);
  }
  return out;
}

export async function startPolicyProxy(options: PolicyProxyOptions = {}): Promise<PolicyProxy> {
  const resolve = options.resolve ?? systemResolve;
  const isBlocked = options.isBlocked ?? isPrivateAddress;
  const sockets = new Set<Duplex>();
  let blocked = 0;

  /** Resolves and checks a host; returns the address to connect to. */
  const authorize = async (host: string): Promise<string> => {
    const lower = host.toLowerCase();
    if (lower === 'localhost' || lower.endsWith('.localhost')) {
      throw new PolicyRefusal(`${host} is a loopback host`);
    }
    const addresses = isIP(lower) ? [lower] : await withTimeout(resolve(lower), DNS_LOOKUP_TIMEOUT);
    if (addresses.length === 0) throw new Error(`${host} did not resolve`);
    const denied = addresses.find(isBlocked);
    if (denied) throw new PolicyRefusal(`${host} resolves to private or reserved address`);
    return addresses[0]!;
  };

  const track = (socket: Duplex) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };

  const server = http.createServer((req, res) => {
    let target: URL;
    try {
      target = new URL(req.url ?? '');
      if (target.protocol !== 'http:' || target.username || target.password) throw new Error();
    } catch {
      res.writeHead(400).end();
      return;
    }

    authorize(target.hostname.replace(/^\[|\]$/g, '')).then(
      (address) => {
        const upstream = http.request({
          host: address,
          port: Number(target.port || 80),
          method: req.method,
          path: `${target.pathname}${target.search}`,
          headers: filterHeaders(req.rawHeaders),
          setHost: false,
          agent: false,
        });
        upstream.on('response', (response) => {
          res.writeHead(response.statusCode ?? 502, filterHeaders(response.rawHeaders));
          response.pipe(res);
          response.on('error', () => res.destroy());
        });
        upstream.on('error', () => {
          if (res.headersSent) res.destroy();
          else res.writeHead(502, { 'content-type': 'text/plain' }).end('Upstream error');
        });
        res.on('close', () => upstream.destroy());
        req.pipe(upstream);
      },
      (error: unknown) => {
        const refused = error instanceof PolicyRefusal;
        if (refused) blocked++;
        res
          .writeHead(refused ? 403 : 502, {
            'content-type': 'text/plain',
            'x-browser-capture': refused ? 'blocked' : 'error',
          })
          .end(refused ? 'Blocked by network policy' : 'Upstream error');
      }
    );
  });

  server.on('connection', track);

  server.on('connect', (req: http.IncomingMessage, client: Socket, head: Buffer) => {
    client.on('error', () => client.destroy());
    const authority = parseAuthority(req.url ?? '');
    if (!authority) {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    authorize(authority.host).then(
      (address) => {
        if (client.destroyed) return;
        const upstream = netConnect({ host: address, port: authority.port });
        track(upstream);
        upstream.once('connect', () => {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length > 0) upstream.write(head);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => {
          if (upstream.connecting) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          else client.destroy();
        });
        client.on('close', () => upstream.destroy());
        upstream.on('close', () => client.destroy());
      },
      (error: unknown) => {
        const refused = error instanceof PolicyRefusal;
        if (refused) blocked++;
        client.end(`HTTP/1.1 ${refused ? '403 Forbidden' : '502 Bad Gateway'}\r\n\r\n`);
      }
    );
  });

  // Plain `ws://` through a proxy is tunnelled with CONNECT by Chromium; refuse anything else.
  server.on('upgrade', (_req: http.IncomingMessage, socket: Duplex) => {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', fail);
      done();
    });
  });
  const { port } = server.address() as { port: number };

  return {
    url: `http://127.0.0.1:${port}`,
    get blocked() {
      return blocked;
    },
    close: () =>
      new Promise<void>((done) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => done());
      }),
  };
}

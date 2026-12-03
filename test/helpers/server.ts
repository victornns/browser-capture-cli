import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RouteResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Delay before responding, in milliseconds. */
  delay?: number;
  /** Drop the connection without a response (simulates a transient network failure). */
  destroy?: boolean;
}

export type Route = string | RouteResponse | ((origin: string) => RouteResponse);

export interface TestServer {
  /** e.g. `http://127.0.0.1:54321` */
  origin: string;
  port: number;
  url(path?: string): string;
  /** Request paths received, in order (`host + path` is in `requests`). */
  hits: string[];
  requests: Array<{ host: string; path: string; userAgent: string; cookie: string }>;
  /** Highest number of simultaneous requests for HTML documents seen so far. */
  maxInFlight: number;
  resetStats(): void;
  close(): Promise<void>;
}

export function html(title: string, body = ''): string {
  return `<!doctype html><html><head><title>${title}</title><style>body{margin:0}</style></head><body>${body}</body></html>`;
}

/** Starts an HTTP server on 127.0.0.1 with a random port. Unknown paths return 404. */
export async function startServer(routes: Record<string, Route>): Promise<TestServer> {
  const hits: string[] = [];
  const requests: Array<{ host: string; path: string; userAgent: string; cookie: string }> = [];
  let origin = '';
  let inFlight = 0;
  const stats = { maxInFlight: 0 };

  const server = http.createServer((req, res) => {
    const path = req.url ?? '/';
    hits.push(path);
    requests.push({
      host: req.headers.host ?? '',
      path,
      userAgent: req.headers['user-agent'] ?? '',
      cookie: req.headers.cookie ?? '',
    });

    const route = routes[path];
    if (route === undefined) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    const response: RouteResponse =
      typeof route === 'string'
        ? { body: route }
        : typeof route === 'function'
          ? route(origin)
          : route;
    const isDocument = !/\.\w+$/.test(path.split('?')[0]!) && path !== '/favicon.ico';
    if (isDocument) {
      inFlight++;
      stats.maxInFlight = Math.max(stats.maxInFlight, inFlight);
      res.on('close', () => inFlight--);
    }
    if (response.destroy) {
      req.socket.destroy();
      return;
    }
    const respond = () => {
      if (res.destroyed) return;
      res.writeHead(response.status ?? 200, {
        'Content-Type': 'text/html; charset=utf-8',
        ...response.headers,
      });
      res.end(response.body ?? '');
    };
    if (response.delay) setTimeout(respond, response.delay);
    else respond();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    port,
    url: (path = '/') => `${origin}${path}`,
    hits,
    requests,
    get maxInFlight() {
      return stats.maxInFlight;
    },
    resetStats() {
      hits.length = 0;
      requests.length = 0;
      stats.maxInFlight = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Reads width/height from a PNG header and checks the signature. */
export function pngSize(buffer: Buffer): { width: number; height: number } {
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('Not a PNG file');
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

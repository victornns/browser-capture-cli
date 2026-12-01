# browser-capture

Crawl websites and capture full-page screenshots with **Puppeteer** — as a typed Node.js library or from the command line.

- **Library-first**: `capture()` and `crawl()` return structured results; the CLI is a thin layer over them.
- **Zero-config**: pass a URL and get a PNG. Configuration is optional.
- **Secure by default**: only `http`/`https`, private networks blocked (including redirects and subresources), Chromium sandbox and site isolation kept, files confined to the output directory.

Requires **Node.js 24+**. `npm install` downloads a matching Chrome for Testing build into `~/.cache/puppeteer`
(reinstall with `npx puppeteer browsers install chrome`).

## CLI

```bash
# Screenshot one or more URLs (default viewport: desktop, output: output/screenshots)
browser-capture capture https://example.com https://example.com/about

# Choose viewports and output directory
browser-capture capture https://example.com -v mobile,desktop -o shots

# Read URLs from a file (one per line, "#" for comments)
browser-capture capture --input urls.txt

# Crawl from each URL and capture every discovered page
browser-capture capture https://example.com --crawl --max-depth 1

# Discover pages only: prints URLs to stdout, or writes them with -o
browser-capture crawl https://example.com --max-depth 2 > urls.txt

# Use a config file
browser-capture capture --config browser-capture.config.ts

# Local development: allow localhost / private addresses explicitly
browser-capture capture http://localhost:3000 --allow-private-network
```

| Exit code | Meaning |
| --- | --- |
| `0` | Every URL succeeded |
| `1` | Finished with failures (rejected URLs, failed pages) or runtime error |
| `2` | Usage error: invalid arguments, invalid config, no URLs, unreadable input |
| `130` | Interrupted (Ctrl+C); the browser is closed before exiting |

Viewport presets: `mobile` (375×667), `tablet` (768×1024), `desktop` (1920×1080), `4k` (3840×2160).

## Library

```ts
import { capture, crawl } from 'browser-capture-cli';

const result = await capture('https://example.com', { viewports: ['desktop', 'mobile'] });
for (const shot of result.screenshots) {
  console.log(shot.ok ? shot.path : `${shot.url}: ${shot.error.code} ${shot.error.message}`);
}

const { pages } = await crawl('https://example.com', { crawl: { maxDepth: 1 } });
```

`capture(targets?, options?)` accepts a URL string, a `URL`, a `{ url, ...settings }` object, or an array of them.
Without targets, `config.urls` is used. Crawling is disabled unless `crawl: true` (or `{ enabled: true }`).

Per-URL problems never throw; they are reported in the result:

```ts
interface CaptureResult {
  ok: boolean;            // nothing rejected, no crawl error, every screenshot succeeded
  outputDir: string;      // absolute
  screenshots: Array<
    | { ok: true; url; viewport; path; durationMs; blockedRequests }
    | { ok: false; url; viewport; error: { code; message }; durationMs; blockedRequests }
  >;
  rejected: Array<{ input; error }>;  // invalid or blocked before navigation
  crawl?: { pages; errors };          // when crawling was enabled
  stats: { targets; pages; screenshots; succeeded; failed; rejected };
  startedAt: string;
  durationMs: number;
}
```

Only invalid options/config (`ConfigError`), missing input (`InputError`) and browser launch failures
(`BrowserCaptureError` with code `BROWSER_LAUNCH_FAILED`) throw. An aborted `signal` rejects with an `AbortError`.

Other options: `browser` (reuse a Puppeteer `Browser`; it is never closed and an isolated context is used),
`launch` (headless, executablePath, args), `signal` (`AbortSignal`), `onProgress` (progress events), `output`.

Helpers: `loadConfig(file)`, `readUrlFile(file)`, `parseUrlList(text)`, `defineConfig(config)`, `VIEWPORTS`.

## Configuration

```ts
// browser-capture.config.ts
import { defineConfig } from 'browser-capture-cli';

export default defineConfig({
  output: 'shots',
  viewports: ['desktop'],
  crawl: { enabled: false, maxDepth: 2, allowedPaths: [], excludedPaths: ['/admin'], delay: 1000 },
  network: { allowPrivateNetwork: false },
  browser: { headless: true },
  domains: {
    'docs.example.com': { viewports: ['desktop', 'mobile'], crawl: true },
  },
  urls: ['https://example.com', { url: 'https://example.com/pricing', viewports: ['4k'] }],
});
```

Config files may be `.json`, `.js`, `.mjs`, `.cjs`, `.ts` or `.mts` (TypeScript via Node.js type stripping) with a
default export. Configuration is validated (unknown keys are errors).

**Precedence** (highest first): explicit options / CLI flags → per-URL settings → domain settings (exact hostname)
→ global config → internal defaults. Objects merge deeply, arrays replace, `undefined` is ignored, other falsy values
(`false`, `0`) apply. Configuration objects are never modified. Pages discovered by crawling use the settings of the
URL they were discovered from.

## Security model

- Targets must be absolute `http`/`https` URLs without embedded credentials.
- Navigation, every redirect hop and every subresource request are checked against the network policy.
  Loopback, private (RFC 1918), link-local (incl. `169.254.169.254`), CGNAT, multicast and reserved ranges are blocked,
  as are hostnames resolving to them and hosts that cannot be resolved. Opt in with
  `network.allowPrivateNetwork` / `--allow-private-network`.
- Chromium runs with its default sandbox, web security and site isolation. `browser.args` replaces the defaults; any
  weakening flag is an explicit caller decision.
- Screenshots are written only inside the output directory; names that escape it or existing symlinks are rejected.

## Development

```bash
npm test              # Vitest: unit + integration (real Chromium, local HTTP server)
npm run typecheck
npm run lint
npm run format:check
npm run build         # dist/ (ESM + .d.ts)
npm run cli -- capture https://example.com   # run the CLI from source
```

See [ARCHITECTURE.md](ARCHITECTURE.md).

## License

MIT

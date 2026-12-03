# browser-capture

Crawl websites and capture full-page screenshots with **Puppeteer** — as a typed Node.js library or from the command line.

- **Library-first**: `capture()` and `crawl()` return structured results; the CLI is a thin layer over them.
- **Zero-config**: pass a URL and get PNGs for four viewports. Configuration is optional.
- **Faithful**: real fonts and media, lazy loading via auto-scroll, readiness checks beyond `networkidle`.
- **Efficient**: each URL × viewport is captured once; PNG, WebP and AVIF are derived from that capture.
- **Secure by default**: only `http`/`https`, private networks blocked (including redirects and subresources),
  Chromium sandbox and site isolation kept, files confined to the output directory.

Requires **Node.js 24+**. `npm install` downloads a matching Chrome for Testing build into `~/.cache/puppeteer`
(reinstall with `npx puppeteer browsers install chrome`) and the prebuilt [sharp](https://sharp.pixelplumbing.com/)
binaries used for WebP/AVIF.

## CLI

```bash
# Screenshot one or more URLs (all four viewports, PNG, output: ./output)
browser-capture capture https://example.com https://example.com/about

# Viewports: presets and custom name=WIDTHxHEIGHT[@SCALE]; output directory
browser-capture capture https://example.com -v mobile,desktop,og=1200x630@2 -o shots

# Formats (all derived from one capture) and per-format quality
browser-capture capture https://example.com -f png,webp,avif --webp-quality 85 --avif-quality 70

# Viewport-only capture instead of the full page
browser-capture capture https://example.com --no-full-page

# Read URLs from a file (one per line, "#" for comments)
browser-capture capture --input urls.txt

# Crawl from each URL (sitemap + links) and capture every valid page found
browser-capture capture https://example.com --crawl --max-pages 20

# Discover pages only: prints final URLs to stdout, or writes them with -o
browser-capture crawl https://example.com --strategy sitemap > urls.txt
browser-capture crawl https://example.com --strategy links --max-depth 2 --include /docs --exclude '/docs/archive/**'

# Use a config file (all options below, including fidelity settings and device emulation)
browser-capture capture --config browser-capture.config.ts

# Local development: allow localhost / private addresses explicitly
browser-capture capture http://localhost:3000 --allow-private-network
```

| Exit code | Meaning |
| --- | --- |
| `0` | Every file was written |
| `1` | Finished with failures (rejected URLs, crawl errors such as 4xx/5xx pages, failed or partial captures) or runtime error |
| `2` | Usage error: invalid arguments, invalid config, no URLs, unreadable input |
| `130` | Interrupted (Ctrl+C); the browser is closed before exiting |

## Crawling

Crawling is disabled in `capture()` unless `crawl: true` / `--crawl`; `crawl()` always crawls.

| Option | Default | CLI | |
| --- | --- | --- | --- |
| `strategy` | `'auto'` | `--strategy` | `links` (BFS over links), `sitemap` (target + sitemap URLs), `auto` (both; links only when there is no sitemap) |
| `maxDepth` | `3` | `--max-depth` | Target = 0, sitemap URLs = 1, +1 per followed link; `0` = target only |
| `maxPages` | `50` | `--max-pages` | Valid pages per target (target included) |
| `maxDuration` | `120000` | `--max-duration` | Milliseconds per target, including robots.txt and sitemaps |
| `crawlDelay` | `500` | `--crawl-delay` | Milliseconds between navigations; a larger robots.txt `Crawl-delay` wins (capped at 10 s). `delay` is a deprecated alias |
| `respectRobotsTxt` | `true` | `--ignore-robots-txt` | Applies to discovered URLs, never to the target you asked for |
| `scope` | `'origin'` | `--scope` | `origin` (scheme + host + port), `hostname`, `subdomains` |
| `allowedPaths` / `excludedPaths` | `[]` | `--include` / `--exclude` | `/blog` matches `/blog` and `/blog/…` but not `/blogger`; `*` within a segment, `**` across segments |
| `maxQueryVariants` | `10` | — | Distinct query strings followed per path |
| `sitemaps` | `[]` | — | Extra sitemap URLs (besides robots.txt `Sitemap:` lines and `/sitemap.xml`) |

How it works, per target:

1. The target is loaded first; its **final URL after redirects** is the base for scope, robots.txt and sitemaps.
2. robots.txt is fetched (RFC 9309: a 4xx means no rules; a 5xx or network failure disallows all discovered URLs).
3. Links of the target and/or sitemap URLs are queued: sitemap XML, sitemap indexes, gzip and plain-text sitemaps.
4. The queue is processed breadth-first until it is empty (`completed`), `maxPages` is reached (`max-pages`) or
   `maxDuration` elapses (`max-duration`).

Only **2xx HTML** responses are pages. 4xx/5xx responses are errors (`HTTP_ERROR`); non-HTML documents, downloads,
redirects that leave the scope or land on an already-found page are skipped. URLs are normalized deterministically
(fragment and known tracking parameters such as `utm_*`, `gclid`, `fbclid` removed; other parameters, their order
and trailing slashes kept) and each one is considered once.

**Bounds** (per target): at most `maxPages × 5` URLs (min. 100) are ever queued; URLs over 2048 characters, paths with
more than 25 segments or a segment repeated 3 times are treated as traps; at most 1000 links per page; sitemaps:
20 files, index depth 2, 50 000 entries, 10 MB each (compressed and decompressed); robots.txt: 512 KB; 30 s per
robots.txt/sitemap request and 5 redirects.

Results (`crawl()`, and `capture().crawl`): `pages` (`url` = final URL, `requestedUrl`, `status`, `contentType`,
`depth`, `source`: `seed` | `sitemap` | `link`, `foundOn`), `errors`, `skipped` (with `reason`), `warnings`, and
`seeds[]` with `stopReason`, `robots` status, sitemaps read and statistics (including counts per skip reason).
Pages are unique across targets; `capture()` screenshots only these pages.

## Viewports

| Preset | Size (CSS px) |
| --- | --- |
| `mobile` | 420 × 932 |
| `tablet` | 768 × 1024 |
| `desktop` | 1440 × 900 |
| `wide` | 1920 × 1080 |

All four are captured by default. Presets and custom viewports are **responsive**: only the window size and pixel
density change. Custom viewports: `{ name, width, height, deviceScaleFactor? }` (scale defaults to `1`; sizes
100–7680, scale 0.5–4, names `[A-Za-z0-9_-]`, unique, max. 16 viewports).

**Device emulation** is opt-in: `{ name: 'iphone', device: 'iPhone 15 Pro' }` uses a Puppeteer device descriptor
(viewport, scale, mobile meta viewport, touch events and the device user agent).

## Formats

| Format | Encoding | Default |
| --- | --- | --- |
| `png` | Lossless, written exactly as captured by Chromium | ✓ |
| `webp` | `quality` 90 | |
| `avif` | `quality` 80, chroma subsampling 4:4:4 | |

`formats: ['png', 'webp', 'avif']`, `quality: { webp, avif }` (1–100). Images are never resized; every format has
the capture's physical dimensions (CSS size × `deviceScaleFactor`). A failed conversion only affects that format.

## Capture options

| Option | Default | |
| --- | --- | --- |
| `fullPage` | `true` | Full scrollable page, or only the viewport |
| `autoScroll` | `true` | Scroll through the page before a full-page capture to trigger lazy loading, then return to the top |
| `waitForFonts` | `true` | Wait for `document.fonts.ready` |
| `waitForImages` | `true` | Wait for images that started loading |
| `delay` | `500` | Extra milliseconds before capturing |
| `waitForSelector` | — | Required element; if it never appears the capture fails (`SELECTOR_TIMEOUT`) |
| `hideSelectors` | `[]` | `visibility: hidden` |
| `removeSelectors` | `[]` | Removed from the DOM before capturing |
| `animations` | `'allow'` | `'disable'` stops CSS animations/transitions and cancels Web Animations |
| `colorScheme` | `'light'` | Emulated `prefers-color-scheme` (`'light'` or `'dark'`) |
| `userAgent` | installed Chromium's | Without the "Headless" marker; device viewports use the device's |
| `limits.maxHeight` | `16383` | Max. image height in physical pixels (WebP/AVIF limit); taller pages are truncated |
| `limits.maxPixels` | `50000000` | Max. image area in physical pixels |
| `limits.scrollTimeout` | `15000` | Auto-scroll time budget (ms) |
| `limits.readyTimeout` | `10000` | Readiness budget (ms): network idle, fonts, images, layout stability; also the selector timeout |

Readiness after the `load` event: network idle (soft) → hidden selectors → `waitForSelector` → auto-scroll →
removed selectors → fonts → images → layout stability → `delay`. Slow or never-ending steps produce **warnings**
(`NETWORK_IDLE_TIMEOUT`, `FONTS_TIMEOUT`, `IMAGES_TIMEOUT`, `LAYOUT_UNSTABLE`, `AUTOSCROLL_LIMIT`, `PAGE_TRUNCATED`,
`FILENAME_COLLISION`) and the capture continues; navigation, selector, capture and export problems are **failures**.

## Library

```ts
import { capture, crawl } from 'browser-capture-cli';

const result = await capture('https://example.com', {
  viewports: ['desktop', { name: 'og', width: 1200, height: 630, deviceScaleFactor: 2 }],
  formats: ['png', 'avif'],
});
for (const file of result.files) {
  console.log(file.status === 'success' ? `${file.path} ${file.width}×${file.height} ${file.bytes}B` : file.error);
}

const { pages } = await crawl('https://example.com', { crawl: { maxDepth: 1 } });
```

`capture(targets?, options?)` accepts a URL string, a `URL`, a `{ url, ...settings }` object, or an array of them.
Without targets, `config.urls` is used. Crawling is disabled unless `crawl: true` (or `{ enabled: true }`).

Per-URL problems never throw; they are reported in the result:

```ts
interface CaptureResult {
  ok: boolean;              // nothing rejected, no crawl error, run completed, every screenshot success/skipped
  outputDir: string;        // absolute output root
  files: Array<             // one entry per URL × viewport × format, in job order
    | { status: 'success'; url; viewport; format; path; relativePath; width; height; bytes }
    | { status: 'skipped'; url; viewport; format; path; relativePath; reason: 'exists'; bytes }
    | { status: 'failed';  url; viewport; format; path; relativePath; error: { code; message } }
  >;
  screenshots: Array<{      // one entry per URL × viewport, in job order (not completion order)
    ok: boolean;
    status: 'success' | 'skipped' | 'partial' | 'failed' | 'cancelled';
    url; finalUrl?; viewport; width?; height?;   // physical pixels of the capture
    attempts;                                     // 0 when skipped, >1 after retries
    path?; error?; files; warnings; blockedRequests; durationMs;
  }>;
  rejected: Array<{ input; error }>;  // invalid or blocked before navigation
  crawl?: CrawlReport;                // when crawling was enabled (see Crawling)
  run: { id; stopReason: 'completed' | 'fail-fast' | 'max-run-duration'; warnings };
  manifestPath?: string;              // absolute path of the run manifest
  stats: { targets; pages; jobs; jobsDropped; screenshots; succeeded; skipped; failed; partial;
           cancelled; rejected; files; filesWritten; filesSkipped; filesFailed; retries; warnings };
  startedAt: string;
  durationMs: number;
}
```

Only invalid options/config (`ConfigError`), missing input (`InputError`) and browser launch failures
(`BrowserCaptureError` with code `BROWSER_LAUNCH_FAILED`) throw. An aborted `signal` rejects with an `AbortError`
(navigation, readiness waits, auto-scroll, retries and exports stop; files already written are kept and the
manifest records the partial run with status `aborted`).

Other options: `browser` (reuse a Puppeteer `Browser`; it is never closed and an isolated context is used),
`launch` (headless, executablePath, args), `signal` (`AbortSignal`), `onProgress` (progress events: `screenshot`,
`retry`, `manifest`, `crawl:*`, `target:rejected`), and the run options below.

Helpers: `loadConfig(file)`, `readUrlFile(file)`, `parseUrlList(text)`, `defineConfig(config)`, `VIEWPORTS`,
`IMAGE_FORMATS`.

### Output layout

```
output/
├── example.com/
│   ├── index/                          https://example.com/
│   │   ├── desktop-1440x900.png
│   │   └── desktop-1440x900.webp
│   ├── docs/intro/                     https://example.com/docs/intro
│   │   ├── mobile-420x932.png
│   │   ├── retina-800x600@2x.png       deviceScaleFactor 2
│   │   ├── desktop-1440x900-viewport.png   fullPage: false
│   │   └── desktop-1440x900-dark.png       colorScheme: 'dark'
│   └── list~3f9a1c0b2e/                https://example.com/list?page=2
├── http_localhost_3000/index/          http://localhost:3000/
└── _manifests/20261202T010203456Z-a1b2c3.json
```

- `<host>`: hostname, `http_` prefix for plain HTTP, `_<port>` for non-default ports.
- `<path>`: one directory per path segment, `index` for `/`; lowercase `[a-z0-9._-]`.
- When a URL cannot be represented exactly (query string, trailing slash, uppercase or special characters,
  reserved or over-long names), the last directory gets `~<hash>`: 10 hex characters of SHA-256 of the
  normalized URL. `~` never appears otherwise, so every URL maps to its own directory, the same one in every run.
- File names: `<viewport>-<width>x<height>[@<dpr>x][-viewport][-dark].<format>` (CSS viewport size).
- Names are safe on macOS, Linux and Windows (no reserved characters or device names, case-insensitive
  uniqueness, bounded length; keep the output root path short on Windows).

**Existing files** (`existingFiles`): `skip` (default) keeps them and does not capture again when every requested
format exists (missing formats are still produced); `overwrite` replaces them atomically; `error` reports
`FILE_EXISTS`. Files are written to a temporary sibling and committed atomically (rename, or a hard link that
never clobbers a file created meanwhile), so readers never see partial files.

### Runs: concurrency, retries, limits, manifest

| Option | Default | CLI | |
| --- | --- | --- | --- |
| `output` | `'output'` | `-o` | Output root |
| `concurrency` | `2` | `--concurrency` | Screenshot jobs in parallel (one browser, one page per job); crawling stays sequential |
| `retries` | `1` | `--retries` | Extra attempts for transient failures only (network resets/timeouts, browser target crashes) |
| `retryDelay` | `1000` | `--retry-delay` | Initial backoff in ms, doubled per attempt, max. 30 s |
| `existingFiles` | `'skip'` | `--existing` | `skip`, `overwrite` or `error` |
| `manifest` | `true` | `--no-manifest` | Write `<output>/_manifests/<runId>.json` |
| `failFast` | `false` | `--fail-fast` | Stop after the first failed screenshot; the rest is `cancelled` |
| `maxJobs` | `1000` | `--max-jobs` | Maximum URL × viewport jobs per run (extra jobs are dropped with a `JOB_LIMIT` warning) |
| `maxRunDuration` | `3600000` | `--max-run-duration` | Whole run, crawling included; remaining jobs are `cancelled` |

These are run-level settings (global config or explicit options). Never retried: blocked URLs, invalid input,
missing selectors, file conflicts, export errors, cancellations. Memory stays bounded: at most `concurrency`
captures are in memory, and formats are encoded one at a time from that single capture.

The **manifest** (never overwritten, written also for fail-fast, time-limited and aborted runs) contains the run id,
status, timestamps and duration, effective non-sensitive settings (run and per target), requested and final URLs,
viewports with DPR and capture mode, real dimensions, per-file formats, relative paths, bytes and status, warnings,
errors, crawl summary and statistics. Values of sensitive query parameters (`token`, `key`, `password`, `session`,
`signature`, …) are redacted; browser arguments, executable paths, headers and credentials are never written.

## Configuration

```ts
// browser-capture.config.ts
import { defineConfig } from 'browser-capture-cli';

export default defineConfig({
  output: 'shots',
  viewports: ['mobile', 'desktop', { name: 'iphone', device: 'iPhone 15 Pro' }],
  formats: ['png', 'webp'],
  quality: { webp: 85 },
  hideSelectors: ['.cookie-banner'],
  concurrency: 4,
  existingFiles: 'skip',
  crawl: { enabled: false, strategy: 'auto', maxPages: 50, excludedPaths: ['/admin/**'], crawlDelay: 500 },
  network: { allowPrivateNetwork: false },
  browser: { headless: true },
  domains: {
    'docs.example.com': { viewports: ['desktop'], colorScheme: 'dark', crawl: true },
  },
  urls: ['https://example.com', { url: 'https://example.com/pricing', viewports: ['wide'] }],
});
```

Config files may be `.json`, `.js`, `.mjs`, `.cjs`, `.ts` or `.mts` (TypeScript via Node.js type stripping) with a
default export. Configuration is validated (unknown keys are errors).

**Precedence** (highest first): explicit options / CLI flags → per-URL settings → domain settings (exact hostname)
→ global config → internal defaults. Objects merge deeply (e.g. `quality.webp` alone keeps the AVIF default), arrays
replace, `undefined` is ignored, other falsy values (`false`, `0`) apply. Configuration objects are never modified.
Pages discovered by crawling use the settings of the URL they were discovered from.

## Security model

- Targets must be absolute `http`/`https` URLs without embedded credentials.
- Navigation, every redirect hop and every subresource request (fonts and media included), as well as robots.txt and
  sitemap requests and their redirects, are checked against the network policy. robots.txt/sitemap requests also pin
  DNS at connection time, so a hostname cannot be re-resolved to a private address after the check. Loopback, private (RFC 1918), link-local (incl. `169.254.169.254`), CGNAT, multicast and reserved
  ranges are blocked, as are hostnames resolving to them and hosts that cannot be resolved. Opt in with
  `network.allowPrivateNetwork` / `--allow-private-network`.
- Chromium runs with its default sandbox, web security and site isolation. `browser.args` replaces the defaults; any
  weakening flag is an explicit caller decision.
- Files are written only inside the output directory; names that escape it or existing symlinks are rejected.
- Image size is bounded (`limits`), so infinite-scroll pages cannot exhaust memory.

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

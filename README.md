# Browser Capture

Crawl websites and capture full-page screenshots with **Puppeteer**, as a typed Node.js library or from the
command line.

- **Library-first**: `capture()` and `crawl()` return structured results; the CLI is a thin layer over them.
- **Zero-config**: pass a URL and get PNGs for four viewports. Configuration is optional.
- **Faithful**: real fonts and media, lazy loading via auto-scroll, readiness checks beyond `networkidle`.
- **Efficient**: each URL × viewport is captured once; PNG, WebP and AVIF are derived from that capture.
- **Deterministic output**: stable paths per URL and capture variant, atomic writes, a JSON manifest per run.
- **Secure by default**: only `http`/`https`, private networks blocked at request and connection level (redirects,
  subresources, WebSockets and service workers included), Chromium sandbox kept, one isolated browser context per
  job, files confined to the output directory. See [SECURITY.md](SECURITY.md).

## Contents

- [Requirements](#requirements) · [Installation](#installation) · [Quickstart](#quickstart)
- [CLI](#cli) · [Library API](#library-api) · [Configuration](#configuration)
- [Viewports](#viewports) · [Formats](#formats) · [Capture options](#capture-options) · [Run options](#run-options)
- [Crawling](#crawling) · [Output layout](#output-layout) · [Manifest](#manifest)
- [Security](#security) · [Limitations](#limitations) · [Troubleshooting](#troubleshooting)
- [Contributing](#contributing) · [License](#license)

## Requirements

- **Node.js 24** or later.
- macOS, Linux or Windows (x64 or arm64). The CI workflow runs the full test suite on all three.
- About 400 MB of disk space for the Chrome for Testing build that Puppeteer downloads.
- Linux: the system libraries Chromium needs. On Debian/Ubuntu,
  `npx puppeteer browsers install chrome --install-deps` installs them. Ubuntu 23.10+ restricts unprivileged
  user namespaces (AppArmor), which the Chromium sandbox needs: see [Troubleshooting](#troubleshooting).

## Installation

```bash
npm install browser-capture          # library + CLI in a project
npm install --global browser-capture # CLI on the PATH as `browser-capture`
npx browser-capture capture https://example.com   # run once without installing
```

Installing downloads a matching Chrome for Testing build into `~/.cache/puppeteer` and the prebuilt
[sharp](https://sharp.pixelplumbing.com/) binaries used for WebP and AVIF. The package is ESM; on Node.js 24 it can
also be loaded with `require()`.

## Quickstart

```bash
# PNG screenshots of a page at the four viewport presets, in ./output
browser-capture capture https://example.com

# Crawl a site and capture every page found, as PNG and WebP, desktop only
browser-capture capture https://example.com --crawl --max-pages 20 -v desktop -f png,webp
```

```ts
import { capture } from 'browser-capture';

const result = await capture('https://example.com', { viewports: ['mobile', 'desktop'] });
for (const file of result.files) {
  if (file.status === 'failed') console.error(file.url, file.error.code, file.error.message);
  else console.log(file.relativePath, file.status);
}
console.log(result.manifestPath);
```

## CLI

```text
browser-capture capture [urls...] [options]   capture screenshots
browser-capture crawl   [urls...] [options]   discover pages and print their URLs
browser-capture --help | --version
```

```bash
# Viewports: presets and custom name=WIDTHxHEIGHT[@SCALE]; output directory
browser-capture capture https://example.com -v mobile,desktop,og=1200x630@2 -o shots

# Formats (all derived from one capture) and per-format quality
browser-capture capture https://example.com -f png,webp,avif --webp-quality 85 --avif-quality 70

# Viewport-only capture instead of the full page
browser-capture capture https://example.com --no-full-page

# URLs from a file (one per line, "#" starts a comment), 4 jobs in parallel, stop at the first failure
browser-capture capture --input urls.txt --concurrency 4 --fail-fast

# Re-capture everything, replacing existing files
browser-capture capture https://example.com --existing overwrite

# Keep cookies and storage between pages (e.g. a consent banner accepted on the first page)
browser-capture capture https://example.com https://example.com/pricing --share-session

# Crawl from each URL (sitemap + links) and capture every valid page found
browser-capture capture https://example.com --crawl --max-pages 20 --exclude '/blog/**'

# Discover pages only: final URLs on stdout, or written to a file with -o
browser-capture crawl https://example.com --strategy sitemap > urls.txt
browser-capture crawl https://example.com --strategy links --max-depth 2 --include /docs -o docs-urls.txt

# A configuration file (every option, including fidelity settings and device emulation)
browser-capture capture --config browser-capture.config.ts

# Local development: allow localhost and private addresses explicitly
browser-capture capture http://localhost:3000 --allow-private-network
```

| `capture` flag | Default | Description |
| --- | --- | --- |
| `-o, --output <dir>` | `output` | Output root |
| `-v, --viewports <list>` | all presets | Presets and/or `name=WIDTHxHEIGHT[@SCALE]` |
| `-f, --formats <list>` | `png` | `png`, `webp`, `avif` |
| `--webp-quality <n>`, `--avif-quality <n>` | `90`, `80` | 1–100 |
| `--full-page` / `--no-full-page` | full page | Capture mode |
| `--crawl` | off | Crawl from each URL and capture the pages found |
| `--concurrency <n>` | `2` | Jobs in parallel (1–16) |
| `--retries <n>`, `--retry-delay <ms>` | `1`, `1000` | Retries of transient failures |
| `--existing <policy>` | `skip` | `skip`, `overwrite` or `error` |
| `--no-manifest` | manifest on | Do not write the run manifest |
| `--fail-fast` | off | Stop after the first failed screenshot |
| `--max-jobs <n>`, `--max-run-duration <ms>` | `1000`, `3600000` | Run limits |
| `--share-session` | isolated | Share cookies, storage and cache between jobs |

Shared by `capture` and `crawl`: `-i, --input <file>`, `-c, --config <file>`, `--strategy`, `--max-depth`,
`--max-pages`, `--max-duration`, `--crawl-delay`, `--scope`, `--include`, `--exclude`, `--ignore-robots-txt`,
`--allow-private-network` (see [Crawling](#crawling)). `crawl -o <file>` writes the URL list to a file.

Progress and summaries go to stderr (URLs with credentials or sensitive query parameters are redacted); `crawl`
prints URLs to stdout.

| Exit code | Meaning |
| --- | --- |
| `0` | Success: every screenshot succeeded or was up to date |
| `1` | Finished with failures (rejected URLs, crawl errors, failed, partial or cancelled screenshots) or runtime error |
| `2` | Usage error: invalid arguments or configuration, no URLs, unreadable input file |
| `130` | Interrupted (Ctrl+C or SIGTERM); the browser is closed and the manifest written before exiting (repeat to force) |

## Library API

```ts
import { capture, crawl, defineConfig, loadConfig } from 'browser-capture';

// URLs as strings, URL objects or { url, ...settings } objects
const result = await capture(
  ['https://example.com', { url: 'https://example.com/pricing', viewports: ['wide'] }],
  {
    viewports: ['desktop', { name: 'og', width: 1200, height: 630, deviceScaleFactor: 2 }],
    formats: ['png', 'avif'],
    output: 'shots',
    concurrency: 4,
    signal: AbortSignal.timeout(10 * 60_000),
    onProgress: (event) => {
      if (event.type === 'screenshot') console.log(`${event.index}/${event.total}`, event.result.status);
    },
  }
);

// Crawl only (no files written)
const { pages, errors } = await crawl('https://example.com', { crawl: { maxDepth: 1, maxPages: 30 } });

// Configuration files are optional; explicit options override them
const config = await loadConfig('browser-capture.config.ts');
await capture(undefined, { config }); // uses config.urls
```

`capture(targets?, options?)` and `crawl(targets?, options?)` accept a URL string, a `URL`, a
`{ url, ...settings }` object or an array of them; without targets, `config.urls` is used. Options are the
[target settings](#capture-options) and [run options](#run-options) plus:

| Option | Description |
| --- | --- |
| `config` | A global configuration object (`loadConfig()` / `defineConfig()`) |
| `launch` | Browser launch settings: `{ headless, executablePath, args }` (override `config.browser`) |
| `browser` | Reuse a connected Puppeteer `Browser`. It is never closed; the run works in contexts of its own. Without `allowPrivateNetwork` those contexts use a proxy on `127.0.0.1`, so the browser must run on the same machine |
| `signal` | `AbortSignal`: closes pages and contexts and rejects with an `AbortError` (the manifest still records the partial run) |
| `onProgress` | Progress events: `target:rejected`, `crawl:page`, `crawl:error`, `crawl:warning`, `crawl:done`, `screenshot` (with `jobIndex`), `retry`, `manifest` |

**Errors.** Per-URL problems never throw; they are reported in the result. Only invalid options or configuration
(`ConfigError`), missing input (`InputError`), browser launch failures (`BrowserCaptureError`, code
`BROWSER_LAUNCH_FAILED`) and aborts (`AbortError`) reject.

```ts
interface CaptureResult {
  ok: boolean;            // nothing rejected, no crawl error, run completed, every screenshot success/skipped
  outputDir: string;      // absolute output root
  screenshots: ScreenshotOutcome[]; // one per URL × viewport, in job order (not completion order)
  files: FileResult[];    // one per URL × viewport × format, in the same order
  rejected: TargetRejection[];      // invalid or blocked URLs, before any navigation
  crawl?: CrawlReport;    // when crawling was enabled for a target
  run: { id: string; stopReason: 'completed' | 'fail-fast' | 'max-run-duration'; warnings: RunWarning[] };
  manifestPath?: string;  // absolute path of the run manifest
  stats: CaptureStats;    // targets, pages, jobs, jobsDropped, screenshots, succeeded, skipped, failed,
                          // partial, cancelled, rejected, files, filesWritten, filesSkipped, filesFailed,
                          // retries, warnings
  startedAt: string;
  durationMs: number;
}

// ScreenshotOutcome: { ok, status, url, finalUrl?, viewport, width?, height?, attempts, path?, error?,
//                      files, warnings, blockedRequests, durationMs }
//   status: 'success'   captured; every file written or up to date
//           'skipped'   every file was up to date (same capture settings); no navigation
//           'partial'   captured; some formats failed
//           'failed'    nothing written (error.code tells why)
//           'cancelled' interrupted (abort, fail-fast, time limit); files written before are kept and listed
// FileResult: { status: 'success', width, height, bytes, replaced } | { status: 'skipped', reason: 'exists', bytes }
//           | { status: 'failed', error }, all with url, viewport, format, path, relativePath
```

| Error code | Meaning | Retried |
| --- | --- | --- |
| `INVALID_URL` | Not an absolute http(s) URL, or embedded credentials | — |
| `BLOCKED_URL` | Denied by the network policy (target, redirect hop) | no |
| `NAVIGATION_FAILED` | Network or browser failure while loading | transient causes only (resets, timeouts, crashes) |
| `HTTP_ERROR` | Non-2xx response (`error.status`) | 408, 429, 500, 502, 503, 504 |
| `UNSUPPORTED_CONTENT_TYPE` | Not `text/html` / `application/xhtml+xml`, or a download | no |
| `SELECTOR_TIMEOUT` | `waitForSelector` never matched | no |
| `CAPTURE_FAILED` | Screenshot failed or Chromium returned an invalid image | browser crashes and timeouts |
| `EXPORT_FAILED` | A format could not be encoded or written | no |
| `OUTPUT_PATH_REJECTED` | Unsafe output path (e.g. a symlink in the way) | no |
| `FILE_EXISTS` | `existingFiles: 'error'` and the file exists | no |
| `CANCELLED` | Interrupted or never started (abort, fail-fast, `maxRunDuration`) | no |

Other exports: `defineConfig`, `loadConfig(file)`, `readUrlFile(file)`, `parseUrlList(text)`, `VIEWPORTS`,
`IMAGE_FORMATS`, `DEFAULT_TARGET_SETTINGS`, `DEFAULT_RUN_SETTINGS`, `MANIFEST_DIR`, `captureBaseName()`,
`pageDirectory()`, the error classes and every result type.

## Configuration

```ts
// browser-capture.config.ts
import { defineConfig } from 'browser-capture';

export default defineConfig({
  output: 'shots',
  viewports: ['mobile', 'desktop', { name: 'iphone', device: 'iPhone 15 Pro' }],
  formats: ['png', 'webp'],
  quality: { webp: 85 },
  hideSelectors: ['.cookie-banner'],
  concurrency: 4,
  crawl: { enabled: false, strategy: 'auto', maxPages: 50, excludedPaths: ['/admin/**'] },
  network: { allowPrivateNetwork: false },
  browser: { headless: true },
  domains: {
    'docs.example.com': { viewports: ['desktop'], colorScheme: 'dark', crawl: true },
  },
  urls: ['https://example.com', { url: 'https://example.com/pricing', viewports: ['wide'] }],
});
```

Config files may be `.json`, `.js`, `.mjs`, `.cjs`, `.ts` or `.mts` (TypeScript through Node.js type stripping)
with a default export. They are validated on load; unknown keys and out-of-range values are errors. JavaScript and
TypeScript config files are executed: only load files you trust.

**Precedence** (highest first): explicit options / CLI flags → per-URL settings (`urls[]` entries and
`{ url, ... }` targets) → domain settings (exact hostname, case-insensitive) → global config → built-in defaults.

- Objects merge deeply (`quality: { webp: 70 }` keeps the AVIF default), arrays replace, `undefined` is ignored,
  other falsy values (`false`, `0`) apply. Configuration objects are never modified.
- Run options (`output`, `concurrency`, …, `browser`) come only from the global config and explicit options.
- Pages discovered by crawling use the settings of the target they were discovered from.
- `crawl: true` is shorthand for `{ enabled: true }`; `crawl.delay` is a deprecated alias of `crawl.crawlDelay`.
- Fallbacks: without `userAgent`, the installed Chromium's user agent is used without the "Headless" marker
  (device viewports use the device's); without a `Content-Type` header, Chromium's sniffed document type decides.

## Viewports

| Preset | Size (CSS px) |
| --- | --- |
| `mobile` | 420 × 932 |
| `tablet` | 768 × 1024 |
| `desktop` | 1440 × 900 |
| `wide` | 1920 × 1080 |

All four are captured by default. Presets and custom viewports are **responsive**: only the window size and pixel
density change. Custom viewports: `{ name, width, height, deviceScaleFactor? }` (scale defaults to `1`; sizes
100–7680, scale 0.5–4, names `[A-Za-z0-9_-]` up to 32 characters, unique, at most 16 viewports).

**Device emulation** is opt-in: `{ name: 'iphone', device: 'iPhone 15 Pro' }` uses a Puppeteer device descriptor
(viewport, scale, mobile meta viewport, touch events and the device user agent).

## Formats

| Format | Encoding | Default |
| --- | --- | --- |
| `png` | Lossless; Chromium's image data written unchanged | ✓ |
| `webp` | `quality: { webp: 90 }` | |
| `avif` | `quality: { avif: 80 }`, chroma subsampling 4:4:4 | |

Images are never resized: every format has the capture's physical dimensions (CSS size × `deviceScaleFactor`).
A failed conversion only affects that format (`partial`). WebP and AVIF are limited to 16 383 px per side, so
taller pages are truncated at `limits.maxHeight` with a `PAGE_TRUNCATED` warning. Every file carries a small XMP
packet with a fingerprint of its capture settings (a SHA-256 digest, see [Existing files](#existing-files)).

## Capture options

| Option | Default | Description |
| --- | --- | --- |
| `viewports` | all presets | See [Viewports](#viewports) |
| `formats`, `quality` | `['png']`, `{ webp: 90, avif: 80 }` | See [Formats](#formats) |
| `fullPage` | `true` | Full scrollable page, or only the viewport |
| `autoScroll` | `true` | Scroll through the page before a full-page capture to trigger lazy loading |
| `waitForFonts` | `true` | Wait for `document.fonts.ready` |
| `waitForImages` | `true` | Wait for images that started loading |
| `delay` | `500` | Extra milliseconds before capturing |
| `waitForSelector` | — | Required element; if it never appears the capture fails (`SELECTOR_TIMEOUT`) |
| `hideSelectors` | `[]` | `visibility: hidden !important` |
| `removeSelectors` | `[]` | Removed from the DOM before capturing |
| `animations` | `'allow'` | `'disable'` stops CSS animations and transitions and cancels Web Animations |
| `colorScheme` | `'light'` | Emulated `prefers-color-scheme` |
| `userAgent` | installed Chromium's | Device viewports use the device's |
| `navigationTimeout`, `timeout` | `60000`, `30000` | Navigation and other page operations (ms) |
| `limits.maxHeight` | `16383` | Maximum image height in physical pixels |
| `limits.maxPixels` | `50000000` | Maximum image area in physical pixels |
| `limits.scrollTimeout` | `15000` | Auto-scroll budget (ms) |
| `limits.readyTimeout` | `10000` | Readiness budget (ms); also the `waitForSelector` timeout |
| `network.allowPrivateNetwork` | `false` | Allow localhost and private addresses (local development) |
| `crawl` | `false` | See [Crawling](#crawling) |

**Page validation.** The main document must answer with a 2xx status and an HTML content type
(`text/html` or `application/xhtml+xml`). Other statuses fail with `HTTP_ERROR`; images, PDFs, JSON and downloads
fail with `UNSUPPORTED_CONTENT_TYPE`. Neither writes files.

**Readiness** after the `load` event: network idle → hidden selectors → `waitForSelector` → auto-scroll → removed
selectors → fonts → images → layout stability → `delay`. Slow or endless steps produce warnings
(`NETWORK_IDLE_TIMEOUT`, `FONTS_TIMEOUT`, `IMAGES_TIMEOUT`, `LAYOUT_UNSTABLE`, `AUTOSCROLL_LIMIT`,
`PAGE_TRUNCATED`, `FILENAME_COLLISION`) and the capture continues.

## Run options

Run options apply to a whole `capture()` run; set them in the global config or as explicit options.

| Option | Default | CLI | Description |
| --- | --- | --- | --- |
| `output` | `'output'` | `-o` | Output root, relative to the working directory |
| `concurrency` | `2` | `--concurrency` | Screenshot jobs in parallel (1–16). Crawling is sequential |
| `retries` | `1` | `--retries` | Extra attempts for transient failures (0–5) |
| `retryDelay` | `1000` | `--retry-delay` | Initial backoff in ms, doubled per attempt, at most 30 s |
| `existingFiles` | `'skip'` | `--existing` | `skip`, `overwrite` or `error` |
| `manifest` | `true` | `--no-manifest` | Write `<output>/_manifests/<runId>.json` |
| `failFast` | `false` | `--fail-fast` | Stop after the first failed screenshot; the rest is `cancelled` |
| `maxJobs` | `1000` | `--max-jobs` | URL × viewport jobs per run; extra jobs are dropped with a `JOB_LIMIT` warning |
| `maxRunDuration` | `3600000` | `--max-run-duration` | Whole run, crawling included; remaining work is `cancelled` |
| `shareSession` | `false` | `--share-session` | One browser context for all jobs instead of one per job |
| `browser` | `{ headless: true, args: ['--disable-dev-shm-usage'] }` | — | Launch settings; `args` replaces the default list |

- **Isolation.** By default every job (URL × viewport, including each retry) runs in a fresh browser context: no
  cookies, storage, cache or service workers carry over between pages. `shareSession` keeps one context for the
  run, so state set by one page (cookies, `localStorage`) is visible to the next. Each crawled target also gets its
  own context.
- **Retries** apply only to transient failures: network resets and timeouts, browser crashes and HTTP 408, 429,
  500, 502, 503 and 504. Blocked URLs, other HTTP statuses, non-HTML responses, missing selectors, file conflicts,
  export errors and cancellations are never retried.
- **Stops.** `failFast` and `maxRunDuration` interrupt jobs in flight and skip the rest; `capture()` resolves
  normally with `run.stopReason`. A target being crawled when the time runs out keeps the pages found so far
  (`stopReason: 'interrupted'` in its crawl summary). An abort `signal` rejects instead.
- **Memory** stays bounded: at most `concurrency` captures are in memory, and formats are encoded one at a time.

### Existing files

| Policy | Behaviour |
| --- | --- |
| `skip` (default) | A file is reused only when it was produced with the **same capture settings** (URL, viewport and emulation, user agent, rendering options, limits, network policy, format and quality). Up-to-date files are kept (`skipped`); stale files, and files without a fingerprint (e.g. from older versions), are captured again and replaced (`replaced: true`). When every file is up to date nothing is loaded |
| `overwrite` | Every file is captured again and replaced |
| `error` | An existing file fails with `FILE_EXISTS` (nothing is replaced) |

The fingerprint deliberately ignores timeouts, retries, concurrency and the browser version. Writes are atomic: a
temporary sibling file is renamed into place (`overwrite`, stale files) or hard-linked, which never clobbers a file
created meanwhile (new files), so readers never see partial files.

## Crawling

Crawling is off in `capture()` unless `crawl: true` / `--crawl`; `crawl()` always crawls.

| Option | Default | CLI | Description |
| --- | --- | --- | --- |
| `strategy` | `'auto'` | `--strategy` | `links` (breadth-first over links), `sitemap` (target + sitemap URLs), `auto` (both; links only when there is no sitemap) |
| `maxDepth` | `3` | `--max-depth` | Target = 0, sitemap URLs = 1, +1 per followed link; `0` = target only |
| `maxPages` | `50` | `--max-pages` | Valid pages per target, the target included |
| `maxDuration` | `120000` | `--max-duration` | Milliseconds per target, robots.txt and sitemaps included |
| `crawlDelay` | `500` | `--crawl-delay` | Milliseconds between navigations; a larger robots.txt `Crawl-delay` wins (capped at 10 s) |
| `respectRobotsTxt` | `true` | `--ignore-robots-txt` | Applies to discovered URLs, never to the target you asked for |
| `scope` | `'origin'` | `--scope` | `origin` (scheme + host + port), `hostname`, `subdomains` |
| `allowedPaths` / `excludedPaths` | `[]` | `--include` / `--exclude` | `/blog` matches `/blog` and `/blog/…` but not `/blogger`; `*` within a segment, `**` across segments |
| `maxQueryVariants` | `10` | — | Distinct query strings followed per path |
| `sitemaps` | `[]` | — | Extra sitemap URLs (besides robots.txt `Sitemap:` lines and `/sitemap.xml`) |

Per target:

1. The target is loaded first; its **final URL after redirects** is the base for scope, robots.txt and sitemaps.
2. robots.txt is fetched (RFC 9309: 4xx means no rules; 5xx or a network failure disallows discovered URLs).
3. Links of the target and/or sitemap URLs are queued (XML sitemaps, sitemap indexes, gzip and plain text).
4. The queue is processed breadth-first until it is empty (`completed`), `maxPages` is reached (`max-pages`),
   `maxDuration` elapses (`max-duration`) or the capture run stops (`interrupted`).

Only **2xx HTML** responses are pages; 4xx/5xx responses are errors (`HTTP_ERROR`); non-HTML documents, downloads
and redirects that leave the scope or land on a page already found are skipped. URLs are normalized
deterministically (fragment and tracking parameters such as `utm_*`, `gclid`, `fbclid` removed; other parameters,
their order and trailing slashes kept) and considered once.

Bounds per target: at most `maxPages × 5` URLs (minimum 100) are ever queued; URLs over 2048 characters, paths
with more than 25 segments or a segment repeated 3 times are treated as traps; at most 1000 links per page;
sitemaps: 20 files, index depth 2, 50 000 entries, 10 MB each (compressed and decompressed); robots.txt: 512 KB;
30 s and 5 redirects per robots.txt or sitemap request.

Results (`crawl()` and `capture().crawl`): `pages` (`url` = final URL, `requestedUrl`, `status`, `contentType`,
`depth`, `source`: `seed` | `sitemap` | `link`, `foundOn`), `errors`, `skipped` (with `reason`), `warnings`, and
`seeds[]` with `stopReason`, robots.txt status, sitemaps read and statistics. Pages are unique across targets.

## Output layout

```text
output/
├── example.com/
│   ├── index/                              https://example.com/
│   │   ├── desktop-1440x900.png
│   │   └── desktop-1440x900.webp
│   ├── docs/intro/                         https://example.com/docs/intro
│   │   ├── mobile-420x932.png
│   │   ├── retina-800x600@2x.png           deviceScaleFactor 2
│   │   ├── desktop-1440x900-viewport.png   fullPage: false
│   │   └── desktop-1440x900-dark.png       colorScheme: 'dark'
│   └── list~3f9a1c0b2e/                    https://example.com/list?page=2
├── http_localhost_3000/index/              http://localhost:3000/
└── _manifests/20261202T010203456Z-a1b2c3.json
```

- `<host>`: hostname, with an `http_` prefix for plain HTTP and `_<port>` for non-default ports.
- `<path>`: one directory per path segment, `index` for `/`, lowercase `[a-z0-9._-]`.
- When a URL cannot be represented exactly (query string, trailing slash, uppercase or special characters,
  reserved or over-long names), the last directory gets `~<hash>` (10 hex characters of the SHA-256 of the
  normalized URL). `~` never appears otherwise, so every URL has its own directory, the same in every run. Query
  values never appear in paths; path segments do.
- File names: `<viewport>-<width>x<height>[@<dpr>x][-viewport][-dark].<format>` (CSS viewport size).
- Names are safe on macOS, Linux and Windows (no reserved characters or device names, case-insensitively unique,
  bounded length). On Windows, keep the output root short: paths stay below about 200 characters plus its length.

## Manifest

Every `capture()` run (unless `manifest: false`) writes `<output>/_manifests/<runId>.json`, also when the run is
stopped, aborted or fails after starting. Run ids are sortable timestamps with a random suffix; a manifest is never
overwritten.

```jsonc
{
  "schemaVersion": 2,
  "tool": { "name": "browser-capture", "version": "1.0.0" },
  "runId": "20261202T010203456Z-a1b2c3",
  "status": "completed",           // completed | fail-fast | max-run-duration | aborted | failed
  "startedAt": "…", "finishedAt": "…", "durationMs": 5321,
  "settings": { "run": { "concurrency": 2, "existingFiles": "skip", "shareSession": false, … },
                "targets": [{ "url": "https://example.com/", "viewports": […], "formats": ["png"], … }] },
  "targets": […], "rejected": […], "crawl": { "stats": …, "seeds": […], "pages": […], "errors": […] },
  "screenshots": [{
    "index": 0, "url": "https://example.com/", "finalUrl": "https://example.com/",
    "viewport": { "name": "desktop", "width": 1440, "height": 900, "deviceScaleFactor": 1, … },
    "status": "success", "attempts": 1, "width": 1440, "height": 3120,
    "files": [{ "format": "png", "path": "example.com/index/desktop-1440x900.png", "status": "success",
                "replaced": false, "bytes": 482113, "width": 1440, "height": 3120, "error": null }]
  }],
  "warnings": [], "stats": { … }
}
```

Paths are relative to the output root; the manifest contains no absolute paths. URLs, including those inside error
messages, have credentials removed and sensitive query parameter values (`token`, `key`, `password`, `session`,
`signature`, `code`, …) replaced with `REDACTED`. User agents, browser arguments, executable paths and headers are
never written.

## Security

Defaults are safe for capturing public websites from a workstation or CI:

- only absolute `http`/`https` targets without credentials;
- loopback, private, link-local (cloud metadata), CGNAT, multicast, documentation, NAT64/6to4 and other reserved
  addresses are blocked for navigations, redirects, subresources, iframes, WebSockets, workers and service
  workers, including hostnames that resolve to them, at request time and again at connection time (DNS
  rebinding); opt in with `network.allowPrivateNetwork` for local development only;
- Chromium keeps its sandbox, site isolation and web security; WebRTC cannot open non-proxied UDP; downloads are
  denied;
- files are written only inside the output directory; symlinks along the way are refused.

Capturing **untrusted URLs on a server** requires additional isolation (container or VM, non-root user, egress
firewall, resource limits). Read [SECURITY.md](SECURITY.md) for the threat model, the residual risks and how to
report a vulnerability.

## Limitations

- One process, one machine: the queue is in memory; there is no distributed execution or resumable run.
- No authentication helpers (login flows, HTTP auth, custom headers or cookies). `shareSession` keeps state
  created by the pages themselves.
- `browser` instances on another machine cannot be used with the private-network policy enabled (see above).
- Pages that never stop changing (videos, canvases, endless animations) are captured at an arbitrary moment;
  use `animations: 'disable'`, `hideSelectors` or `delay`.
- Very tall pages are truncated at `limits.maxHeight` (16 383 px by default, the WebP/AVIF limit).
- The capture fingerprint does not include the browser version, cookies or remote content: a page that changed
  on the server is not re-captured under `skip`; use `--existing overwrite`.
- Writes are atomic but not fsync'ed: after a power loss, recently written files may be missing or empty.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Failed to launch browser: Could not find Chrome` | Run `npx puppeteer browsers install chrome` (or reinstall the package). Behind a proxy, set `HTTPS_PROXY` for the download. Use `launch.executablePath` / `browser.executablePath` for a system Chrome |
| Linux: `No usable sandbox!` / `Failed to move to new namespace` | Ubuntu 23.10+ blocks unprivileged user namespaces: `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`, or install an AppArmor profile for Chrome. In containers, run as a non-root user with a seccomp profile that allows namespaces. Passing `--no-sandbox` disables a security boundary: only do it inside an isolated container |
| Linux: missing shared libraries (`libnss3.so`, …) | `npx puppeteer browsers install chrome --install-deps` (Debian/Ubuntu) |
| `/dev/shm` too small (Docker): crashes on large pages | `--disable-dev-shm-usage` is on by default; keep it when you set `browser.args`, or give the container `--shm-size=1g` |
| `BLOCKED_URL` for `localhost` or an intranet site | Expected by default. Use `--allow-private-network` / `network.allowPrivateNetwork: true` (development only) |
| `UNSUPPORTED_CONTENT_TYPE` | The URL is not an HTML page (image, PDF, JSON, download) |
| `HTTP_ERROR` with status 403/429 | The site rejects automated traffic or rate-limits; lower `concurrency`, raise `crawl.crawlDelay` |
| Nothing is captured on a second run | `skip` reuses up-to-date files. Use `--existing overwrite` to force a new capture |
| Cookie banners, chat widgets in screenshots | `hideSelectors` / `removeSelectors`, or `--share-session` after a page that sets the consent cookie |
| Blank or partial lazy content | Keep `autoScroll`, raise `limits.scrollTimeout` / `limits.readyTimeout` or `delay` |
| `PAGE_TRUNCATED` warning | The page is taller than `limits.maxHeight`; only the top part was captured |
| Windows: path too long | Use a short output root (e.g. `C:\shots`) or enable long paths in Windows |
| AVIF is slow | AVIF encoding is CPU-intensive; use WebP, or lower `concurrency` on small machines |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, checks and conventions,
[ARCHITECTURE.md](ARCHITECTURE.md) for how the code is organized and [CHANGELOG.md](CHANGELOG.md) for release
notes. Source code and issues: [github.com/victornns/browser-capture-cli](https://github.com/victornns/browser-capture-cli).

## License

[MIT](LICENSE) © Victor Nascimento

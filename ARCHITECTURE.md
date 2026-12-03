# Architecture

```
src/
├── index.ts            Public API (the only package export)
├── errors.ts           Error classes and operation error codes
├── api/                capture(), crawl(), run preparation, job queue, retries, manifest, result types
├── config/             types, Zod schemas + defineConfig, defaults, merge/precedence, viewports, config loading
├── security/           URL validation, network policy (private ranges, DNS), pinned-DNS HTTP fetch, output confinement
├── browser/            Browser/context/page lifecycle, page setup (UA, viewport, emulation), interception
├── crawler/            BFS crawler, frontier, robots.txt, sitemaps, URL normalization/scope/filters
├── screenshot/         readiness → single PNG capture → format export (sharp), output naming
├── input/              URL list files
└── cli/                Commander program, terminal reporter, executable entrypoint
```

## Flow

```
capture(targets, options)
  └─ prepareRun            validate options/config (Zod) → resolve settings per URL
  │                        → validate URL → network policy pre-check   (no browser yet)
  └─ withSession           launch (or borrow) browser → isolated BrowserContext
       ├─ crawlTargets     per target with crawl enabled → crawlFrom (see below); pages deduplicated
       │                   across targets by final URL
       ├─ plan jobs        page × viewport (≤ maxJobs) → OutputRegistry.plan (deterministic paths)
       └─ runQueue         `concurrency` workers; per job: takeScreenshot (+ retries for transient errors)
     finally: close pages → context → browser (only if owned)
  └─ manifest            <output>/_manifests/<runId>.json (also on fail-fast, time limit, abort)
```

- **Stops**: a user `signal` aborts everything (context closed) and rejects. Fail-fast and `maxRunDuration` use an
  internal controller: jobs in flight are interrupted (`withPage` closes their page), queued jobs are not started,
  both become `cancelled`, and `capture()` resolves with `run.stopReason`.
- **Order**: outcomes are stored by job index; events report completion order with `jobIndex`.
- **Retries** (`api/retry.ts`): only `NAVIGATION_FAILED`/`CAPTURE_FAILED` with transient causes; exponential
  backoff (factor 2, max. 30 s), interruptible.

`crawl()` uses the same preparation and session, without screenshots.

## Screenshot pipeline (`screenshot/`)

```
takeScreenshot(url, viewport, plan)
  resolve planned paths, create directories, apply existingFiles (all present + skip → no navigation)
  withPage
    preparePage      UA (device UA > override > installed Chromium without "Headless"),
                     viewport (+ isMobile/hasTouch for devices), color scheme, interception + policy
    navigate         waitUntil "load"
    waitUntilReady   network idle (soft) → hide CSS → waitForSelector (hard) → autoScroll
                     → removeSelectors → fonts → images → layout stability → delay
    captureImage     ONE PNG buffer: viewport, or full page clipped to limits (no viewport resize)
  page closed
  exportImage        per missing format: png = buffer as-is, webp/avif = sharp(buffer) → atomic commit
```

- **Hard failures** (returned, not thrown): `NAVIGATION_FAILED`, `BLOCKED_URL`, `SELECTOR_TIMEOUT`,
  `CAPTURE_FAILED` (incl. invalid PNG), `EXPORT_FAILED` / `OUTPUT_PATH_REJECTED` (per file).
- **Warnings**: recoverable readiness/limit conditions; the capture still counts as successful.
- **Status**: `success` (captured; all files written or kept), `skipped` (all files existed, no navigation),
  `partial` (some files failed), `failed` (nothing written), `cancelled` (stop/time limit).
- **Output** (`screenshot/naming.ts`, `security/output.ts`): `<host>/<path>/<variant>.<format>`; lossy URL
  representations get `~<sha256-10>`; the existing-files policy is checked before navigating and again at commit
  (temp file + rename for `overwrite`, hard link / exclusive copy otherwise); directories are created level by level
  and must not be symlinks.
- **Limits** (`config/viewports.ts`): viewports are validated against `maxHeight`/`maxPixels` and the 16383 px
  WebP/AVIF width limit at resolution time; full-page height is clipped to `maxCssHeight()`; auto-scroll stops at that
  height or `scrollTimeout`; readiness waits share `readyTimeout`.
- **Abort**: checked between steps; waits use `signal`; the session closes the context on abort. An aborted capture
  rethrows instead of being recorded as a failure.
- The crawler keeps its own page setup: `networkidle2` navigation and font/media blocking (link discovery only).

## Crawler (`crawler/`)

```
crawlFrom(target, settings)                       deadline = start + maxDuration
  visit target (depth 0)        → final URL = base for scope / robots.txt / sitemaps
  robots.txt  (security/http)   2xx: rules + Crawl-delay + Sitemap lines · 4xx: none · 5xx/error: disallow all
  queue target links (links/auto)
  discoverSitemaps (sitemap/auto)  robots Sitemap lines + `sitemaps` (or guessed /sitemap.xml);
                                   indexes, gzip, text; bounded files/depth/entries/bytes/time
  loop: dequeue (FIFO) → delay → visit → record → queue links (depth < maxDepth, not for `sitemap`)
  stop: queue empty (completed) | maxPages valid pages (max-pages) | deadline (max-duration) | abort (throws)
```

- **consider(url)**: http(s) only → `normalizeUrl` → seen? (each URL considered once) → depth → scope → path
  filters → trap heuristics → non-HTML extension → robots.txt → `Frontier.enqueue` (per-path query-variant limit,
  total capacity `maxPages × 5`). Rejections are counted per reason; meaningful ones are listed in `skipped`.
- **visit(url)**: Chromium navigation under the network policy; downloads (`ERR_ABORTED`) → skipped `non-html`;
  non-2xx → error `HTTP_ERROR`; non-HTML content type → skipped; links read with `$$eval` (max. 1000).
- **record**: for discovered URLs, the final URL must be in scope, not already a page, and allowed by robots.txt.
- **Frontier**: array + head index (O(1) dequeue), `Set`-based dedup, bounded.
- robots.txt and sitemaps are fetched with `security/http.ts` (Node http/https), not Chromium: guard check on every
  hop, pinned DNS lookup at connection time (no rebinding), size limits before/after gunzip, timeouts, abort.
- Sitemaps are parsed with bounded regexes (no XML parser: no DTD/entity expansion, no XXE).
- Functions passed to `page.evaluate` must not declare named inner functions (bundlers with `keepNames` inject a
  `__name` helper that does not exist in the page).

## Rules

- **No global state.** Browser, context, DNS cache and settings are per run.
- **Library never touches the process.** No `process.exit`, signal handlers or console output outside `src/cli`
  (enforced by ESLint `no-console`). Progress is reported through `onProgress`; cancellation through `AbortSignal`.
- **Results over exceptions.** Per-URL failures are returned with an error code; only invalid configuration,
  missing input and browser launch failures throw.
- **Single source of defaults** in `config/defaults.ts`; precedence is implemented once in `config/resolve.ts`.
- **CLI = API consumer.** `src/cli` imports only from `src/index.ts`.

## Network policy

`security/network.ts` checks every request intercepted by Puppeteer (main frame, redirect hops, subresources,
iframes) and target URLs before launch. Non-web protocols are always blocked (`data:`, `blob:`, `about:` are allowed
for subresources). Without `allowPrivateNetwork`, hosts are resolved and rejected when any address is private or
reserved; unresolvable hosts are rejected (fail closed). Results are cached per run.

Known limits: DNS rebinding between the policy lookup and Chromium's own resolution is not prevented (robots.txt and
sitemap requests are protected by the pinned lookup), and requests that bypass request interception (e.g.
WebSocket/WebRTC, service workers) are not covered by the policy.

## Package

ESM-only (`"type": "module"`), `exports["."]` → `dist/index.js` + `dist/index.d.ts`, single bin
`browser-capture` → `dist/cli/main.js`. On Node.js 24, CommonJS consumers can `require()` the package.

# Architecture

```
src/
├── index.ts            Public API (the only package export)
├── errors.ts           Error classes and operation error codes
├── api/                capture(), crawl(), run preparation, job queue, retries, manifest, result types
├── config/             types, Zod schemas + defineConfig, defaults, merge/precedence, viewports, config loading
├── security/           URL validation, network policy (private ranges, DNS), policy proxy, pinned-DNS HTTP fetch,
│                       output confinement, redaction
├── browser/            Browser session (contexts, proxy), page setup (UA, viewport, emulation), interception,
│                       document validation
├── crawler/            BFS crawler, frontier, robots.txt, sitemaps, URL normalization/scope/filters
├── screenshot/         readiness → single PNG capture → format export (sharp), fingerprints, output naming
├── input/              URL list files
└── cli/                Commander program, terminal reporter, executable entrypoint
```

## Flow

```
capture(targets, options)
  └─ prepareRun            validate options/config (Zod) → resolve settings per URL
  │                        → validate URL → network policy pre-check   (no browser yet)
  └─ withSession           launch (or borrow) browser; policy proxy started on first use
       ├─ crawlTargets     per target with crawl enabled, each in its own context → crawlFrom (see below);
       │                   pages deduplicated across targets by final URL
       ├─ plan jobs        page × viewport (≤ maxJobs) → OutputRegistry.plan (deterministic paths)
       └─ runQueue         `concurrency` workers; per job attempt: fresh context (or the shared one with
                           `shareSession`) → takeScreenshot; retries for transient errors
     finally: close pages → contexts → browser (only if owned) → proxy
  └─ manifest            <output>/_manifests/<runId>.json (also on fail-fast, time limit, abort)
```

- **Contexts** (`browser/session.ts`): `Session.withContext()` opens a context per job attempt and per crawled
  target and closes it afterwards; `openContext()` (shared session) lives until the session ends. Contexts deny
  downloads; without `allowPrivateNetwork` they use the policy proxy (`proxyServer`, `<-loopback>` bypass rule).

- **Stops**: a user `signal` aborts everything (contexts closed) and rejects. Fail-fast and `maxRunDuration` use an
  internal controller: jobs in flight are interrupted (`withPage` closes their page), queued jobs are not started,
  both become `cancelled`, and `capture()` resolves with `run.stopReason`. An interrupted job throws
  `CaptureInterruptedError` with the files settled so far, so files already written stay `success` in the
  cancelled outcome. The crawler gets the internal signal as `stopSignal` and returns its partial result
  (`stopReason: 'interrupted'`).
- **Order**: outcomes are stored by job index; events report completion order with `jobIndex`.
- **Retries** (`api/retry.ts`): `NAVIGATION_FAILED`/`CAPTURE_FAILED` with transient causes and `HTTP_ERROR` with
  status 408/429/500/502/503/504; exponential backoff (factor 2, max. 30 s), interruptible.

`crawl()` uses the same preparation and session, without screenshots.

## Image conversion (`api/convert.ts`)

`convert()` needs no browser or network. Inputs (files, directories; recursive scan skips the output directory and
symlinks) are filtered by `sourceFormats` (file extension, `SOURCE_EXTENSIONS`; a non-matching explicit file is
rejected, a non-matching file in a directory is ignored) and become jobs with a planned output via `OutputRegistry.planFile()` (structure mirrored for directories;
name from `convertBaseName()`, `<name>-<viewport>-<w>x<h>[@<scale>x]`: CSS size of each written file (formats cropped to their maximum dimension get their own name), scale 2 for ordinary images and the stated scale for capture names (`-fullpage`/`-viewport` with any viewport, or preset names from earlier versions), which are not prefixed again;
numeric suffix + `FILENAME_COLLISION` on clashes). Per job: read source → fingerprint = SHA-256 of
(source content, format, quality, resize) → `checkExisting` (same policy code as capture) → one Sharp decode →
`exportImage` with an `ImageTransform` (`transformedSize()` computes the proportional box fit, never enlarging
unless `upscale`; Sharp resizes to that exact size with Lanczos3; PNG re-encoded losslessly). A target that is the same inode as its source is rejected. Same
queue, atomic commit, path safety and manifest (`command: 'convert'`) as `capture()`; output defaults to
`<output>/converted`. The convert manifest shows rejected inputs through `displayPath()` (relative to the working
directory, else the last segment) and replaces absolute source and input paths in messages by what the manifest
shows (`<output>` for the output root), so system errors such as `EACCES … open '/abs/x.png'` do not leak them.

## Screenshot pipeline (`screenshot/`)

```
takeScreenshot(url, viewport, plan)
  resolve planned paths + capture fingerprint per format, create directories,
  apply existingFiles (skip: reuse only files whose embedded fingerprint matches; all up to date → no navigation)
  withPage
    preparePage      UA (device UA > override > installed Chromium without "Headless"),
                     viewport (+ isMobile/hasTouch for devices), color scheme, bypass service workers,
                     interception + policy
    navigate         waitUntil "load"; downloads → UNSUPPORTED_CONTENT_TYPE
    assertHtmlDocument  2xx (else HTTP_ERROR with status) and HTML content type
    waitUntilReady   network idle (soft) → hide CSS → waitForSelector (hard) → autoScroll
                     → removeSelectors → fonts → images → layout stability → delay
    captureImage     ONE PNG buffer: viewport, or full page clipped to the capture limits (no viewport resize);
                     pages taller than 16383 physical px are captured in tiles and stitched losslessly
  page closed
  exportImage        per missing format (Lanczos3 downscale when outputScaleFactor < deviceScaleFactor; files beyond
                     the format's max dimension are cropped with EXPORT_TRUNCATED): png = buffer + XMP iTXt chunk, webp (lossless by default, `exact`) / avif = sharp(buffer).withXmp()
                     → atomic commit (stale files under skip are replaced); stops between files on abort
```

- **Fingerprints** (`screenshot/fingerprint.ts`): SHA-256 of URL, viewport/emulation, user agent, rendering
  options, limits, network policy, format and its quality, plus a render version. Embedded as XMP; read back by
  scanning the file head (PNG) or file (WebP/AVIF) without decoding.

- **Hard failures** (returned, not thrown): `NAVIGATION_FAILED`, `BLOCKED_URL`, `HTTP_ERROR`,
  `UNSUPPORTED_CONTENT_TYPE`, `SELECTOR_TIMEOUT`, `CAPTURE_FAILED` (incl. invalid PNG), `EXPORT_FAILED` /
  `OUTPUT_PATH_REJECTED` / `FILE_EXISTS` (per file).
- **Warnings**: recoverable readiness/limit conditions; the capture still counts as successful.
- **Status**: `success` (captured; all files written or kept), `skipped` (all files existed, no navigation),
  `partial` (some files failed), `failed` (nothing written), `cancelled` (abort/stop/time limit; files written
  before the interruption are reported).
- **Names are the request, not the result**: `captureBaseName()` encodes viewport, CSS width, scales and mode
  (`-fullpage` / `-viewport`), all known before navigating; the height only for `-viewport`, where it is the image's.
  The final size of a full-page image (and its per-format crop) is not part of it on purpose:
  paths are resolved and `existingFiles` is applied before the browser opens, and the fingerprint, the planned
  `relativePath` of failed/cancelled files and `OutputRegistry` collision handling rely on that. Final sizes are
  reported by the results, the manifest and the progress event (`viewportSize` + `files[].width/height`).
- **Output** (`screenshot/naming.ts`, `security/output.ts`): `<host>/<path>/<variant>.<format>` (variant: `<viewport>-<width>[x<height>][@<dpr>x][-out<n>x]-fullpage|viewport[-dark]`); directories follow the
  route without hash suffixes; `OutputRegistry` gives a numeric file-name suffix + `FILENAME_COLLISION` warning when
  distinct URLs share a name; the existing-files policy is checked before navigating and again at commit
  (temp file + rename for `overwrite`, hard link / exclusive copy otherwise); directories are created level by level
  and must not be symlinks.
- **Limits** (`config/viewports.ts`): viewports are validated against `maxHeight`/`maxPixels` and the 16383 px
  WebP/AVIF width limit at resolution time; full-page height is clipped to `maxCssHeight()`; auto-scroll stops at that
  height or `scrollTimeout`; readiness waits share `readyTimeout`.
- **Abort**: checked between steps; waits use `signal`; the session closes the contexts on abort. Page creation is
  raced against the signal (`withPage`): Puppeteer's `newPage()` cannot be interrupted and, when the context is
  closed while the target is being created, waits 30 s for a target that never comes. An aborted capture
  throws `CaptureInterruptedError` instead of being recorded as a failure.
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
  stop: queue empty (completed) | maxPages valid pages (max-pages) | deadline (max-duration)
        | stopSignal (interrupted, partial result) | abort (throws)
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
- Sitemaps are parsed by scanning `<loc>` open/close tags separately (no XML parser: no DTD/entity expansion, no
  XXE; linear even for unclosed tags). robots.txt rules are matched part by part with `indexOf` (no regular
  expressions: no backtracking on rules such as `/a*a*a*b`).
- Functions passed to `page.evaluate` must not declare named inner functions (bundlers with `keepNames` inject a
  `__name` helper that does not exist in the page).

## Rules

- **No global state.** Browser, context, DNS cache and settings are per run.
- **Library never touches the process.** No `process.exit`, signal handlers or console output outside `src/cli`
  (enforced by ESLint `no-console`). Progress is reported through `onProgress`; cancellation through `AbortSignal`.
- **Results over exceptions.** Per-URL failures are returned with an error code; only invalid configuration,
  missing input and browser launch failures throw.
- **Single source of defaults** in `config/defaults.ts`; precedence is implemented once in `config/resolve.ts`.
- **CLI = API consumer.** `src/cli` uses the library through `src/index.ts`, plus three internal read-only helpers:
  the redaction of its terminal output, the package version and the viewport bounds (so flag errors name the flag).

## Network policy

Three layers (details and residual risks in [SECURITY.md](SECURITY.md)):

1. `security/network.ts` (`NetworkGuard`): target URLs before launch and every request intercepted by Puppeteer
   (main frame, redirect hops, subresources, iframes). Non-web protocols are blocked (`data:`, `blob:`, `about:`
   are allowed for subresources). Without `allowPrivateNetwork`, hosts are resolved and rejected when any address
   is private or reserved; unresolvable hosts are rejected (fail closed). Decisions are cached per run.
2. `security/proxy.ts` (policy proxy): a per-session HTTP proxy on `127.0.0.1` used by every context without
   `allowPrivateNetwork`. `CONNECT` tunnels (HTTPS, WSS, WS) and plain HTTP requests are resolved, checked and
   connected to the checked address: this covers DNS rebinding, WebSockets, workers and service workers. Refusals
   are `403`; upstream failures `502` (or a tunnel failure, which is treated as transient).
3. `security/http.ts`: robots.txt and sitemaps over Node http(s) with a pinned lookup.

Chromium is launched with `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` (`ENFORCED_BROWSER_ARGS`),
and pages bypass service workers so interception sees their requests.

## Sensitive data

`security/redact.ts` removes credentials and sensitive query values from URLs, also inside free text (Chromium
error messages), and replaces the output root with `<output>`. The manifest (schema version 2) applies it to every
URL, error and warning and stores only relative paths; the CLI reporter applies it to its output.

## Package and CI

ESM-only (`"type": "module"`), `exports["."]` → `dist/index.js` + `dist/index.d.ts`, single bin
`browser-capture` → `dist/cli/main.js`. On Node.js 24, CommonJS consumers can `require()` the package. The tarball
contains `dist/`, `README.md`, `LICENSE` and `package.json` only; `scripts/validate-package.mjs` checks it in a
clean consumer project (ESM, CJS, TypeScript ESM/CJS with `skipLibCheck: false`, CLI, real capture).

`.github/workflows/ci.yml` runs type check, lint, format check, tests (real Chromium and Sharp), build and package
validation on Ubuntu, macOS and Windows with Node.js 24, plus `npm audit`.

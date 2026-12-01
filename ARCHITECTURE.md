# Architecture

```
src/
├── index.ts            Public API (the only package export)
├── errors.ts           Error classes and operation error codes
├── api/                capture(), crawl(), shared run preparation, public result types
├── config/             types, Zod schemas + defineConfig, defaults, merge/precedence, viewports, config loading
├── security/           URL validation, network policy (private ranges, DNS), output path confinement
├── browser/            Browser/context/page lifecycle, page setup (UA, viewport, emulation), interception
├── crawler/            BFS crawler and URL helpers (normalize, same host, path filters)
├── screenshot/         readiness → single PNG capture → format export (sharp), file naming
├── input/              URL list files
└── cli/                Commander program, terminal reporter, executable entrypoint
```

## Flow

```
capture(targets, options)
  └─ prepareRun            validate options/config (Zod) → resolve settings per URL
  │                        → validate URL → network policy pre-check   (no browser yet)
  └─ withSession           launch (or borrow) browser → isolated BrowserContext
       ├─ crawlFrom        per target with crawl enabled (BFS, same host, depth/paths/delay)
       └─ takeScreenshot   per page × viewport (see below)
     finally: close pages → context → browser (only if owned)
```

`crawl()` uses the same preparation and session, without screenshots.

## Screenshot pipeline (`screenshot/`)

```
takeScreenshot(url, viewport)
  reserve file stem (FilenameRegistry: per run, case-insensitive, "-2" suffix on collision)
  withPage
    preparePage      UA (device UA > override > installed Chromium without "Headless"),
                     viewport (+ isMobile/hasTouch for devices), color scheme, interception + policy
    navigate         waitUntil "load"
    waitUntilReady   network idle (soft) → hide CSS → waitForSelector (hard) → autoScroll
                     → removeSelectors → fonts → images → layout stability → delay
    captureImage     ONE PNG buffer: viewport, or full page clipped to limits (no viewport resize)
  page closed
  exportImage        per format: png = buffer as-is, webp/avif = sharp(buffer) → write final file
```

- **Hard failures** (returned, not thrown): `NAVIGATION_FAILED`, `BLOCKED_URL`, `SELECTOR_TIMEOUT`,
  `CAPTURE_FAILED` (incl. invalid PNG), `EXPORT_FAILED` / `OUTPUT_PATH_REJECTED` (per file).
- **Warnings**: recoverable readiness/limit conditions; the capture still counts as successful.
- **Status**: `success` (all formats), `partial` (some formats), `failed` (nothing written).
- **Limits** (`config/viewports.ts`): viewports are validated against `maxHeight`/`maxPixels` and the 16383 px
  WebP/AVIF width limit at resolution time; full-page height is clipped to `maxCssHeight()`; auto-scroll stops at that
  height or `scrollTimeout`; readiness waits share `readyTimeout`.
- **Abort**: checked between steps; waits use `signal`; the session closes the context on abort. An aborted capture
  rethrows instead of being recorded as a failure.
- The crawler keeps its own page setup: `networkidle2` navigation and font/media blocking (link discovery only).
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

Known limits: DNS rebinding between the policy lookup and Chromium's own resolution is not prevented, and requests
that bypass request interception (e.g. WebSocket/WebRTC, service workers) are not covered by the policy.

## Package

ESM-only (`"type": "module"`), `exports["."]` → `dist/index.js` + `dist/index.d.ts`, single bin
`browser-capture` → `dist/cli/main.js`. On Node.js 24, CommonJS consumers can `require()` the package.

# Changelog

All notable changes to Browser Capture are documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - Unreleased

First public release of Browser Capture, published on npm as `browser-capture` with the `browser-capture` CLI.

### Added

- **Library API**: `capture()`, `crawl()` and `convert()` with structured, typed results; `defineConfig()`, `loadConfig()`,
  `readUrlFile()`, `parseUrlList()`, defaults and result types. Per-URL problems are returned with error codes,
  never thrown.
- **CLI** `browser-capture` (progress lines show the CSS viewport, the capture scale and the physical size
  actually written per format, e.g. `(mobile) 420×932 @2x → 840×6852 px [png, webp]`) with `capture`, `crawl` and `convert` commands, configuration files (`.json`, `.js`, `.mjs`,
  `.cjs`, `.ts`, `.mts`), URL list files and documented exit codes (`0`, `1`, `2`, `130`).
- **Configuration** validated with Zod, with precedence explicit options > per-URL > domain > global > defaults.
- **Screenshots**: viewport presets (`mobile` 420×932, `tablet` 820×1180, `desktop` 1440×900, `wide` 1920×1080)
  captured at device scale factor 2; global `deviceScaleFactor` (`--scale`) and `outputScaleFactor`
  (`--output-scale`, Lanczos3 supersampling, never upscaling) encoded in file names (`@2x`, `-out1x`),
  fingerprints and manifests; full pages beyond one Chromium capture are captured in tiles and stitched; capture
  limits (`limits.maxHeight` 32768, `limits.maxPixels` 100 M) separate from per-format export limits, with
  `PAGE_TRUNCATED` / `EXPORT_TRUNCATED` warnings;
  custom viewports with pixel density and Puppeteer device emulation; full-page or viewport captures; one capture
  per URL × viewport exported as PNG and WebP (both lossless by default, via Sharp), lossy WebP (`quality.webp`) and/or AVIF
  (quality 85, 4:4:4) or JPEG (opt-in, quality 90, 4:4:4, `.jpg`).
- **Conversion**: outputs named like captures (`<name>-<viewport>-<w>x<h>@2x`, preset chosen from the image width); `convert` command and `convert()` API for existing PNG, WebP, AVIF and JPEG images (files and
  directories, optional recursion), without a browser: same Sharp pipeline and defaults as `capture` (lossless PNG
  and WebP), optional proportional resize without upscaling by default, `output/converted/` by default, existing-files
  policy with fingerprints, manifest, and never replacing source files. `--from` / `sourceFormats` restrict the
  source formats (by file extension) when a folder mixes PNG, WebP, AVIF and JPEG files.
- **Fidelity**: readiness pipeline (network idle, fonts, images, layout stability), auto-scroll for lazy content,
  `waitForSelector`, `hideSelectors`, `removeSelectors`, animation disabling, color scheme emulation and image
  size limits.
- **Crawler**: `links`, `sitemap` and `auto` strategies; sitemap indexes, gzip and text sitemaps; robots.txt
  (RFC 9309) with `Crawl-delay`; scope, path filters, URL normalization, trap detection and bounded queues.
- **Runs**: in-memory queue with configurable concurrency, retries with exponential backoff for transient failures
  (network errors, timeouts, crashes, HTTP 408/429/500/502/503/504), `failFast`, `maxJobs`, `maxRunDuration` and
  `AbortSignal` support with consistent cancellation.
- **Output**: deterministic layout `<host>/<path>/<viewport>-<width>[@<scale>x]-fullpage.<format>` (`<viewport>-<width>x<height>…-viewport` for viewport-only captures; a height only where it is the image's) that is safe on macOS,
  Linux and Windows; atomic writes; `existingFiles` policy (`skip`, `overwrite`, `error`) where `skip` reuses
  only files produced with the same capture settings (fingerprint embedded as XMP).
- **Manifest**: one JSON manifest per run in `<output>/_manifests/`, with effective settings, per-file results
  and statistics, written also for stopped and aborted runs, without absolute paths (also in the rejected inputs
  and error messages of `convert` runs) or secrets.
- **Security**: http/https targets only; private, loopback, link-local and reserved addresses blocked by request
  interception and by a connection-level policy proxy (covers DNS rebinding, WebSockets and service workers);
  WebRTC limited to proxied connections; one isolated browser context per job (`shareSession` to opt out);
  downloads denied; Chromium sandbox kept; output confined to the output directory; redaction of sensitive URL
  parameters in manifests and CLI output.
- **Distribution**: ESM package with TypeScript declarations (loadable with `require()` on Node.js 24), CI on
  Linux, macOS and Windows, package validation script, `SECURITY.md` and `CONTRIBUTING.md`.

### Requirements

- Node.js 24 or later. Installing downloads a Chrome for Testing build (Puppeteer) and Sharp binaries.

[1.0.0]: https://github.com/victornns/browser-capture/releases/tag/v1.0.0

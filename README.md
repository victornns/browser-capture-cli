# Browser Capture

A configurable website crawler and screenshot tool built with Node.js, TypeScript, and Puppeteer.

Capture individual pages or discover entire websites, generate responsive screenshots, and export them as PNG, WebP, AVIF, or JPEG through a command-line interface or a typed programmatic API. Existing images can be converted and resized offline.

## Contents

- [Features](#features)
- [Getting started](#getting-started)
- [Default settings](#default-settings)
- [CLI usage](#cli-usage)
- [CLI reference](#cli-reference)
- [Configuration](#configuration)
- [Output structure](#output-structure)
- [Programmatic API](#programmatic-api)
- [Troubleshooting](#troubleshooting)
- [More documentation](#more-documentation)

## Features

- Single and multiple URL capture, with URLs from the command line, a file, or a configuration file.
- Website crawling through rendered internal links and sitemaps.
- Responsive viewport presets, custom dimensions, and Puppeteer device emulation.
- High-density capture (2× by default) with optional supersampled output.
- PNG and WebP (both lossless) by default; AVIF and JPEG on request.
- Offline conversion and proportional resizing of existing PNG, WebP, AVIF, and JPEG images, without a browser.
- Full-page and viewport-only screenshots, with automatic lazy loading, font loading, and layout stabilization.
- Global, per-domain, and per-URL configuration.
- Concurrent capture, automatic retries, and graceful cancellation.
- Deterministic file naming and organized output directories.
- Execution manifests with capture metadata and results.
- Isolated browser sessions and network security controls (see [SECURITY.md](SECURITY.md)).

## Getting started

### Requirements

- Node.js 24 or later.
- npm.
- Git.

The project is designed for macOS, Linux, and Windows. Currently, only macOS has been validated locally; Linux and Windows validation is pending.

Puppeteer and Sharp download their browser and image-processing binaries during dependency installation.

### Installation

Clone the repository and install its dependencies:

```bash
git clone https://github.com/victornns/browser-capture-cli.git
cd browser-capture-cli
npm ci
```

If Chrome was not installed automatically:

```bash
npx puppeteer browsers install chrome
```

On Linux, additional system dependencies may be required:

```bash
npx puppeteer browsers install chrome --install-deps
```

Browser Capture is currently intended to be run directly from the repository and is not distributed through the npm registry.

### Quick start

Capture a website using all default settings:

```bash
npm run cli -- capture https://example.com
```

Discover and capture multiple pages from a website:

```bash
npm run cli -- capture https://example.com --crawl
```

Screenshots and execution manifests are saved in the `output/` directory.

## Default settings

Browser Capture works without a configuration file or additional flags.

### Viewports

All four viewport presets are enabled by default.

| Preset | CSS width | CSS height | Image width (2×) |
| --- | ---: | ---: | ---: |
| `mobile` | 420 px | 932 px | 840 px |
| `tablet` | 820 px | 1180 px | 1640 px |
| `desktop` | 1440 px | 900 px | 2880 px |
| `wide` | 1920 px | 1080 px | 3840 px |

Presets simulate responsive screen dimensions rather than specific physical devices. They are captured at a **device scale factor of 2**, like a Chrome window on a HiDPI (Retina) screen: the CSS layout is unchanged and the image has two physical pixels per CSS pixel, which keeps text and edges sharp.

For full-page screenshots, the final image height depends on the rendered page content.

### Capture scale and output scale

| Setting | CLI flag | Meaning | Default |
| --- | --- | --- | --- |
| `deviceScaleFactor` | `--scale` | **Capture scale**: the device pixel ratio Chromium renders at (0.5–4). Applies to presets and to custom viewports without their own `@SCALE`; device viewports keep their descriptor's value. | Presets `2`, custom viewports `1` |
| `outputScaleFactor` | `--output-scale` | **Output scale**: pixels per CSS pixel in the exported files (0.25–4). A lower value downscales the capture proportionally with Sharp's Lanczos3 kernel (supersampling). It cannot exceed the capture scale: upscaling is rejected as a configuration error. | Same as the capture scale |

```bash
# Default: render at 2x and export 2880 px wide desktop images
npm run cli -- capture https://example.com

# Render at 1x (smaller and faster; softer on HiDPI screens)
npm run cli -- capture https://example.com --scale 1

# Render at 2x and export 1x files (supersampling)
npm run cli -- capture https://example.com --scale 2 --output-scale 1
```

Comparison on a real, text-heavy page (`desktop`, PNG and lossless WebP, macOS, including navigation and readiness):

| Configuration | Image size | PNG | WebP | Time | Sharpness on 2× screens | Sharpness on 1× screens |
| --- | --- | ---: | ---: | ---: | --- | --- |
| `--scale 1` | 1440 × 2966 | 1479 KB | 974 KB | 6.5 s | Soft (upscaled by the viewer) | Sharp |
| `--scale 2` (default) | 2880 × 5932 | 4032 KB | 2820 KB | 13.5 s | **Sharp, comparable to a Chrome extension on a Retina screen** | Sharp |
| `--scale 2 --output-scale 1` | 1440 × 2966 | 1619 KB | 1172 KB | 9.2 s | Soft | Sharp, slightly smoother antialiasing |

On 2× screens, DPR 2 roughly doubles edge sharpness. On 1× screens the three options are practically equivalent; supersampling smooths edges rather than adding detail. Use `--scale 1` for the smallest and fastest captures and keep the default for visual fidelity.

### Image formats

| Format | Quality | Default |
| --- | --- | --- |
| PNG | Lossless | Yes |
| WebP | Lossless (pixel-exact, encoded with Sharp) | Yes |
| WebP (lossy) | 1–100, via `--webp-quality` | No |
| AVIF | 85, 4:4:4 chroma subsampling; 1–100 via `--avif-quality` | No |
| JPEG | 90, 4:4:4 chroma subsampling, written as `.jpg`; 1–100 via `--jpeg-quality` | No |

The default formats of `capture` and `convert` are `png` and `webp`, both lossless. WebP stays lossless unless a numeric quality is set. AVIF and JPEG are opt-in: `--formats png,webp,avif,jpeg` (`jpg` is accepted as an alias of `jpeg`). JPEG has no alpha channel, so transparency is flattened onto white.

Each page is captured once per viewport; additional formats are derived from that capture without navigating again.

#### Capture limits and format limits

- **Capture limits** protect memory: `limits.maxHeight` (physical pixels, default 32,768) and `limits.maxPixels` (default 100 million). Taller pages are cut at the limit with a `PAGE_TRUNCATED` warning. Chromium cannot capture more than about 16,383 physical pixels in one screenshot, so taller full pages are captured in tiles and stitched losslessly.
- **Format limits** apply to each exported file: WebP and AVIF encode at most 16,383 px per side, JPEG 65,535 px, and PNG has no practical limit. A file beyond its format's limit keeps its top part, with an `EXPORT_TRUNCATED` warning that names the format; the other formats (PNG in particular) keep the whole page. A lower `--output-scale` keeps long pages within the WebP and AVIF limit.

Nothing is truncated silently: every truncation is reported in the CLI output, in the result's `warnings`, and in the manifest, where each file records its own dimensions.

### Capture and execution

| Setting | Default |
| --- | --- |
| Full-page capture | Enabled |
| Automatic scrolling | Enabled (up to 15 s) |
| Wait for fonts and images | Enabled |
| Readiness time budget | 10 s |
| Capture delay | 500 ms |
| Animations | Preserved |
| Color scheme | Light |
| Device scale factor | Presets 2, custom viewports 1 |
| Output scale | Same as the capture scale |
| Navigation timeout | 60 s |
| Concurrent jobs | 2 |
| Additional retry attempts | 1 (initial delay 1000 ms, doubling) |
| Maximum jobs per run | 1000 |
| Maximum run time | 60 minutes |
| Maximum captured height | 32,768 physical px (16,384 CSS px at 2×) |
| Maximum captured pixels | 100 million |
| Existing files | `skip` |
| Browser session | Isolated per job |
| Private network access | Blocked |
| Fail fast | Disabled |
| Manifest | Enabled |
| Output directory | `output/` |

### Crawling

Crawling is disabled by default. When enabled (`--crawl` or `crawl` in the configuration):

| Setting | Default |
| --- | --- |
| Discovery strategy | `auto` |
| Maximum depth | 3 |
| Maximum pages | 50 per target |
| Maximum duration | 120 seconds per target |
| Crawl delay | 500 ms |
| Scope | Same origin |
| Respect robots.txt | Enabled |
| Maximum query variants | 10 per path |

## CLI usage

Run commands from the repository root:

```bash
npm run cli -- <command> [options]
```

| Command | Description |
| --- | --- |
| `capture` | Generate screenshots from explicit or discovered URLs |
| `crawl` | Discover website pages without generating screenshots |
| `convert` | Convert and resize existing images, without a browser |

Display the available commands and options:

```bash
npm run cli -- --help
npm run cli -- capture --help
npm run cli -- crawl --help
npm run cli -- convert --help
```

### Capturing screenshots

#### URLs

```bash
# One or more URLs
npm run cli -- capture https://example.com https://example.com/about

# URLs from a file
npm run cli -- capture --input urls.txt
```

A URL file contains one URL per line; blank lines and lines starting with `#` are ignored:

```text
# Marketing pages
https://example.com/
https://example.com/about
https://example.com/contact
```

Without URLs on the command line, the `urls` of the configuration file are used.

#### Viewports

```bash
# Presets
npm run cli -- capture https://example.com --viewports mobile,desktop

# Custom viewport: name=WIDTHxHEIGHT[@SCALE]
npm run cli -- capture https://example.com --viewports custom=1280x800

# Presets and custom viewports combined
npm run cli -- capture https://example.com --viewports mobile,desktop,og=1200x630@2
```

The `@2` suffix sets the capture scale of that viewport. Without it, custom viewports use `--scale` (default `1`). Custom sizes are limited to 100–7680 px per side, scales to 0.5–4, and a run to 16 viewports. Names may contain letters, digits, `-`, and `_` (up to 32 characters).

#### Formats and quality

```bash
# Lossless WebP only
npm run cli -- capture https://example.com --formats webp

# PNG, WebP (both lossless), and AVIF at the default quality (85)
npm run cli -- capture https://example.com --formats png,webp,avif

# Lossy WebP and AVIF with custom quality
npm run cli -- capture https://example.com \
  --formats webp,avif \
  --webp-quality 90 \
  --avif-quality 85
```

#### Viewport-only capture

Capture only the visible viewport instead of the entire page:

```bash
npm run cli -- capture https://example.com --no-full-page
```

#### Output directory

```bash
npm run cli -- capture https://example.com --output output/my-project
```

#### Existing screenshots

By default, existing files are reused when their capture settings match.

| Policy | Behavior |
| --- | --- |
| `skip` | Reuse files produced with matching settings; replace files produced with different ones |
| `overwrite` | Replace existing files |
| `error` | Report existing files as `FILE_EXISTS` conflicts |

```bash
npm run cli -- capture https://example.com --existing overwrite
```

The `skip` policy does not detect changes to the website content itself. Use `overwrite` when capturing an updated site.

### Crawling websites

The crawler discovers pages through rendered internal links and sitemaps. Crawl options are available on both `capture --crawl` and `crawl`.

```bash
# Crawl and capture
npm run cli -- capture https://example.com --crawl

# Discover URLs without screenshots (one per line on stdout)
npm run cli -- crawl https://example.com > urls.txt

# Or write the list directly to a file
npm run cli -- crawl https://example.com --output urls.txt
```

| Strategy | Description |
| --- | --- |
| `auto` | Combine sitemap and link discovery |
| `links` | Follow rendered internal links |
| `sitemap` | Discover pages through sitemaps |

| Scope | Description |
| --- | --- |
| `origin` | Restrict discovery to the same origin |
| `hostname` | Allow the same hostname |
| `subdomains` | Allow matching subdomains |

```bash
# Strategy and scope
npm run cli -- capture https://example.com --crawl --strategy sitemap --scope subdomains

# Limit discovery
npm run cli -- capture https://example.com --crawl --max-depth 2 --max-pages 20

# Restrict to, or exclude, path patterns ("*" and "**" globs)
npm run cli -- capture https://example.com --crawl --include '/docs/**'
npm run cli -- capture https://example.com --crawl --exclude '/blog/**'
```

The crawler respects robots.txt by default, validates HTTP responses, filters unsupported content types, and deduplicates discovered URLs. Pages that are not linked, not listed in a sitemap, or not publicly accessible may not be discovered.

### Converting images

The `convert` command processes existing PNG, WebP, AVIF, and JPEG (`.jpg`/`.jpeg`) images without opening Chromium or requesting any URL. It uses the same encoding pipeline, formats, quality, and existing-files policy as `capture`.

```bash
# A file, several files, or directories (add -r to search subdirectories)
npm run cli -- convert output/example.com/index/desktop-1440@2x-fullpage.png
npm run cli -- convert a.png b.webp
npm run cli -- convert output --recursive

# Half-size lossless copies, keeping proportions (no upscaling)
npm run cli -- convert output -r --width 960 -o output/half

# PNG, WebP, and AVIF
npm run cli -- convert output -r -f png,webp,avif --avif-quality 85

# Lossy WebP and AVIF for publishing
npm run cli -- convert output -r -f webp,avif --webp-quality 85 --avif-quality 60

# JPEG (`jpg` is an alias of `jpeg`) and lossy WebP
npm run cli -- convert output -r -f jpg,webp --jpeg-quality 85 --webp-quality 80

# Convert only the PNGs of a folder that also holds WebP, AVIF, or JPEG files
npm run cli -- convert output -r --from png -f webp
```

By default each image is exported as **lossless PNG and lossless WebP** to `output/converted/` with its original dimensions. Source files are never modified or replaced.

- **Names follow the capture convention**: `<original name>-<viewport>-<width>x<height>[@<scale>x].<ext>`, where the size is the CSS size of the written image at its scale and the viewport is the smallest preset whose CSS width holds it. Unlike a full-page capture name, it always has the height, because the image is known.
  - **Ordinary images** have no known scale, so 2× is assumed: `hero.png` (2880×1800) becomes `hero-desktop-1440x900@2x.webp`, and with `--width 1440` it becomes `hero-tablet-720x450@2x.webp`.
  - **Images written by `capture`** state their scale, which is kept: `mobile-420@2x-fullpage.png` (840×6852 px) gives `mobile-420x3426@2x.webp`, and the 1× export `desktop-1440@2x-out1x-fullpage.png` (1440×3000 px) gives `desktop-1440x3000.webp`. They are not prefixed again: a preset name is replaced by the preset chosen for the new size, a custom viewport name stays (`og-1200@2x-fullpage.png` → `og-desktop-1200x…@2x.webp`), `-viewport` and `-dark` are kept and `-fullpage` is dropped. Names from earlier versions (`desktop-1440x900@2x.png`) are recognized too.
  - **Each format is named after its own size**: when WebP or AVIF crop an image taller than 16,383 px, those files get the cropped height (`tall-mobile-100x8192@2x.webp` next to `tall-mobile-100x10000@2x.png`), with an `EXPORT_TRUNCATED` warning.
- **Progress**: each line shows the size of the source and the physical size of what was written, per format when they differ: `a.png 2880×1800 px → 1440×900 px [png, webp]`. Nothing is known of a source's CSS size or scale, so only pixels are shown (the `@2x` in output names is a convention, see above).
- **Source formats**: by default every PNG, WebP, AVIF, and JPEG found is converted. `--from png,jpg` restricts the sources to those formats, which is useful for folders that already mix formats (for example the output of a `capture -f png,webp,avif` run, where converting everything would produce one output per file). Formats are recognized by **file extension** (`.jpg` and `.jpeg` are both JPEG, in any case); the content is still validated when the image is read, and a file whose name and content disagree is converted according to its content. Files left out by the filter are ignored while scanning a directory, but a file passed explicitly that does not match is reported as rejected (exit code `1`), as any other unusable input. Sources that still produce the same output name are never merged: they are kept apart by the numeric suffix described under *Name clashes*.
- **Structure**: directory inputs keep their structure below the output directory (`output/example.com/about/mobile-420@2x-fullpage.png` → `output/converted/example.com/about/mobile-420x3426@2x.webp`); file inputs are written directly in it. The output directory is skipped while scanning, and symbolic links are not followed.
- **Output directory**: `--output <dir>` sets the exact directory. Without it, the directory is `<output>/converted`, where `<output>` comes from the configuration file (default `output`).
- **Resize**: `--width` and/or `--height` resize proportionally (with both, the image fits inside the box) using Lanczos3. Images are never enlarged unless `--upscale` is set.
- **Existing files**: `--existing skip|overwrite|error` works as in `capture`. With `skip`, files are reused only when they were produced from the same source content with the same settings (fingerprint embedded as XMP).
- **Name clashes**: sources that would produce the same output name (for example `a/x.png` and `b/x.png` passed as files) are never overwritten. Later ones get a numeric suffix (`x-desktop-1440x900@2x-2.png`) and a `FILENAME_COLLISION` warning.
- **Manifest**: written to `<output>/_manifests/<runId>.json` (`--no-manifest` disables it). Missing or unsupported inputs are reported as rejected, and the exit code is `1`.

### Local development

Localhost and private network addresses are blocked by default. To capture a trusted local development server:

```bash
npm run cli -- capture http://localhost:3000 --allow-private-network
```

Only enable private network access for trusted targets.

## CLI reference

### `capture` options

| Option | Description |
| --- | --- |
| `[urls...]` | URLs to capture (default: `urls` from the configuration file) |
| `-i, --input <file>` | Read URLs from a file |
| `-c, --config <file>` | Load a configuration file |
| `-o, --output <dir>` | Output directory (default: `output`) |
| `-v, --viewports <list>` | Presets and/or custom `name=WIDTHxHEIGHT[@SCALE]` (default: all presets) |
| `--scale <n>` | Capture scale, 0.5–4 (default: presets 2, custom 1) |
| `--output-scale <n>` | Output pixels per CSS pixel, at most the capture scale (Lanczos3 downscale) |
| `-f, --formats <list>` | `png`, `webp`, `avif`, `jpeg` (`jpg` = `jpeg`; default: `png,webp`) |
| `--webp-quality <lossless\|n>` | Lossless WebP (default) or lossy quality 1–100 |
| `--avif-quality <n>` | AVIF quality 1–100 (default: 85) |
| `--jpeg-quality <n>` | JPEG quality 1–100 (default: 90) |
| `--full-page` / `--no-full-page` | Capture the full page (default) or only the viewport |
| `--crawl` | Crawl each URL and capture the discovered pages |
| `--existing <policy>` | `skip` (default), `overwrite`, or `error` |
| `--concurrency <n>` | Screenshots captured in parallel (default: 2) |
| `--retries <n>` | Extra attempts for transient failures (default: 1) |
| `--retry-delay <ms>` | Initial retry backoff (default: 1000) |
| `--max-jobs <n>` | Maximum screenshot jobs per run (default: 1000) |
| `--max-run-duration <ms>` | Maximum run duration (default: 3600000) |
| `--fail-fast` | Stop after the first failed screenshot |
| `--share-session` | Share cookies and storage between all pages of the run (default: isolated per job) |
| `--manifest` / `--no-manifest` | Write a run manifest (default) or not |
| `--allow-private-network` | Allow localhost and private network addresses |

The crawl options below are also accepted by `capture`.

### `crawl` options

| Option | Description |
| --- | --- |
| `[urls...]` | URLs to crawl from (default: `urls` from the configuration file) |
| `-i, --input <file>` | Read URLs from a file |
| `-c, --config <file>` | Load a configuration file |
| `-o, --output <file>` | Write the URL list to a file instead of stdout |
| `--strategy <name>` | `auto` (default), `links`, or `sitemap` |
| `--max-depth <n>` | Maximum crawl depth (default: 3) |
| `--max-pages <n>` | Maximum valid pages per target (default: 50) |
| `--max-duration <ms>` | Maximum crawl time per target (default: 120000) |
| `--crawl-delay <ms>` | Delay between page navigations (default: 500) |
| `--scope <scope>` | `origin` (default), `hostname`, or `subdomains` |
| `--include <paths>` | Only follow these paths (comma-separated; `*` and `**` globs) |
| `--exclude <paths>` | Never follow these paths (comma-separated; `*` and `**` globs) |
| `--ignore-robots-txt` | Do not honor robots.txt |
| `--allow-private-network` | Allow localhost and private network addresses |

### `convert` options

| Option | Description |
| --- | --- |
| `<paths...>` | Image files and/or directories |
| `-r, --recursive` | Search subdirectories of directory inputs |
| `--from <list>` | Only convert these source formats, by extension: `png`, `webp`, `avif`, `jpeg` (`jpg` = `jpeg`; default: all) |
| `-o, --output <dir>` | Output directory (default: `output/converted`) |
| `-c, --config <file>` | Configuration file (`formats`, `quality`, `output`, `concurrency`, `existingFiles`, `manifest`) |
| `-f, --formats <list>` | Output formats: `png`, `webp`, `avif`, `jpeg` (`jpg` = `jpeg`; default: `png,webp`) |
| `--webp-quality <lossless\|n>` | Lossless WebP (default) or lossy quality 1–100 |
| `--avif-quality <n>` | AVIF quality 1–100 (default: 85) |
| `--jpeg-quality <n>` | JPEG quality 1–100 (default: 90) |
| `--width <px>` / `--height <px>` | Resize proportionally to at most this size (default: original) |
| `--upscale` | Allow enlarging images smaller than `--width`/`--height` |
| `--concurrency <n>` | Images converted in parallel (default: 2) |
| `--existing <policy>` | `skip` (default), `overwrite`, or `error` |
| `--manifest` / `--no-manifest` | Write a run manifest (default) or not |

### Exit codes

| Code | Description |
| --- | --- |
| `0` | Successful execution |
| `1` | Execution completed with failures or rejected inputs |
| `2` | Invalid arguments or configuration |
| `130` | Execution interrupted |

## Configuration

Configuration files are optional and useful for reusable workflows, multiple websites, and advanced settings. They are loaded with `--config` and are not discovered automatically.

Supported extensions: `.json`, `.js`, `.mjs`, `.cjs`, `.ts`, `.mts`. JavaScript and TypeScript files execute code: only load configuration files from trusted sources.

### Basic configuration

Create `browser-capture.config.json`:

```json
{
  "output": "output/my-project",
  "viewports": ["mobile", "tablet", "desktop", "wide"],
  "formats": ["png", "webp", "avif"],
  "fullPage": true,
  "concurrency": 2,
  "urls": ["https://example.com/"]
}
```

Run:

```bash
npm run cli -- capture --config browser-capture.config.json
```

### Shared defaults, domains, and URLs

Configuration can define shared defaults, domain-specific settings, and individual URL overrides:

```json
{
  "output": "output",
  "viewports": ["mobile", "desktop"],
  "formats": ["png", "webp"],
  "deviceScaleFactor": 2,
  "quality": {
    "webp": "lossless",
    "avif": 85
  },
  "hideSelectors": [".cookie-banner"],
  "domains": {
    "docs.example.com": {
      "viewports": ["desktop"],
      "deviceScaleFactor": 1,
      "crawl": true
    }
  },
  "urls": [
    "https://example.com/",
    {
      "url": "https://example.com/pricing",
      "viewports": ["wide"],
      "formats": ["avif"]
    },
    "https://docs.example.com/"
  ]
}
```

Settings are resolved in the following order, from highest to lowest priority:

1. Explicit CLI or programmatic options.
2. Per-URL configuration.
3. Per-domain configuration.
4. Global configuration.
5. Built-in defaults.

Arrays are replaced rather than concatenated, and explicit `false` and `0` values are preserved. Unknown or invalid properties are rejected.

### Settings reference

**Target settings** (global, per domain, per URL, or explicit):

| Option | Description | Default |
| --- | --- | --- |
| `viewports` | Presets, custom viewports, or device viewports | all four presets |
| `deviceScaleFactor` | Capture scale, 0.5–4 | presets 2, custom 1 |
| `outputScaleFactor` | Output scale, 0.25–4, at most the capture scale | capture scale |
| `formats` | `png`, `webp`, `avif`, `jpeg` | `["png", "webp"]` |
| `quality` | `{ webp: "lossless" \| 1–100, avif: 1–100, jpeg: 1–100 }` | `lossless`, `85`, `90` |
| `fullPage` | Capture the entire rendered page | `true` |
| `autoScroll` | Scroll to trigger lazy-loaded content | `true` |
| `waitForFonts` / `waitForImages` | Wait for document fonts / images | `true` |
| `delay` | Extra delay before capture (ms) | `500` |
| `waitForSelector` | Require a specific element | — |
| `hideSelectors` | Visually hide matching elements | `[]` |
| `removeSelectors` | Remove matching elements from the DOM | `[]` |
| `animations` | `allow` or `disable` | `allow` |
| `colorScheme` | `light` or `dark` | `light` |
| `limits` | `maxHeight` (32768), `maxPixels` (100000000), `scrollTimeout` (15000), `readyTimeout` (10000) | see values |
| `userAgent` | Override the user agent | installed Chromium's, without "Headless" |
| `navigationTimeout` / `timeout` | Navigation / other page operations (ms) | `60000` / `30000` |
| `crawl` | `true` or a crawl object (below) | disabled |
| `network` | `{ allowPrivateNetwork }` | `false` |

**Run settings** (global or explicit only): `output` (`"output"`), `concurrency` (`2`, max 16), `retries` (`1`, max 5), `retryDelay` (`1000`), `existingFiles` (`"skip"`), `manifest` (`true`), `failFast` (`false`), `maxJobs` (`1000`), `maxRunDuration` (`3600000`), `shareSession` (`false`), and `browser` (`headless`, `executablePath`, `args`).

**Crawl settings** (`crawl` object): `enabled`, `strategy`, `maxDepth`, `maxPages`, `maxDuration`, `crawlDelay`, `delay`, `respectRobotsTxt`, `scope`, `allowedPaths`, `excludedPaths`, `maxQueryVariants`, and `sitemaps` (extra sitemap URLs).

### Device emulation

In addition to responsive viewports, Puppeteer's known device profiles can be used:

```json
{
  "viewports": [
    "desktop",
    { "name": "iphone", "device": "iPhone 15 Pro" },
    { "name": "custom", "width": 1280, "height": 800, "deviceScaleFactor": 2 }
  ]
}
```

Device emulation applies device-specific settings: mobile behavior, touch support, pixel density, and user agent.

### Visual preparation example

```json
{
  "urls": ["https://example.com/"],
  "autoScroll": true,
  "waitForFonts": true,
  "waitForImages": true,
  "delay": 1000,
  "animations": "disable",
  "colorScheme": "light",
  "hideSelectors": [".cookie-banner", ".chat-widget"]
}
```

### Crawling configuration

```json
{
  "urls": ["https://example.com/"],
  "crawl": {
    "enabled": true,
    "strategy": "auto",
    "maxDepth": 3,
    "maxPages": 50,
    "maxDuration": 120000,
    "crawlDelay": 500,
    "scope": "origin",
    "respectRobotsTxt": true,
    "excludedPaths": ["/admin", "/login"]
  }
}
```

## Output structure

Screenshots are organized by website, URL path, viewport, and image format:

```text
output/
├── example.com/
│   ├── index/
│   │   ├── mobile-420@2x-fullpage.png
│   │   ├── tablet-820@2x-fullpage.png
│   │   ├── desktop-1440@2x-fullpage.png
│   │   └── wide-1920@2x-fullpage.png
│   └── about/
│       ├── mobile-420@2x-fullpage.png
│       └── desktop-1440@2x-fullpage.png
└── _manifests/
    └── <runId>.json
```

With multiple formats, each viewport produces one file per format:

```text
desktop-1440@2x-fullpage.png
desktop-1440@2x-fullpage.webp
desktop-1440@2x-fullpage.avif
```

Directories follow the route hierarchy with no hash suffixes (`https://example.com/sobre` → `output/example.com/sobre/`; the root is `index`). Path segments are lowercased and sanitized, and the query string and trailing slash are ignored.

### File names

```text
<viewport>-<width>[@<capture scale>x][-out<output scale>x]-fullpage[-dark].<extension>
<viewport>-<width>x<height>[@<capture scale>x][-out<output scale>x]-viewport[-dark].<extension>
```

- `<width>` is the CSS width of the viewport. `<height>` appears only in `-viewport` names, where the image is exactly `<width>x<height>` CSS pixels. In a full-page capture the image is as tall as the page, so the name does not claim a height: `mobile-420@2x-fullpage.png` can be 840×6852 px.
- `@<n>x` is the capture scale (omitted at `1`).
- `-out<n>x` is the output scale, present only when the capture was downscaled.
- `-fullpage` marks full-page captures (the default); `-viewport` marks viewport-only captures (`--no-full-page`); `-dark` marks the dark color scheme.

```text
mobile-420@2x-fullpage.png             presets, default 2x capture
desktop-1440-fullpage.png              --scale 1
desktop-1440@2x-out1x-fullpage.png     --scale 2 --output-scale 1 (1440 px wide)
custom-1280-fullpage.png               custom viewport 1280x800 (scale 1)
og-1200@2x-fullpage.png                --viewports og=1200x630@2
desktop-1440x900@2x-viewport.png       --no-full-page (1440x900 CSS, 2880x1800 px)
desktop-1440@2x-fullpage-dark.png      colorScheme: "dark"
```

The viewport height of a full-page capture is not in the name: for the presets it is implied by the name (`mobile` is always 420×932), and it is kept in the [manifest](#execution-manifests) and the fingerprint.

**Names are the request, never the result.** The final height of a full-page image is only known after capturing, and WebP and AVIF crop images above 16,383 px, so it can differ per format. Names depend only on what was asked for, so they are known before the browser opens: a re-run finds the same file, `existingFiles: skip` decides without navigating, `overwrite` replaces that file instead of leaving one per page height, `error` detects it, and paths are the same in the manifest, the fingerprint, and the progress output. The final size is reported where it is exact:

```text
[1/4] (25%) https://example.com/ (mobile) 420×932 @2x → 840×6852 px [png, webp, avif]
[3/4] (75%) https://example.com/ (desktop) 1440×900 @3x (out 1x) → 1440×3000 px [png, webp]
[4/4] (100%) https://example.com/ (wide) 1920×1080 @2x → 3840×20000 px [png], 3840×16383 px [webp, avif]
```

Each line reads *CSS viewport*, *capture scale*, *output scale* (only when files are downscaled), and then the **physical size actually written**, per format when a format's limit cropped it (`EXPORT_TRUNCATED` warning). Files kept by `existingFiles: skip` are not re-measured. The same sizes are in the [manifest](#execution-manifests) (`viewport` and `files[].width`/`height`), and in the `files` of each result.

Different URLs can map to the same directory (for example `/sobre`, `/sobre/`, `/Sobre`, and `/sobre?page=2`). Collisions are never resolved by overwriting: within a run, the second and later captures get a numeric file name suffix (`desktop-1440@2x-fullpage-2.png`, `-3`, …) and a `FILENAME_COLLISION` warning. The `url` of each file in the manifest identifies its source.

Converted images follow their own naming rule; see [Converting images](#converting-images).

### Execution manifests

A JSON manifest is written to `_manifests/<runId>.json` for each `capture` and `convert` run (`command: "convert"` for conversions), including runs that were stopped early. It contains:

- Execution identifier, status, duration, and statistics.
- Effective settings, including the CSS viewport and both scales per screenshot (`viewport.width`, `viewport.height`, `viewport.deviceScaleFactor`, `viewport.outputScaleFactor`).
- Requested and final URLs.
- Captured dimensions (physical pixels, before any downscale), and the dimensions, format, and size of every exported file.
- Relative output paths (never absolute), warnings, and errors. Credentials and sensitive query parameters in URLs are redacted.
- For `convert`, sources are listed relative to their input directory, and rejected inputs relative to the working directory (only the last segment when they are outside it). Absolute paths quoted in error messages are replaced the same way, so manifests can be shared. The result returned by `convert()` and the terminal output keep the paths as given.

Disable it with `--no-manifest`.

## Programmatic API

Browser Capture can also be used as a Node.js library (ESM, with type declarations). Build the project first:

```bash
npm run build
```

The compiled API is `dist/index.js`. Because the package is not published, import it by path or install the checkout locally (`npm install /path/to/browser-capture-cli`, then `import … from 'browser-capture'`).

```ts
import { capture, convert, crawl, defineConfig, loadConfig } from './dist/index.js';
```

### Capture

```ts
const result = await capture(['https://example.com', 'https://example.com/about'], {
  viewports: ['mobile', 'desktop'],
  formats: ['png', 'webp'],
  deviceScaleFactor: 2,
  output: 'output',
  onProgress: (event) => {
    if (event.type === 'screenshot') console.log(`${event.index}/${event.total}`, event.result.url);
  },
});

console.log(result.ok, result.stats.filesWritten, result.manifestPath);
for (const shot of result.screenshots) {
  if (!shot.ok) console.error(shot.url, shot.viewport, shot.error.code, shot.error.message);
}
```

`capture(targets, options)` accepts URLs, `URL` objects, or objects with their own settings (`{ url, viewports, … }`). Options combine every target and run setting from the [settings reference](#settings-reference) with `config` (a loaded configuration), `launch` (browser settings), `browser` (an existing Puppeteer browser, never closed), `signal`, and `onProgress`.

### Crawl

```ts
const { pages, errors } = await crawl('https://example.com', {
  crawl: { maxDepth: 2, maxPages: 20 },
});
console.log(pages.map((page) => page.url));
```

### Convert

```ts
const result = await convert(['output/example.com'], {
  recursive: true,
  sourceFormats: ['png'], // default: every supported format, recognized by file extension
  resize: { width: 960 }, // optional; never enlarges unless `upscale: true`
  formats: ['png', 'webp', 'avif'], // default: ['png', 'webp'], both lossless
  quality: { avif: 85 },
});

console.log(result.stats.filesWritten, result.outputDir);
```

### Configuration helpers

```ts
// browser-capture.config.ts
import { defineConfig } from './dist/index.js';

export default defineConfig({
  formats: ['png', 'webp'],
  urls: ['https://example.com/'],
});
```

`loadConfig(file)` loads and validates a configuration file; `readUrlFile(file)` and `parseUrlList(text)` read URL lists.

### Results, errors, and cancellation

- Per-URL and per-image problems are **returned** with an error code (`NAVIGATION_FAILED`, `HTTP_ERROR`, `EXPORT_FAILED`, `FILE_EXISTS`, `INVALID_IMAGE`, …) in `result.screenshots`, `result.files`, or `result.images`; they never throw. Recoverable conditions are reported as `warnings`.
- Only invalid configuration (`ConfigError`), missing input (`InputError`), and browser launch failures throw.
- `result.ok` is `true` when nothing was rejected or failed. `capture()` also reports `run.stopReason` (`completed`, `fail-fast`, or `max-run-duration`).
- Pass an `AbortSignal` as `signal` to cancel a run: open pages and contexts are closed, the manifest records the partial run, and the call rejects with an `AbortError`.
- The library never exits the process, installs signal handlers, or writes to the console; use `onProgress` to observe a run.
- Sizes in results (`width`, `height`, and those of each file) are physical pixels. The `screenshot` progress event also carries `viewportSize`: the CSS `width` and `height` of the viewport and its `deviceScaleFactor` and `outputScaleFactor`. The CLI prints them as `420×932 @2x → 840×6852 px`; see [File names](#file-names).

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Chrome cannot be found | Run `npx puppeteer browsers install chrome` (on Linux add `--install-deps`). |
| Chromium fails to start on Linux with a sandbox or user-namespace error (Ubuntu 23.10+) | Unprivileged user namespaces are restricted. Allow them for the session with `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`, as the CI workflow does. Do not disable the sandbox; see [SECURITY.md](SECURITY.md). |
| `BLOCKED_URL` for `localhost` or an internal address | Private networks are blocked by default. Add `--allow-private-network` for trusted targets. |
| A run reports files as skipped and nothing changed | `existingFiles: skip` keeps files with matching settings. Use `--existing overwrite` to capture an updated site. |
| `PAGE_TRUNCATED` warning | The page exceeds `limits.maxHeight` or `limits.maxPixels`. Raise the limits or lower the capture scale. |
| `EXPORT_TRUNCATED` warning | A WebP or AVIF file exceeds 16,383 px per side. Use PNG for the whole page, or a lower `--output-scale`. |
| `FILENAME_COLLISION` warning | Distinct URLs or sources mapped to the same file name; the later one got a numeric suffix. |
| `--output-scale` is rejected | The output scale cannot exceed the capture scale. Raise `--scale` or lower `--output-scale`. |

## More documentation

- [ARCHITECTURE.md](ARCHITECTURE.md): modules, capture pipeline, and design rules.
- [SECURITY.md](SECURITY.md): threat model, network policy, and running untrusted URLs.
- [CONTRIBUTING.md](CONTRIBUTING.md): development setup, checks, and conventions.

## License

MIT. See [LICENSE](LICENSE).

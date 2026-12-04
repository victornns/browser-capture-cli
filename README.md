# Browser Capture

A configurable website crawler and screenshot capture tool built with Node.js, TypeScript, and Puppeteer.

Capture individual pages or discover entire websites, generate responsive screenshots, and export images in PNG, WebP, AVIF, and JPEG through a command-line interface or a typed programmatic API.

## Features

- Single and multiple URL capture.
- Website crawling through internal links and sitemaps.
- Responsive viewport presets and custom dimensions.
- PNG, WebP, AVIF, and optional JPEG image export.
- Offline conversion and proportional resizing of existing screenshots, without a browser.
- Full-page and viewport-only screenshots.
- Automatic lazy loading, font loading, and layout stabilization.
- Global, per-domain, and per-URL configuration.
- Concurrent capture, automatic retries, and graceful cancellation.
- Deterministic file naming and organized output directories.
- Execution manifests with capture metadata and results.
- Isolated browser sessions and network security controls.

## Getting started

### Requirements

- Node.js 24 or later.
- npm.
- Git.

The project is designed for macOS, Linux, and Windows. Currently, macOS has been validated locally; Linux and Windows validation is pending.

Puppeteer and Sharp install their required browser and image processing binaries during dependency installation.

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

Browser Capture is currently intended to be run directly from the repository. It is not distributed through the npm registry.

### Quick start

Capture a website using all default settings:

```bash
npm run cli -- capture https://example.com
```

Discover and capture multiple pages from a website:

```bash
npm run cli -- capture https://example.com --crawl
```

The generated screenshots and execution manifests are saved in the `output/` directory.

## Default settings

Browser Capture works without a configuration file or additional CLI flags.

### Viewports

All four viewport presets are enabled by default.

| Preset | CSS width | CSS height | Image width (2×) |
| --- | ---: | ---: | ---: |
| `mobile` | 420 px | 932 px | 840 px |
| `tablet` | 768 px | 1024 px | 1536 px |
| `desktop` | 1440 px | 900 px | 2880 px |
| `wide` | 1920 px | 1080 px | 3840 px |

Presets simulate responsive screen dimensions rather than specific physical devices. They are captured at a **device scale factor of 2**, like a Chrome window on a HiDPI/Retina screen, so text and edges stay sharp: the CSS layout is unchanged and the image has two physical pixels per CSS pixel.

For full-page screenshots, the final image height depends on the rendered page content.

### Capture scale and output scale

- `deviceScaleFactor` (`--scale`) is the **capture scale**: the device pixel ratio Chromium renders at. It applies to the presets and to custom viewports without their own `@SCALE`; device viewports keep their descriptor's value. Default: presets `2`, custom viewports `1`.
- `outputScaleFactor` (`--output-scale`) is the **output scale**: pixels per CSS pixel in the exported files. By default it equals the capture scale, so the captured resolution is kept. A lower value downscales the capture proportionally with Sharp's Lanczos3 kernel (supersampling). It can never exceed the capture scale: upscaling is rejected as a configuration error.

```bash
# Default: render at 2x, export 2880 px wide desktop images
npm run cli -- capture https://example.com

# Render at 1x (smaller, faster files; softer on HiDPI screens)
npm run cli -- capture https://example.com --scale 1

# Render at 2x and export 1x files (supersampling)
npm run cli -- capture https://example.com --scale 2 --output-scale 1
```

Comparison on a text-heavy page and a real site (`desktop`, PNG + lossless WebP, macOS, median of 3 runs including navigation and readiness):

| Configuration | Image size | PNG | WebP | Time | Sharpness on 2× screens | Sharpness on 1× screens |
| --- | --- | ---: | ---: | ---: | --- | --- |
| `--scale 1` | 1440 × 2966 | 1479 KB | 974 KB | 6.5 s | soft (upscaled by the viewer) | sharp |
| `--scale 2` (default) | 2880 × 5932 | 4032 KB | 2820 KB | 13.5 s | **sharp, same as a Chrome extension on a Retina screen** | sharp |
| `--scale 2 --output-scale 1` | 1440 × 2966 | 1619 KB | 1172 KB | 9.2 s | soft | sharp, slightly smoother antialiasing |

On 2× screens, DPR 2 roughly doubles edge sharpness (text gradient energy 2012 vs 1172, soft-edge pixels 29% vs 62%). On 1× screens the three options are practically equivalent; supersampling smooths edges slightly rather than adding detail. Use `--scale 1` for the smallest and fastest captures, and keep the default for visual fidelity.

### Image formats

| Format | Quality | Default |
| --- | --- | --- |
| PNG | Lossless | Yes |
| WebP | Lossless (pixel-exact, converted with Sharp) | Yes |
| WebP (lossy) | 1–100, via `--webp-quality` | No |
| AVIF | 80, 4:4:4 chroma subsampling | No |
| JPEG | 90, 4:4:4 chroma subsampling, written as `.jpg` | No |

The default formats of `capture` and `convert` are `png` and `webp`, both lossless. WebP is lossless unless a numeric quality is set; AVIF and JPEG are always opt-in (`--formats png,webp,avif,jpeg`; `jpg` is accepted as an alias). JPEG has no alpha channel, so transparency is flattened onto white.

Each page is captured once per viewport. Additional image formats are generated from the original capture without navigating to the page again.

#### Capture limits and format limits

- **Capture limits** protect memory: `limits.maxHeight` (physical pixels, default 32,768) and `limits.maxPixels` (default 100 million). Taller pages are cut at the limit with a `PAGE_TRUNCATED` warning. Chromium cannot capture more than about 16,383 physical pixels in one screenshot, so taller full pages are captured in tiles and stitched losslessly.
- **Format limits** apply to each exported file: WebP and AVIF encode at most 16,383 px per side, JPEG 65,535 px, and PNG has no practical limit. A file beyond its format's limit keeps its top part, with an `EXPORT_TRUNCATED` warning that names the format; the other formats (PNG in particular) keep the whole page. A lower `--output-scale` keeps long pages within the WebP limit.

Nothing is truncated silently: every truncation is reported in the CLI output, in the result's `warnings` and in the manifest, where each file records its own dimensions.

### Capture and execution

| Setting | Default |
| --- | --- |
| Full-page capture | Enabled |
| Automatic scrolling | Enabled |
| Wait for fonts | Enabled |
| Wait for images | Enabled |
| Capture delay | 500 ms |
| Animations | Preserved |
| Color scheme | Light |
| Device scale factor (presets) | 2 |
| Output scale | Same as the capture scale |
| Concurrent capture jobs | 2 |
| Additional retry attempts | 1 |
| Initial retry delay | 1000 ms |
| Maximum capture jobs | 1000 |
| Maximum execution time | 60 minutes |
| Maximum captured height | 32,768 physical px (16,384 CSS px at 2×) |
| Maximum captured pixels | 100 million |
| Existing files | `skip` |
| Browser session | Isolated per job |
| Private network access | Blocked |
| Fail fast | Disabled |
| Manifest | Enabled |
| Output directory | `output/` |

### Crawling

Crawling is disabled by default when using the `capture` command.

When enabled, the following settings apply:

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

Run commands from the repository root using:

```bash
npm run cli -- <command> [options]
```

The CLI provides two main commands:

| Command | Description |
| --- | --- |
| `capture` | Generate screenshots from explicit or discovered URLs |
| `crawl` | Discover website pages without generating screenshots |

Display the available commands and options:

```bash
npm run cli -- --help
npm run cli -- capture --help
npm run cli -- crawl --help
```

### Capturing screenshots

#### Single URL

```bash
npm run cli -- capture https://example.com
```

#### Multiple URLs

```bash
npm run cli -- capture https://example.com https://example.com/about
```

#### URLs from a file

Create a `urls.txt` file containing one URL per line:

```text
https://example.com/
https://example.com/about
https://example.com/contact
```

Run:

```bash
npm run cli -- capture --input urls.txt
```

#### Select viewports

```bash
npm run cli -- capture https://example.com --viewports mobile,desktop
```

#### Custom viewport

Use the `name=WIDTHxHEIGHT[@SCALE]` syntax:

```bash
npm run cli -- capture https://example.com --viewports custom=1280x800
```

Presets and custom viewports can be combined:

```bash
npm run cli -- capture https://example.com --viewports mobile,desktop,og=1200x630@2
```

The `@2` suffix sets the device scale factor of that viewport to `2`. Without it, custom viewports use `--scale` (default `1`).

#### Select image formats

Export lossless WebP only:

```bash
npm run cli -- capture https://example.com --formats webp
```

Export all supported formats:

```bash
npm run cli -- capture https://example.com --formats png,webp,avif
```

Use lossy WebP and customize AVIF quality (`--webp-quality lossless` is the default):

```bash
npm run cli -- capture https://example.com \
  --formats webp,avif \
  --webp-quality 90 \
  --avif-quality 80
```

#### Viewport-only capture

Capture only the visible viewport instead of the entire page:

```bash
npm run cli -- capture https://example.com --no-full-page
```

#### Custom output directory

```bash
npm run cli -- capture https://example.com --output output/my-project
```

#### Update existing screenshots

By default, existing screenshots are reused when their capture settings match.

Force new captures:

```bash
npm run cli -- capture https://example.com --existing overwrite
```

Available policies:

| Policy | Behavior |
| --- | --- |
| `skip` | Reuse files with matching capture settings |
| `overwrite` | Replace existing files |
| `error` | Report existing files as conflicts |

The `skip` policy does not detect changes to the website content itself. Use `overwrite` when capturing an updated website.

### Crawling websites

The crawler discovers pages through rendered internal links and sitemaps.

#### Crawl and capture

```bash
npm run cli -- capture https://example.com --crawl
```

#### Discover URLs without screenshots

```bash
npm run cli -- crawl https://example.com
```

Save discovered URLs to a file:

```bash
npm run cli -- crawl https://example.com > urls.txt
```

#### Discovery strategies

| Strategy | Description |
| --- | --- |
| `auto` | Combine sitemap and link discovery |
| `links` | Follow rendered internal links |
| `sitemap` | Discover pages through sitemaps |

```bash
npm run cli -- capture https://example.com --crawl --strategy sitemap
```

#### Limit discovery

```bash
npm run cli -- capture https://example.com \
  --crawl \
  --max-depth 2 \
  --max-pages 20
```

#### Include and exclude paths

Capture only pages within a specific section:

```bash
npm run cli -- capture https://example.com \
  --crawl \
  --include '/docs/**'
```

Exclude specific sections:

```bash
npm run cli -- capture https://example.com \
  --crawl \
  --exclude '/blog/**'
```

#### Crawl scope

| Scope | Description |
| --- | --- |
| `origin` | Restrict discovery to the same origin |
| `hostname` | Allow the same hostname |
| `subdomains` | Allow matching subdomains |

```bash
npm run cli -- capture https://example.com --crawl --scope subdomains
```

The crawler respects robots.txt by default, validates HTTP responses, filters unsupported content types, and deduplicates discovered URLs.

Pages that are not linked, listed in a sitemap, or publicly accessible may not be discovered.

### Converting images

The `convert` command processes existing PNG, WebP, AVIF, and JPEG (`.jpg`/`.jpeg`) images without opening Chromium or requesting any URL. It reuses the encoding pipeline of `capture`.

```bash
# Files, several files, or directories (add -r to search subdirectories)
npm run cli -- convert output/example.com/index/desktop-1440x900@2x.png
npm run cli -- convert a.png b.webp
npm run cli -- convert output --recursive
```

By default each image is exported as **lossless PNG and lossless WebP** to `output/converted/`, with its original dimensions. Source files are never modified or replaced.

- Directory inputs keep their structure below the output directory (`output/example.com/about/mobile-420x932@2x.png` → `output/converted/example.com/about/mobile-420x932@2x.webp`); file inputs are written directly in it. The output directory is skipped while scanning, and symbolic links are not followed.
- `--output <dir>` sets the exact output directory. Without it, the directory is `<output>/converted`, where `<output>` comes from the configuration file (default `output`).
- Formats and quality use the same options as `capture`: `--formats`, `--webp-quality lossless|1-100`, `--avif-quality`, `--jpeg-quality`.
- Optional proportional resize with `--width` and/or `--height` (with both, the image fits inside the box). Images are never enlarged unless `--upscale` is set. Without measures, dimensions are preserved.
- `--existing skip|overwrite|error` works as in `capture`. With `skip`, files are reused only when they were produced from the same source content with the same settings (fingerprint embedded as XMP).
- Sources that would produce the same output name (for example `a/x.png` and `b/x.png` passed as files, or `x.png` and `x.webp` converted to the same format) are never overwritten: later ones get a numeric suffix (`x-2.png`) and a `FILENAME_COLLISION` warning.
- A manifest is written to `<output>/_manifests/<runId>.json` (`--no-manifest` disables it). Unsupported or missing inputs are reported as rejected, and the exit code is `1`.

```bash
# Half-size lossless copies, keeping proportions (no upscaling)
npm run cli -- convert output -r --width 960 -o output/half

# Lossy WebP and AVIF for publishing
npm run cli -- convert output -r -f webp,avif --webp-quality 85 --avif-quality 60

# JPEG (`jpg` is an alias of `jpeg`) and lossy WebP
npm run cli -- convert output -r -f jpg,webp --jpeg-quality 85 --webp-quality 80

# A single file
npm run cli -- convert output/example.com/index/desktop-1440x900@2x.png
```

Programmatic API:

```ts
import { convert } from 'browser-capture';

const result = await convert(['output/example.com'], {
  recursive: true,
  resize: { width: 960 }, // optional; never enlarges unless `upscale: true`
  // formats: ['png', 'webp'] and lossless WebP are the defaults
});

console.log(result.stats.filesWritten, result.outputDir);
```

`convert()` returns per-image and per-file results (`result.images`, `result.files`), inputs that were rejected (`result.rejected`), and the manifest path. Per-image problems never throw; invalid options, an empty input list, and an abort do.

### Local development

Localhost and private network addresses are blocked by default.

To capture a trusted local development server:

```bash
npm run cli -- capture http://localhost:3000 --allow-private-network
```

Only enable private network access for trusted targets.

### CLI reference

#### Capture options

| Option | Description |
| --- | --- |
| `-i, --input <file>` | Read URLs from a file |
| `-c, --config <file>` | Load a configuration file |
| `-o, --output <directory>` | Set the output directory |
| `-v, --viewports <list>` | Select presets or custom viewports |
| `--scale <number>` | Capture scale (device pixel ratio), 0.5–4 (default: presets 2, custom 1) |
| `--output-scale <number>` | Output pixels per CSS pixel, at most the capture scale (Lanczos3 downscale) |
| `-f, --formats <list>` | Select image formats |
| `--webp-quality <lossless\|number>` | Use lossless WebP (default) or lossy quality 1–100 |
| `--avif-quality <number>` | Set AVIF compression quality |
| `--jpeg-quality <number>` | Set JPEG compression quality |
| `--full-page` | Enable full-page capture |
| `--no-full-page` | Capture only the viewport |
| `--existing <policy>` | Set the existing-file policy |
| `--concurrency <number>` | Set concurrent capture jobs |
| `--retries <number>` | Set additional retry attempts |
| `--retry-delay <ms>` | Set the initial retry delay |
| `--max-jobs <number>` | Limit capture jobs |
| `--max-run-duration <ms>` | Limit total execution time |
| `--fail-fast` | Stop after a failure |
| `--share-session` | Share browser session state |
| `--no-manifest` | Disable manifest generation |
| `--allow-private-network` | Allow private network access |

#### Convert options

| Option | Description |
| --- | --- |
| `<paths...>` | Image files and/or directories |
| `-r, --recursive` | Search subdirectories of directory inputs |
| `-o, --output <directory>` | Set the output directory (default: `output/converted`) |
| `-c, --config <file>` | Load a configuration file (formats, quality, output, …) |
| `-f, --formats <list>` | Select image formats (default: `png,webp`) |
| `--webp-quality <lossless\|number>` | Use lossless WebP (default) or lossy quality 1–100 |
| `--avif-quality <number>` | Set AVIF compression quality |
| `--jpeg-quality <number>` | Set JPEG compression quality |
| `--width <px>` / `--height <px>` | Resize proportionally to at most this size |
| `--upscale` | Allow enlarging smaller images |
| `--existing <policy>` | Set the existing-file policy |
| `--concurrency <number>` | Set concurrent conversions |
| `--no-manifest` | Disable manifest generation |

#### Crawling options

| Option | Description |
| --- | --- |
| `--crawl` | Enable crawling during capture |
| `--strategy <strategy>` | Select the discovery strategy |
| `--max-depth <number>` | Limit discovery depth |
| `--max-pages <number>` | Limit pages per target |
| `--max-duration <ms>` | Limit crawling duration per target |
| `--crawl-delay <ms>` | Set the interval between navigations |
| `--scope <scope>` | Set the discovery scope |
| `--include <pattern>` | Include matching paths |
| `--exclude <pattern>` | Exclude matching paths |
| `--ignore-robots-txt` | Disable robots.txt enforcement |

Use `--help` on each command for the complete list of available options.

#### Exit codes

| Code | Description |
| --- | --- |
| `0` | Successful execution |
| `1` | Execution completed with failures |
| `2` | Invalid arguments or configuration |
| `130` | Execution interrupted |

## Configuration

Configuration files are optional and useful for reusable workflows, multiple websites, and advanced capture settings.

Supported extensions:

- `.json`
- `.js`
- `.mjs`
- `.cjs`
- `.ts`
- `.mts`

### Basic configuration

Create a `browser-capture.config.json` file:

```json
{
  "output": "output/my-project",
  "viewports": ["mobile", "tablet", "desktop", "wide"],
  "formats": ["png", "webp", "avif"],
  "fullPage": true,
  "concurrency": 2,
  "urls": [
    "https://example.com/"
  ]
}
```

Run:

```bash
npm run cli -- capture --config browser-capture.config.json
```

When no URLs are passed through the CLI, the configured URLs are used.

### Advanced configuration

Configuration can define shared defaults, domain-specific settings, and individual URL overrides.

```json
{
  "output": "output",
  "viewports": ["mobile", "desktop"],
  "formats": ["png", "webp"],
  "deviceScaleFactor": 2,
  "outputScaleFactor": 2,
  "quality": {
    "webp": "lossless",
    "avif": 80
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

### Configuration precedence

Settings are resolved in the following order, from highest to lowest priority:

1. Explicit CLI or programmatic options.
2. Per-URL configuration.
3. Per-domain configuration.
4. Global configuration.
5. Built-in defaults.

Arrays are replaced rather than concatenated. Explicit `false` and `0` values are preserved. Unknown or invalid configuration properties are rejected.

### Visual preparation

Additional capture settings are available through configuration files and the programmatic API.

| Option | Description |
| --- | --- |
| `fullPage` | Capture the entire rendered page |
| `autoScroll` | Trigger lazy-loaded content |
| `waitForFonts` | Wait for document fonts |
| `waitForImages` | Wait for document images |
| `delay` | Additional delay before capture |
| `waitForSelector` | Require a specific element |
| `hideSelectors` | Visually hide matching elements |
| `removeSelectors` | Remove matching elements from the DOM |
| `animations` | Allow or disable animations |
| `colorScheme` | Select light or dark mode |
| `userAgent` | Override the browser user agent |
| `limits` | Configure capture resource limits |

Example:

```json
{
  "urls": ["https://example.com/"],
  "autoScroll": true,
  "waitForFonts": true,
  "waitForImages": true,
  "delay": 1000,
  "animations": "disable",
  "colorScheme": "light",
  "hideSelectors": [
    ".cookie-banner",
    ".chat-widget"
  ]
}
```

### Device emulation

In addition to responsive viewports, Browser Capture supports device emulation through Puppeteer's known device profiles.

```json
{
  "viewports": [
    "desktop",
    {
      "name": "iphone",
      "device": "iPhone 15 Pro"
    },
    {
      "name": "custom",
      "width": 1280,
      "height": 800,
      "deviceScaleFactor": 2
    }
  ]
}
```

Device emulation applies device-specific settings, including mobile behavior, touch support, pixel density, and user agent.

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
    "excludedPaths": [
      "/admin",
      "/login"
    ]
  }
}
```

JavaScript and TypeScript configuration files execute code. Only load configuration files from trusted sources.

## Output structure

Screenshots are organized by website, URL path, viewport, and image format.

For example:

```text
output/
├── example.com/
│   ├── index/
│   │   ├── mobile-420x932@2x.png
│   │   ├── tablet-768x1024@2x.png
│   │   ├── desktop-1440x900@2x.png
│   │   └── wide-1920x1080@2x.png
│   └── about/
│       ├── mobile-420x932@2x.png
│       └── desktop-1440x900@2x.png
└── _manifests/
    └── <runId>.json
```

When multiple formats are requested:

```text
desktop-1440x900@2x.png
desktop-1440x900@2x.webp
desktop-1440x900@2x.avif
```

File names follow this convention:

```text
<viewport>-<width>x<height>[@<capture scale>x][-out<output scale>x][-viewport][-dark].<extension>
```

- `@<n>x` is the capture scale (omitted at `1`).
- `-out<n>x` is the output scale, present only when the capture was downscaled.

Examples:

```text
mobile-420x932@2x.png             presets, default 2x capture
desktop-1440x900@2x.webp
desktop-1440x900.png              --scale 1
desktop-1440x900@2x-out1x.png     --scale 2 --output-scale 1 (1440 px wide)
custom-1280x800.png               custom viewport (scale 1)
og-1200x630@2x.png                og=1200x630@2
desktop-1440x900@2x-viewport.png
desktop-1440x900@2x-dark.png
```

The dimensions in file names are the configured CSS viewport, not necessarily the final pixel dimensions of a full-page screenshot. The manifest records both scales per screenshot (`viewport.deviceScaleFactor`, `viewport.outputScaleFactor`), the captured size (`width`, `height`) and the size of every exported file.

Directories follow the route hierarchy with no hash suffixes (`https://example.com/sobre` → `output/example.com/sobre/`). Path segments are lowercased and sanitized, and the query string and trailing slash are ignored.

Different URLs can map to the same directory (for example `/sobre`, `/sobre/`, `/Sobre` and `/sobre?page=2`). Collisions are never resolved by overwriting: within a run, the second and later captures get a numeric file name suffix (`desktop-1440x900@2x-2.png`, `-3`, …) and a `FILENAME_COLLISION` warning. The `url` of each file in the manifest identifies its source.

### Execution manifests

A JSON manifest is generated for each capture execution.

Manifests include:

- Execution identifier, status, and duration.
- Effective capture settings.
- Requested and final URLs.
- Viewport and image dimensions.
- Image formats and file sizes.
- Relative output paths.
- Capture results, warnings, and errors.
- Execution statistics.

Manifest generation can be disabled with:

```bash
npm run cli -- capture https://example.com --no-manifest
```

## Programmatic API

Browser Capture can also be used directly as a Node.js library.

Build the project:

```bash
npm run build
```

The compiled API is available in `dist/index.js`.

Create an `
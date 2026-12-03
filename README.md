# Browser Capture

A configurable website crawler and screenshot capture tool built with Node.js, TypeScript, and Puppeteer.

Capture individual pages or discover entire websites, generate responsive screenshots, and export images in PNG, WebP, and AVIF through a command-line interface or a typed programmatic API.

## Features

- Single and multiple URL capture.
- Website crawling through internal links and sitemaps.
- Responsive viewport presets and custom dimensions.
- PNG, WebP, and AVIF image export.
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

| Preset | Width | Height |
| --- | ---: | ---: |
| `mobile` | 420 px | 932 px |
| `tablet` | 768 px | 1024 px |
| `desktop` | 1440 px | 900 px |
| `wide` | 1920 px | 1080 px |

Presets use a device scale factor of `1` and simulate responsive screen dimensions rather than specific physical devices.

For full-page screenshots, the final image height depends on the rendered page content.

### Image formats

| Format | Quality | Default |
| --- | --- | --- |
| PNG | Lossless | Yes |
| WebP | Lossless (pixel-exact, converted with Sharp) | Yes |
| WebP (lossy) | 1–100, via `--webp-quality` | No |
| AVIF | 80, 4:4:4 chroma subsampling | No |

The default formats are `png` and `webp`, both lossless. WebP is lossless unless a numeric quality is set; AVIF is always opt-in (`--formats png,webp,avif`).

Each page is captured once per viewport. Additional image formats are generated from the original capture without navigating to the page again.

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
| Device scale factor | 1 |
| Concurrent capture jobs | 2 |
| Additional retry attempts | 1 |
| Initial retry delay | 1000 ms |
| Maximum capture jobs | 1000 |
| Maximum execution time | 60 minutes |
| Maximum image height | 16,383 px |
| Maximum image pixels | 50 million |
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

The `@2` suffix sets the device scale factor to `2`.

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
| `-f, --formats <list>` | Select image formats |
| `--webp-quality <lossless\|number>` | Use lossless WebP (default) or lossy quality 1–100 |
| `--avif-quality <number>` | Set AVIF compression quality |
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
  "quality": {
    "webp": "lossless",
    "avif": 80
  },
  "hideSelectors": [".cookie-banner"],
  "domains": {
    "docs.example.com": {
      "viewports": ["desktop"],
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
│   │   ├── mobile-420x932.png
│   │   ├── tablet-768x1024.png
│   │   ├── desktop-1440x900.png
│   │   └── wide-1920x1080.png
│   └── about/
│       ├── mobile-420x932.png
│       └── desktop-1440x900.png
└── _manifests/
    └── <runId>.json
```

When multiple formats are requested:

```text
desktop-1440x900.png
desktop-1440x900.webp
desktop-1440x900.avif
```

File names follow this convention:

```text
<viewport>-<width>x<height>[@<dpr>x][-viewport][-dark].<format>
```

Examples:

```text
mobile-420x932.png
desktop-1440x900.webp
wide-1920x1080.avif
custom-1280x800@2x.png
desktop-1440x900-viewport.png
desktop-1440x900-dark.png
```

The dimensions in file names represent the configured viewport, not necessarily the final dimensions of a full-page screenshot.

Directories follow the route hierarchy with no hash suffixes (`https://example.com/sobre` → `output/example.com/sobre/`). Path segments are lowercased and sanitized, and the query string and trailing slash are ignored.

Different URLs can map to the same directory (for example `/sobre`, `/sobre/`, `/Sobre` and `/sobre?page=2`). Collisions are never resolved by overwriting: within a run, the second and later captures get a numeric file name suffix (`desktop-1440x900-2.png`, `-3`, …) and a `FILENAME_COLLISION` warning. The `url` of each file in the manifest identifies its source.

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
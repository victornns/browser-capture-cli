# Browser Capture

Crawl websites and capture full-page screenshots (PNG, WebP, AVIF) with Puppeteer, as a typed Node.js library or
from the command line. Zero-config, deterministic output, secure by default (private networks blocked, one
isolated browser context per job). See [SECURITY.md](SECURITY.md).

## Requirements and installation

- Node.js 24+, macOS, Linux or Windows. Installing downloads Chrome for Testing (Puppeteer) and Sharp binaries.
- Linux needs Chromium's system libraries: `npx puppeteer browsers install chrome --install-deps`.

```bash
npm install browser-capture            # library + CLI in a project
npm install --global browser-capture   # CLI on the PATH
npx browser-capture capture https://example.com
```

## CLI

```bash
# PNGs at the four viewport presets, in ./output
browser-capture capture https://example.com

# Choose viewports (presets or name=WIDTHxHEIGHT[@SCALE]), formats and output directory
browser-capture capture https://example.com -v mobile,desktop,og=1200x630@2 -f png,webp -o shots

# URLs from a file, 4 in parallel
browser-capture capture --input urls.txt --concurrency 4

# Crawl (sitemap + links) and capture every page found
browser-capture capture https://example.com --crawl --max-pages 20 --exclude '/blog/**'

# Only list the pages of a site
browser-capture crawl https://example.com > urls.txt

# Local development (localhost and private addresses are blocked by default)
browser-capture capture http://localhost:3000 --allow-private-network
```

Run `browser-capture capture --help` for every flag. Common ones:

| Flag | Default | |
| --- | --- | --- |
| `-o, --output` | `output` | Output directory |
| `-v, --viewports` | all presets | `mobile` 420×932, `tablet` 768×1024, `desktop` 1440×900, `wide` 1920×1080 |
| `-f, --formats` | `png` | `png`, `webp`, `avif` |
| `--no-full-page` | full page | Capture only the viewport |
| `--existing` | `skip` | `skip`, `overwrite` or `error` for files that already exist |
| `--concurrency`, `--retries` | `2`, `1` | Parallel jobs; retries of transient failures |
| `--fail-fast` | off | Stop after the first failure |
| `--share-session` | isolated | Share cookies and storage between pages |
| `-c, --config <file>` | | Configuration file |

Exit codes: `0` success, `1` finished with failures, `2` usage error, `130` interrupted.

## Library

```ts
import { capture, crawl } from 'browser-capture';

const result = await capture(['https://example.com', 'https://example.com/pricing'], {
  viewports: ['mobile', 'desktop'],
  formats: ['png', 'webp'],
  output: 'shots',
});

for (const file of result.files) {
  if (file.status === 'failed') console.error(file.url, file.error.code, file.error.message);
  else console.log(file.relativePath, file.status); // 'success' or 'skipped'
}

const { pages } = await crawl('https://example.com', { crawl: { maxDepth: 1 } });
```

Per-URL problems never throw; they are reported in `result.screenshots` / `result.files` with an error code
(`BLOCKED_URL`, `HTTP_ERROR`, `UNSUPPORTED_CONTENT_TYPE`, `NAVIGATION_FAILED`, …). Only invalid options, missing
input, browser launch failures and aborts reject. Pass `signal` to cancel and `onProgress` to follow the run.

## Configuration

```ts
// browser-capture.config.ts  (use with: capture --config browser-capture.config.ts)
import { defineConfig } from 'browser-capture';

export default defineConfig({
  output: 'shots',
  viewports: ['mobile', 'desktop', { name: 'iphone', device: 'iPhone 15 Pro' }],
  formats: ['png', 'webp'],
  hideSelectors: ['.cookie-banner'],
  domains: { 'docs.example.com': { viewports: ['desktop'], crawl: true } },
  urls: ['https://example.com', { url: 'https://example.com/pricing', viewports: ['wide'] }],
});
```

Precedence, highest first: explicit options / CLI flags → per-URL → domain → global config → defaults. Config files
(`.json`, `.js`, `.mjs`, `.cjs`, `.ts`, `.mts`) are validated, and JS/TS ones are executed: load only trusted files.

Useful target options: `fullPage`, `autoScroll`, `delay` (500 ms), `waitForSelector`, `hideSelectors`,
`removeSelectors`, `animations: 'disable'`, `colorScheme: 'dark'`, `quality: { webp: 90, avif: 80 }`,
`crawl: { strategy, maxPages: 50, maxDepth: 3, scope, allowedPaths, excludedPaths, respectRobotsTxt }`. All are
typed (`TargetSettings`, `RunSettings`) and documented in the type declarations.

## Output

```text
output/
├── example.com/index/desktop-1440x900.png      https://example.com/
├── example.com/docs/intro/mobile-420x932.png   https://example.com/docs/intro
├── example.com/list~3f9a1c0b2e/…               https://example.com/list?page=2 (hash when not exactly representable)
└── _manifests/<runId>.json                     one manifest per run
```

File names: `<viewport>-<width>x<height>[@<dpr>x][-viewport][-dark].<format>`. Paths are deterministic and safe on all
platforms. Existing files are reused only when they were produced with the same capture settings; otherwise they
are captured again. The manifest lists settings, URLs, files, statuses and stats, without secrets or absolute paths.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Could not find Chrome` | `npx puppeteer browsers install chrome` |
| Linux: `No usable sandbox` | Ubuntu 23.10+: `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`. Avoid `--no-sandbox` outside an isolated container |
| `BLOCKED_URL` for localhost or an intranet host | Expected; use `--allow-private-network` (development only) |
| `HTTP_ERROR` 403/429 | The site rejects automation; lower `--concurrency`, raise `crawlDelay` |
| Second run captures nothing | `skip` reuses up-to-date files; use `--existing overwrite` |
| Lazy content missing | Keep `autoScroll`, raise `delay` or `limits.readyTimeout` |

## More

[ARCHITECTURE.md](ARCHITECTURE.md) · [SECURITY.md](SECURITY.md) · [CONTRIBUTING.md](CONTRIBUTING.md) ·
[CHANGELOG.md](CHANGELOG.md) · [Issues](https://github.com/victornns/browser-capture/issues)

[MIT](LICENSE) © Victor Nascimento

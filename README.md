# Browser Capture CLI

Automated website crawling and screenshot capture using **TypeScript + Puppeteer**.

## Features

- **Crawling**: Automatically discover all pages on a website
- **Screenshots**: Capture full-page screenshots in multiple viewports (mobile, tablet, desktop, 4K)

## Installation

```bash
npm install
npm run build
```

`npm install` also downloads the Chrome for Testing build that matches the installed Puppeteer version
(stored in `~/.cache/puppeteer`). To reinstall it manually:

```bash
npx puppeteer browsers install chrome
```

## Usage

### Commands

```bash
# Crawl a website
npm run crawl -- example --max-depth 2

# Capture screenshots
npm run capture -- example --viewports desktop,mobile
```

### Using URL Files

```bash
# Save URLs from crawling
npm run crawl -- example --output data/urls.txt

# Use saved URLs
npm run capture -- example --source file --input data/urls.txt
```

## Configuration

Edit `src/config/sites.ts` to add new sites:

```typescript
export const SITES: Record<string, SiteConfig> = {
  mysite: {
    name: 'mysite',
    baseUrl: 'https://example.com',
    maxDepth: 2,
    allowedPaths: ['/'],
    excludedPaths: ['/admin'],
    crawlDelay: 1000,
  },
};
```

## Requirements

- **Node.js**: >= 24 (LTS). An `.nvmrc` is provided.

Chromium runs with its default sandbox, web security and site isolation enabled.

## Development

```bash
npm run typecheck     # Type checking (tsc --noEmit)
npm run lint          # ESLint (flat config)
npm run format:check  # Prettier check
npm test              # Vitest: URL unit tests + real Chromium smoke test (local HTTP server)
npm run build         # Compile to dist/
```

The smoke test launches the Puppeteer-managed Chrome and needs no external network access.

## Project Structure

```
src/
  cli/          # CLI commands (crawl, capture)
  core/         # Core logic (browser, crawler, screenshots)
  config/       # Site and viewport configs
  types/        # TypeScript definitions
  utils/        # Utilities
test/           # Vitest tests (unit + smoke)
```

## License

MIT

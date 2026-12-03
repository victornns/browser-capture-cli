# Contributing

Thanks for helping improve Browser Capture. This guide covers the development setup, the checks a change must
pass and the conventions of the codebase.

## Setup

Requirements: Node.js 24 (see `.nvmrc`) and git. On Linux, Chromium needs its system libraries
(`npx puppeteer browsers install chrome --install-deps`) and, on Ubuntu 23.10+, unprivileged user namespaces (see
the README's Troubleshooting section).

```bash
git clone https://github.com/victornns/browser-capture-cli.git
cd browser-capture-cli
npm ci                   # also downloads Chrome for Testing into ~/.cache/puppeteer
npm test
```

Run the CLI from source with `npm run cli -- capture https://example.com`.

## Checks

Every pull request runs these on macOS, Linux and Windows (`.github/workflows/ci.yml`); run them locally first:

```bash
npm run typecheck         # tsc --noEmit (src and tests)
npm run lint              # ESLint (flat config)
npm run format:check      # Prettier; `npm run format` fixes formatting
npm test                  # Vitest: unit, integration and smoke tests (real Chromium and Sharp)
npm run build             # dist/ (ESM + .d.ts)
npm run validate:package  # packs the tarball and checks it in a clean consumer project
npm audit                 # no known vulnerabilities
```

`npm run check` runs the first five in sequence.

Tests run against local HTTP servers on `127.0.0.1` with `allowPrivateNetwork: true`; they need no internet
access. Tests that need symbolic links skip themselves where the OS does not allow them.

## Conventions

- **Library first.** `src/cli` is a consumer of the public API (`src/index.ts`). The library never calls
  `process.exit`, installs signal handlers or writes to the console (`no-console` is enforced in `src/`).
- **Results over exceptions.** Per-URL problems are returned with an error code; only invalid configuration,
  missing input, browser launch failures and aborts throw.
- **One place for defaults** (`src/config/defaults.ts`), schemas (`src/config/schema.ts`) and precedence
  (`src/config/resolve.ts`). A new option needs: the type with its default documented, the schema, the default,
  the CLI flag when it makes sense, the manifest summary, tests and the README.
- **No global state.** Browsers, contexts, proxies, DNS caches and settings are per run.
- **Security-sensitive areas** (`src/security/`, `src/browser/`, output naming) need tests for the attack you are
  preventing, not only the happy path. Never add Chromium flags that weaken the sandbox or web security.
- **Functions passed to `page.evaluate`** must not declare named inner functions (tsx/esbuild `keepNames` would
  inject a `__name` helper that does not exist in the page).
- **Public contracts.** Changing exported types, result fields, the manifest schema (`schemaVersion`), defaults or
  the output layout is a breaking change: call it out in the pull request.
- Keep changes focused; avoid unrelated refactors and new dependencies unless they are clearly justified.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `refactor:`, `docs:`, …),
  as in the existing history.
- Describe what changed and why, how you tested it, and any behaviour or contract change.
- Report security issues privately, as described in [SECURITY.md](SECURITY.md).

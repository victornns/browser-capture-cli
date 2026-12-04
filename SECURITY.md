# Security

Browser Capture loads arbitrary web pages in Chromium and writes files to disk. This document describes what it
protects against by default, what it does not, and what you need when you run it on URLs you do not control.

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Use GitHub's private vulnerability reporting
("Report a vulnerability" in the repository's **Security** tab) with a description, the affected version, and steps
or a proof of concept. Fixes are released as patch versions and credited in the release notes unless you prefer
otherwise.

Security fixes target the latest published release.

## Threat model

The tool treats **web content as untrusted** and **its own configuration as trusted**:

| Input | Trust | Why |
| --- | --- | --- |
| Pages, redirects, subresources, scripts, robots.txt, sitemaps | Untrusted | Fetched from the network |
| Target URLs (CLI arguments, URL files, `capture()` targets) | Validated, then untrusted | May come from users or crawls |
| Configuration files, options, `browser.args`, `executablePath` | Trusted | JS/TS config files are executed as code |
| The local machine, the user running the tool | Trusted | Out of scope |

Goals, in order: (1) a page must not make the tool reach private networks or local services (SSRF); (2) a page must
not write outside the output directory or change files it does not own; (3) a page must not exhaust memory or run
forever; (4) results and manifests must not leak secrets that appear in URLs.

## Protections

### Network policy (SSRF)

Without `network.allowPrivateNetwork`, requests to these destinations are refused:

- loopback (`127.0.0.0/8`, `::1`, `localhost`, `*.localhost`), unspecified (`0.0.0.0/8`, `::`);
- private (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`), link-local including cloud metadata endpoints
  (`169.254/16`, `fe80::/10`), CGNAT (`100.64/10`), multicast and reserved ranges;
- documentation and benchmarking ranges, IPv4-compatible, NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`)
  addresses, which can embed private IPv4 addresses;
- hostnames that resolve to any such address, and hostnames that cannot be resolved (fail closed).

The policy is enforced in three layers:

1. **Before launch**: every target is validated (absolute `http`/`https`, no embedded credentials) and checked.
2. **Request interception**: navigations, every redirect hop, subresources and iframes are checked before Chromium
   sends them; blocked requests are listed in `blockedRequests`. Only `http`, `https`, `data`, `blob` and `about`
   URLs are allowed.
3. **Connection time**: every browser context without `allowPrivateNetwork` sends **all** of its traffic through a
   local policy proxy (bound to `127.0.0.1` for the run). The proxy resolves each hostname itself, refuses private
   destinations and connects to the address it checked. This covers what request interception cannot see:
   - **DNS rebinding**: a hostname that resolves to a public address for the check and to a private one when
     Chromium connects;
   - **WebSockets** (`ws:`/`wss:`), **dedicated/shared workers** and **service workers** (pages also bypass
     service workers, so interception sees their requests);
   - QUIC is not used through a proxy, so it cannot bypass it either.

robots.txt and sitemap requests do not use Chromium: they use Node's HTTP client with the same checks on every
redirect hop and a pinned DNS lookup at connection time.

**WebRTC** may only use proxied connections (`--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, always
added when the tool launches Chromium), so pages cannot open UDP sockets towards local addresses.

### Browser isolation

- Chromium runs with its **sandbox, site isolation and web security enabled**. No flag that weakens them is added
  by the tool; `browser.args` is an explicit, trusted choice of the caller.
- Every screenshot job (and every retry, and every crawled target) runs in a **fresh browser context**: cookies,
  storage, cache and service workers of one page are not visible to another. `shareSession: true` opts out.
- **Downloads are denied** in every context; navigations that turn into downloads fail with
  `UNSUPPORTED_CONTENT_TYPE`.
- The main document must be a 2xx HTML response; other content types are not rendered into files.

### Filesystem

- Output paths are derived only from the URL host and path, sanitized to `[a-z0-9._-]` with hashes for anything
  else; Windows device names, trailing dots, control characters and `..` are impossible.
- Every path is resolved and verified to stay inside the output root. Directories are created one level at a time
  and must be real directories: **symlinks and junctions are refused**, so a pre-existing link cannot redirect
  writes elsewhere. Existing symlinked files are never followed or replaced.
- Files are written to a temporary sibling with an exclusive create, then committed atomically (rename or a hard
  link that never clobbers a concurrently created file). Temporary files are removed on failure.
- Manifests are never overwritten.

### Resource limits

Image height and area (`limits.maxHeight`, `limits.maxPixels`), auto-scroll and readiness budgets, navigation
timeouts, `maxJobs`, `maxRunDuration`, crawl bounds (pages, depth, duration, queue size, URL length, links per page)
and sitemap/robots.txt size, count, depth and decompression limits keep memory and time bounded. Sitemaps are
parsed without an XML parser (no entity expansion, no XXE). Sitemap tag scanning and robots.txt rule matching run
in linear time, without regular-expression backtracking, so hostile files cannot stall the process.

### Sensitive data

- Manifests contain no absolute paths (also not in the inputs and error messages of `convert` runs), user
  agents, browser arguments, executable paths or headers. URLs (including those quoted in error messages) have credentials removed and the values of sensitive query parameters
  (`token`, `secret`, `password`, `key`, `api_key`, `auth`, `signature`, `session`, `code`, `jwt`, …) replaced with
  `REDACTED`.
- The CLI applies the same redaction to its progress output.
- Output paths contain the URL's host and path segments, never query values. A secret in a **path segment**
  (e.g. `/reset/<token>`) does end up in a directory name; avoid capturing such URLs or treat the output as
  sensitive.
- Image files embed only a SHA-256 fingerprint of their capture settings.

## Residual risks

These are not prevented by the tool and must be handled by the environment when the risk matters:

- **Chromium vulnerabilities.** Rendering untrusted pages exposes you to browser exploits. Keep the package (and
  therefore Chromium) up to date; the sandbox is the main boundary.
- **Blind requests.** The policy proxy refuses private destinations before connecting, but public destinations are
  reachable by design: pages can make the machine send requests to any public host (useful for abuse or tracking).
- **`allowPrivateNetwork: true`** disables all address checks for the affected targets, including the proxy.
- **External browsers** (`browser` option): the tool cannot add launch flags (WebRTC policy) to a browser it did not
  launch, and the proxy must be reachable from it on `127.0.0.1`.
- **Configuration is code.** JS/TS config files run with your privileges; `browser.args` and `executablePath`
  can disable protections (`--no-sandbox`, `--proxy-server`, …).
- **Disk usage.** Limits bound each image and the number of jobs, not the total size of the output directory.
- **Durability.** Writes are atomic but not fsync'ed.

## Running untrusted URLs on a server

If URLs come from users (a screenshot service, a crawler fed by third parties), treat each run as hostile and add
isolation outside the process:

1. **Container or VM per worker**, rebuilt regularly; never on a host with credentials or internal access.
2. **Non-root user** and the **Chromium sandbox enabled**. In Docker, use a seccomp profile that allows user
   namespaces (or Chrome's recommended profile) instead of `--no-sandbox`; if you must disable the sandbox, the
   container is your only boundary.
3. **Egress firewall** that blocks private ranges and the cloud metadata service (`169.254.169.254`,
   `fd00:ec2::254`) at the network level, as defense in depth for the application policy.
4. **No secrets in the environment** of the worker (cloud credentials, tokens); use instance roles with no
   permissions, or none at all.
5. **Resource limits**: CPU, memory (`--memory`), `/dev/shm` (`--shm-size=1g` or keep `--disable-dev-shm-usage`),
   PIDs, disk quota for the output directory, and a wall-clock timeout (`maxRunDuration`, plus an external one).
6. **Low `concurrency`, `maxJobs` and crawl limits** per request, and rate limiting per user.
7. **Separate the output** per tenant and serve screenshots from storage with no executable permissions.
8. **Keep dependencies current** (`npm audit`, Chromium updates through Puppeteer releases).

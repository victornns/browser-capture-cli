import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { DNS_LOOKUP_TIMEOUT } from '../config/defaults.js';
import type { NetworkSettings } from '../config/types.js';
import { ALLOWED_PROTOCOLS } from './url.js';

/**
 * Network policy applied to target URLs, redirects and every subresource request.
 *
 * By default, requests to loopback, private, link-local, CGNAT, multicast and other
 * reserved addresses are blocked, including hostnames that resolve to them.
 * `allowPrivateNetwork: true` disables the address checks (protocol checks still apply).
 *
 * This guard runs in request interception (early, with diagnostics). The connection-time
 * enforcement that also covers DNS rebinding, WebSockets and service workers is the policy
 * proxy (`proxy.ts`); robots.txt and sitemap requests use a pinned lookup (`http.ts`).
 */

const PRIVATE_RANGES = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (incl. cloud metadata endpoints)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay anycast (deprecated)
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, incl. broadcast
] as const) {
  PRIVATE_RANGES.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  // Unspecified, loopback and IPv4-compatible (::a.b.c.d) addresses. IPv4-mapped addresses
  // (::ffff:a.b.c.d) are matched against the IPv4 rules by BlockList.
  ['::', 96],
  ['64:ff9b::', 96], // NAT64 (embeds an IPv4 address)
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard-only
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (embeds an IPv4 address)
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
] as const) {
  PRIVATE_RANGES.addSubnet(network, prefix, 'ipv6');
}

/** True for loopback, private and reserved IPv4/IPv6 addresses. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return PRIVATE_RANGES.check(address, 'ipv4');
  if (family === 6) return PRIVATE_RANGES.check(address, 'ipv6');
  return false;
}

/** Resolves a hostname to all of its addresses. */
export type HostLookup = (hostname: string) => Promise<string[]>;

/** The system resolver (as Chromium and Node.js connections use it), every address, verbatim. */
export const systemLookup: HostLookup = async (hostname) => {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((r) => r.address);
};

/** `lookup(hostname)`, rejected after {@link DNS_LOOKUP_TIMEOUT}. */
export async function lookupWithTimeout(lookup: HostLookup, hostname: string): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`DNS lookup timed out after ${DNS_LOOKUP_TIMEOUT}ms`)),
      DNS_LOOKUP_TIMEOUT
    );
  });
  try {
    return await Promise.race([lookup(hostname), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export interface NetworkDecision {
  allowed: boolean;
  reason?: string;
}

export interface NetworkGuard {
  check(url: string, policy: Required<NetworkSettings>): Promise<NetworkDecision>;
}

const ALLOW: NetworkDecision = Object.freeze({ allowed: true });
const PASSTHROUGH_PROTOCOLS: ReadonlySet<string> = new Set(['data:', 'blob:', 'about:']);
const OPT_IN_HINT = 'Set network.allowPrivateNetwork (CLI: --allow-private-network) to allow it.';

function deny(reason: string): NetworkDecision {
  return { allowed: false, reason };
}

async function checkHost(host: string, lookup: HostLookup): Promise<NetworkDecision> {
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return deny(`"${host}" is a loopback host. ${OPT_IN_HINT}`);
  }
  if (isIP(host)) {
    return isPrivateAddress(host)
      ? deny(`${host} is a private or reserved address. ${OPT_IN_HINT}`)
      : ALLOW;
  }

  let addresses: string[];
  try {
    addresses = await lookupWithTimeout(lookup, host);
  } catch (error) {
    // Fail closed: a host that cannot be verified is not contacted.
    const detail = error instanceof Error ? error.message : String(error);
    return deny(`"${host}" could not be resolved (${detail})`);
  }

  const privateAddress = addresses.find(isPrivateAddress);
  return privateAddress
    ? deny(`"${host}" resolves to private or reserved address ${privateAddress}. ${OPT_IN_HINT}`)
    : ALLOW;
}

/**
 * Creates a guard with a per-instance DNS cache. One guard is shared by all pages of a run.
 */
export function createNetworkGuard(options: { lookup?: HostLookup } = {}): NetworkGuard {
  const lookup = options.lookup ?? systemLookup;
  const cache = new Map<string, Promise<NetworkDecision>>();

  return {
    async check(rawUrl, policy) {
      let url: URL;
      try {
        url = new URL(rawUrl);
      } catch {
        return deny(`Malformed URL: "${rawUrl}"`);
      }

      if (PASSTHROUGH_PROTOCOLS.has(url.protocol)) return ALLOW;
      if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
        return deny(`Protocol "${url.protocol}" is not allowed`);
      }
      if (policy.allowPrivateNetwork) return ALLOW;

      const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      let decision = cache.get(host);
      if (!decision) {
        decision = checkHost(host, lookup);
        cache.set(host, decision);
      }
      return decision;
    },
  };
}

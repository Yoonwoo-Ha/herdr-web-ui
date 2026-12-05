/**
 * Client address bucketing, ephemeral source hashing, trusted-proxy extraction, and public-origin
 * Host checks for the Ovis relay (shared by Bun and Cloudflare adapters).
 *
 * IPv6 /64 source bucketing and pre-upgrade 421 Misdirected Request host validation are adapted
 * from GOAT 2 (`goat-si/goat`, MIT).
 */
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export type TrustedProxy =
  | { readonly family: 4; readonly network: number; readonly mask: number }
  | { readonly family: 6; readonly prefix: bigint; readonly mask: bigint };

export interface PublicOrigin {
  readonly origin: string;
  readonly scheme: "http:" | "https:";
  readonly host: string;
}

const IPV4_OCTET = /^(?:0|[1-9][0-9]{0,2})$/;
const HEX16 = /^[0-9a-f]{1,4}$/i;

function stripDecorations(raw: string): string {
  let text = raw.trim();
  if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1);
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  return text.toLowerCase();
}

export function parseIPv4(raw: string): number | null {
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!IPV4_OCTET.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function formatIPv4(value: number): string {
  return `${(value >>> 24) & 255}.${(value >>> 16) & 255}.${(value >>> 8) & 255}.${value & 255}`;
}

export function parseIPv6(raw: string): Uint16Array | null {
  if (!raw.includes(":")) return null;
  let text = raw;
  // Handle IPv4-embedded suffix such as ::ffff:192.0.2.1
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (v4 === null) return null;
    text = `${text.slice(0, lastColon + 1)}${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] === "" ? [] : halves[0]!.split(":");
  const right = halves.length === 2 && halves[1] !== "" ? halves[1]!.split(":") : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;
  const words = new Uint16Array(8);
  let pos = 0;
  for (const part of left) {
    if (!HEX16.test(part)) return null;
    words[pos++] = parseInt(part, 16);
  }
  pos = 8 - right.length;
  for (const part of right) {
    if (!HEX16.test(part)) return null;
    words[pos++] = parseInt(part, 16);
  }
  return words;
}

function ipv6ToBigInt(words: Uint16Array): bigint {
  let out = 0n;
  for (let i = 0; i < 8; i++) out = (out << 16n) | BigInt(words[i]!);
  return out;
}

function isIPv4Mapped(words: Uint16Array): number | null {
  if (words[0] !== 0 || words[1] !== 0 || words[2] !== 0 || words[3] !== 0 || words[4] !== 0 || words[5] !== 0xffff) return null;
  return (((words[6]! << 16) | words[7]!) >>> 0);
}

/**
 * Normalizes a literal IP for exact matching (unwraps IPv4-mapped IPv6 `::ffff:a.b.c.d` to IPv4).
 * Returns null if `raw` is not a valid IPv4 or IPv6 literal.
 */
function parseIpLiteral(raw: string): { readonly family: 4; readonly value: number } | { readonly family: 6; readonly words: Uint16Array; readonly value: bigint } | null {
  const clean = stripDecorations(raw);
  const v4 = parseIPv4(clean);
  if (v4 !== null) return { family: 4, value: v4 };
  const v6 = parseIPv6(clean);
  if (v6 === null) return null;
  const mapped = isIPv4Mapped(v6);
  if (mapped !== null) return { family: 4, value: mapped };
  return { family: 6, words: v6, value: ipv6ToBigInt(v6) };
}

/**
 * Groups client addresses into rate-limit and fairness buckets:
 * - IPv4 (including `::ffff:a.b.c.d`) -> canonical IPv4 string
 * - IPv6 -> canonical `/64` prefix (`h0:h1:h2:h3::/64`) so rotating interface IDs cannot bypass caps
 * - Non-IP keys (tests) -> passed through unchanged
 */
export function sourceBucket(address: string): string {
  const parsed = parseIpLiteral(address);
  if (parsed === null) return address;
  if (parsed.family === 4) return formatIPv4(parsed.value);
  const w = parsed.words;
  return `${w[0]!.toString(16)}:${w[1]!.toString(16)}:${w[2]!.toString(16)}:${w[3]!.toString(16)}::/64`;
}

/** Ephemeral per-process HMAC tag of `sourceBucket(address)`: never exposes or stores raw IPs. */
export function sourceTag(address: string, key: Uint8Array): string {
  return bytesToHex(hmac(sha256, key, utf8ToBytes(sourceBucket(address)))).slice(0, 16);
}

/** Parses a comma-separated list of IPv4/IPv6 literals or CIDRs. Fails closed on invalid entries. */
export function parseTrustedProxies(spec: string): TrustedProxy[] {
  const trimmed = spec.trim();
  if (trimmed === "") return [];
  const entries: TrustedProxy[] = [];
  for (const item of trimmed.split(",")) {
    const token = item.trim();
    if (token === "") throw new Error("trusted-proxy list must not contain empty entries");
    const slash = token.indexOf("/");
    const ipText = slash >= 0 ? token.slice(0, slash) : token;
    const prefixText = slash >= 0 ? token.slice(slash + 1) : null;
    const parsed = parseIpLiteral(ipText);
    if (parsed === null) throw new Error(`invalid trusted proxy address: ${token}`);
    if (parsed.family === 4) {
      const bits = prefixText === null ? 32 : Number(prefixText);
      if (!Number.isInteger(bits) || bits < 0 || bits > 32 || (prefixText !== null && !/^(?:0|[1-9][0-9]*)$/.test(prefixText))) {
        throw new Error(`invalid IPv4 CIDR prefix in trusted proxy: ${token}`);
      }
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      entries.push({ family: 4, network: (parsed.value & mask) >>> 0, mask });
    } else {
      const bits = prefixText === null ? 128 : Number(prefixText);
      if (!Number.isInteger(bits) || bits < 0 || bits > 128 || (prefixText !== null && !/^(?:0|[1-9][0-9]*)$/.test(prefixText))) {
        throw new Error(`invalid IPv6 CIDR prefix in trusted proxy: ${token}`);
      }
      const mask = bits === 0 ? 0n : ((1n << BigInt(bits)) - 1n) << BigInt(128 - bits);
      entries.push({ family: 6, prefix: parsed.value & mask, mask });
    }
  }
  return entries;
}

function isTrustedProxy(parsed: NonNullable<ReturnType<typeof parseIpLiteral>>, trusted: readonly TrustedProxy[]): boolean {
  for (const proxy of trusted) {
    if (proxy.family !== parsed.family) continue;
    if (proxy.family === 4 && parsed.family === 4 && ((parsed.value & proxy.mask) >>> 0) === proxy.network) return true;
    if (proxy.family === 6 && parsed.family === 6 && (parsed.value & proxy.mask) === proxy.prefix) return true;
  }
  return false;
}

/**
 * Resolves the normalized client bucket for a Bun relay request.
 * Only when `trustedProxies` is non-empty AND the TCP peer matches it are forwarding headers read:
 * walks `X-Forwarded-For` right-to-left skipping trusted hops (falling back to `X-Real-IP`),
 * so untrusted clients can never spoof forwarding headers.
 */
export function resolveClientAddress(peerAddress: string, request: Request, trustedProxies: readonly TrustedProxy[] = []): string {
  const peer = parseIpLiteral(peerAddress);
  if (peer === null || trustedProxies.length === 0 || !isTrustedProxy(peer, trustedProxies)) {
    return sourceBucket(peerAddress);
  }
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded !== null) {
    const hops = forwarded.split(",");
    for (let i = hops.length - 1; i >= 0; i--) {
      const hop = hops[i]!.trim();
      const parsed = parseIpLiteral(hop);
      if (parsed === null) break;
      if (!isTrustedProxy(parsed, trustedProxies)) return sourceBucket(hop);
    }
  }
  const realIp = request.headers.get("x-real-ip");
  if (realIp !== null && parseIpLiteral(realIp) !== null) return sourceBucket(realIp);
  return sourceBucket(peerAddress);
}

/**
 * Parses `--public-origin` (an `https://` or `http://` origin without path, query, fragment or credentials).
 * Used to reject requests arriving with a mismatched `Host` header with `421 Misdirected Request`.
 */
export function parsePublicOrigin(value: string): PublicOrigin {
  const trimmed = value.trim();
  let url: URL;
  try { url = new URL(trimmed); } catch { throw new Error(`invalid public origin: ${value}`); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`public origin must be http or https: ${value}`);
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error(`public origin must be a bare origin without path, query or credentials: ${value}`);
  }
  const host = url.host.toLowerCase();
  return { origin: `${url.protocol}//${host}`, scheme: url.protocol, host };
}

/** Checks whether the incoming `Host` header matches the configured public origin (ignoring default port). */
export function hostMatchesPublicOrigin(hostHeader: string | null, expected: PublicOrigin): boolean {
  if (hostHeader === null || hostHeader.trim() === "") return false;
  try {
    const parsed = new URL(`${expected.scheme}//${hostHeader.trim()}`);
    if (parsed.username !== "" || parsed.password !== "" || parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") return false;
    return parsed.host.toLowerCase() === expected.host;
  } catch {
    return false;
  }
}

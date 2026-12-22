/**
 * How a PC's address is read: what its host is, what a typed line opens, and why it did not open. One set of rules for
 * the web client and the phone app's own page (apps/mobile/web), which must work with no network and no PC, so this
 * module is pure and imports nothing: apps/mobile/scripts/pages.ts builds it into the app's pages.
 */

/** Where the two readers answer differently today; every other rule here is the same for both. */
export interface AddressRules {
  /** a scheme without its slashes (`http:/pc.local`): `refuse` it as a typo, or take the scheme as the name of a `host` */
  readonly slashlessScheme: "refuse" | "host";
  /** a public name that starts with `127.` (`127.example.com`) counts as this device itself */
  readonly loopback127Names: boolean;
  /** Android's `no-answer` (no route to the host) is a reason of its own, not one the reader does not know */
  readonly noAnswer: boolean;
}

export const WEB_ADDRESS_RULES: AddressRules = { slashlessScheme: "refuse", loopback127Names: true, noAnswer: true };
export const PHONE_PAGE_ADDRESS_RULES: AddressRules = { slashlessScheme: "host", loopback127Names: false, noAnswer: false };

/** `hostname` (a URL's) without an IPv6 address's brackets. */
export function bareHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "");
}

/** Whether `hostname` (a URL's) is this device itself: localhost, 127.0.0.0/8 or ::1. */
export function loopbackHost(hostname: string, rules: Pick<AddressRules, "loopback127Names">): boolean {
  const host = bareHost(hostname).toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || (rules.loopback127Names ? host.startsWith("127.") : /^127\.\d+\.\d+\.\d+$/.test(host));
}

/** Whether `hostname` (a URL's) is a MagicDNS name or a Tailscale IP (100.64.0.0/10, fd7a:115c:a1e0::/48), which opens only while Tailscale is on. */
export function tailnetHost(hostname: string): boolean {
  const host = bareHost(hostname).toLowerCase();
  const second = Number(/^100\.(\d+)\.\d+\.\d+$/.exec(host)?.[1]);
  return host.endsWith(".ts.net") || (second >= 64 && second <= 127) || host.startsWith("fd7a:115c:a1e0:");
}

/**
 * Whether `hostname` (a URL's) is this device, a home network's or a tailnet's, which opens only from inside it, judged by
 * the name alone: a private or link-local IP, a Tailscale address, a one-word name or a name under .local, .lan,
 * .home.arpa or .internal. Any other name is a public server.
 */
export function homeHost(hostname: string): boolean {
  if (loopbackHost(hostname, { loopback127Names: false }) || tailnetHost(hostname)) return true;
  const host = bareHost(hostname).toLowerCase();
  const ipv4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    // 10/8, 172.16/12, 192.168/16 and link-local 169.254/16
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  // unique local fc00::/7 and link-local fe80::/10
  if (host.includes(":")) return /^f[cd]/.test(host) || /^fe[89ab]/.test(host);
  // a one-word name (a MagicDNS short name) or a home network name
  return !host.includes(".") || /\.(local|lan|home\.arpa|internal)$/.test(host);
}

/**
 * Whether opening `url` sends a pairing code and everything typed across the internet unencrypted: plain http to a host
 * that does not look like this device's, a home network's or a tailnet's. homeHost judges by the name alone: a dotless or
 * .local name counts as home even if DNS sends it to a public server, so this is a heuristic, not proof. The apps allow
 * cleartext to any host, as Android cannot limit it to address ranges.
 */
export function publicHttp(url: URL): boolean {
  return url.protocol === "http:" && !homeHost(url.hostname);
}

/**
 * An address typed as people write it (`my-pc.tailnet.ts.net`, `192.168.0.12:7421`, a whole URL) or scanned, as the URL to
 * open. A bare IPv4 address gets http (a home network's Ovis has no certificate), any other name https; null for
 * anything else. A pairing link (`?pair=CODE`, the PC's QR code) keeps its code.
 */
export function parseAddress(text: string, rules: Pick<AddressRules, "slashlessScheme">): URL | null {
  let value = text.trim();
  if (value === "" || (rules.slashlessScheme === "refuse" && /^[a-z][a-z0-9+.-]*:(?!\/\/|\d)/i.test(value))) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#]|$)/.test(value) ? "http://" : "https://") + value;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "" ? url : null;
  } catch { return null; }
}

/** An SSH login, `user@host` or `user@host:port` (or `ssh://` with them): its user, host (an IPv6 one in brackets) and port. */
export const SSH_TARGET = /^(?:ssh:\/\/)?([^\s@/:]+)@([^\s@/:[\]]+|\[[0-9a-f:.]+\])(?::(\d{1,5}))?\/?$/i;

/**
 * The SSH login typed where an address goes, `host` as typed (an IPv6 one in its brackets), or null for anything else: a
 * `user@host` with a scheme other than ssh is an address with its credentials, never SSH.
 */
export function sshLogin(text: string): { readonly user: string; readonly host: string; readonly port: number } | null {
  const found = SSH_TARGET.exec(text.trim());
  if (found === null) return null;
  const port = found[3] === undefined ? 22 : Number(found[3]);
  return port < 1 || port > 65535 ? null : { user: found[1]!, host: found[2]!, port };
}

/** the user code of an account service's link page, as a PC's sign-in checks it (packages/account/deviceSignIn.ts) */
const USER_CODE = /^[A-Z0-9-]{4,16}$/;

/**
 * Whether `url` is an account service's link page with a sign-in's code, `/link?code=<code>` on any origin (the service a
 * build names, staging, or one it has none of): the QR code a PC shows while it signs in, which a phone's camera opens,
 * never a PC.
 */
export function signInCode(url: URL): boolean {
  return url.pathname === "/link" && [...url.searchParams.keys()].join() === "code" && USER_CODE.test(url.searchParams.get("code") ?? "");
}

/** What a saved PC with no name of its own goes by: a MagicDNS name's first word, else its address, a Tailscale IP's whole. */
export function addressLabel(url: URL): string {
  return url.hostname.toLowerCase().endsWith(".ts.net") ? url.hostname.split(".")[0]! : url.host;
}

/** The way a PC saved by its own address connects; `overSsh`: the reader knows it as one added over SSH. */
export function savedWay(url: URL, overSsh: boolean): "tailscale" | "ssh" | "address" {
  return tailnetHost(url.hostname) ? "tailscale" : overSsh ? "ssh" : "address";
}

/** how long the Android app asks an address whether it is Ovis before it gives up (PCStore.ANSWER_SECONDS) */
export const ANSWER_SECONDS = 20;

export interface OpenFailure {
  /** what went wrong, which each reader says in its own words; a timeout at a public server is not the PC's or the home network's */
  readonly kind: "cancelled" | "not-ovis" | "refused" | "timeout-home" | "timeout-public" | "unknown-host" | "no-answer" | "other";
  /** a not-Ovis answer's HTTP status, ` (HTTP 404)`, or nothing */
  readonly status: string;
  /** what the address itself adds: it needs Tailscale on, or it is this phone itself and never the PC */
  readonly hint: "tailscale" | "this-phone" | null;
}

/** Why the phone app could not open `url`, from the reason its check gave (`code`, Android's PCStore.check) and its own `message`. */
export function openFailure(url: URL, code: string | undefined, message: string | undefined, rules: Pick<AddressRules, "loopback127Names" | "noAnswer">): OpenFailure {
  const tailscale = tailnetHost(url.hostname) ? "tailscale" : null;
  switch (code) {
    case "cancelled": return { kind: "cancelled", status: "", hint: null };
    case "not-ovis": return { kind: "not-ovis", status: /^HTTP \d{3}$/.test(message ?? "") ? ` (${message})` : "", hint: null };
    case "refused": return { kind: "refused", status: "", hint: loopbackHost(url.hostname, rules) ? "this-phone" : null };
    case "timeout": return { kind: homeHost(url.hostname) ? "timeout-home" : "timeout-public", status: "", hint: tailscale };
    case "unknown-host": return { kind: "unknown-host", status: "", hint: tailscale };
    case "no-answer": return { kind: rules.noAnswer ? "no-answer" : "other", status: "", hint: tailscale };
    case undefined:
    default: return { kind: "other", status: "", hint: tailscale };
  }
}

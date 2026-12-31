import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";

/**
 * Requests to an address that a device named (where its alerts go), which may lead nowhere but to the internet. A device
 * that may only watch names one too, so without this it would have the PC knock on doors of its own network.
 */

const NEAR = new BlockList();
for (const [network, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) NEAR.addSubnet(network, bits, "ipv4");
for (const [network, bits] of [["::", 96], ["64:ff9b:1::", 48], ["2001:db8::", 32], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const) NEAR.addSubnet(network, bits, "ipv6");
/** What a VPN or proxy program of the person's answers for every name there is, to take the connection itself: no network has these. */
const STAND_IN = new BlockList();
STAND_IN.addSubnet("198.18.0.0", 15, "ipv4");

const within = (list: BlockList, address: string): boolean => list.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");

/** The IPv4 address that a NAT64 (64:ff9b::/96) or 6to4 (2002::/16) address leads to. */
function inner(address: string): string | null {
  if (isIP(address) !== 6) return null;
  const host = new URL(`http://[${address}]`).hostname.slice(1, -1), [head = "", tail = ""] = host.split("::"), left = head.split(":").filter(Boolean), right = tail.split(":").filter(Boolean);
  const all = [...left, ...Array.from({ length: 8 - left.length - right.length }, () => "0"), ...right].map((part) => parseInt(part, 16));
  const from = all[0] === 0x2002 ? 1 : all[0] === 0x64 && all[1] === 0xff9b && all.slice(2, 6).every((part) => part === 0) ? 6 : null;
  return from === null ? null : [all[from]! >> 8, all[from]! & 255, all[from + 1]! >> 8, all[from + 1]! & 255].join(".");
}

/** Whether an address is on the internet, and neither this PC's nor in a network that it is in: there also public ones are its neighbors'. */
export function isOutside(address: string, interfaces: typeof networkInterfaces = networkInterfaces): boolean {
  const plain = address.replace(/%.*$/, ""), carried = inner(plain);
  if (isIP(plain) === 0 || within(NEAR, plain) || carried !== null && within(NEAR, carried)) return false;
  const own = new BlockList(), itself = new BlockList();
  for (const { address, cidr, family } of Object.values(interfaces()).flatMap((all) => all ?? [])) {
    const at = address.replace(/%.*$/, ""), kind = family === "IPv6" ? "ipv6" : "ipv4", bits = Number(cidr?.split("/")[1]);
    itself.addAddress(at, kind);
    // a tunnel for everything has all addresses for its own
    if (bits > 0) own.addSubnet(at, bits, kind);
  }
  // a list knows an address however it is written, also an IPv4 one inside an IPv6 one
  if (within(STAND_IN, plain)) return !within(itself, plain);
  return !within(own, plain) && (carried === null || !within(own, carried));
}

/** Whether this can be the address of a push service at all: https, by a name that the internet may have. */
export function namesOutside(address: string): boolean {
  const { protocol, hostname, username, password } = URL.canParse(address) ? new URL(address) : { protocol: "", hostname: "", username: "", password: "" };
  return protocol === "https:" && !username && !password && isIP(hostname.replace(/^\[|\]$/g, "")) === 0 && /\.(?!local$|localhost$|internal$)[a-z][a-z\d-]*$/i.test(hostname);
}

export class NotOutside extends Error {
  constructor() { super("This address leads into the PC's own network"); }
}

type Resolve = (name: string) => Promise<LookupAddress[]>;
/** Only to be set by a test, which has no such names. */
export const names: { resolve: Resolve } = { resolve: (name) => lookup(name, { all: true }) };

/** What a connection fails with before anything was sent. */
const NOT_THERE = new Set(["ECONNREFUSED", "ConnectionRefused", "ENETUNREACH", "EHOSTUNREACH", "EADDRNOTAVAIL", "ETIMEDOUT", "ConnectionTimeout", "FailedToOpenSocket"]);
/** So long an address may be silent while there is another one. */
const NEXT_MS = 4_000;

/** Whether the person's proxy is not for this name. The program that asks sees the address alone, so it is read here. An older Bun takes no such word, and asks the proxy. */
export function pastProxy(name: string, port: string, list = process.env["no_proxy"] ?? process.env["NO_PROXY"] ?? ""): boolean {
  return list.toLowerCase().split(/[\s,]+/).filter(Boolean).some((one) => {
    const [, host = "", only] = /^(?:\*(?=\.))?\.?([^:]*)(?::(\d+))?$/.exec(one) ?? [];
    return host === "*" || host !== "" && (only === undefined || only === (port || "443")) && (name === host || name.endsWith(`.${host}`));
  });
}

/**
 * POSTs to an address outside, or fails. The name is asked for once and the connection goes to the address that was looked
 * at: asked again, the name could lead elsewhere. The certificate is still held against the name. Nothing is followed.
 */
export async function postOutside(address: string, { headers, body, signal }: { headers: Record<string, string>; body: Uint8Array<ArrayBuffer>; signal: AbortSignal }): Promise<Response> {
  if (!namesOutside(address)) throw new NotOutside();
  const url = new URL(address), name = url.hostname;
  const late = Promise.withResolvers<never>(), stop = (): void => { late.reject(signal.reason); };
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  let found: LookupAddress[];
  try { found = await Promise.race([names.resolve(name), late.promise]); } finally { signal.removeEventListener("abort", stop); }
  // one address inside is enough: whoever has the name chooses which one is taken
  if (found.length === 0 || !found.every((one) => isOutside(one.address))) throw new NotOutside();
  // many a network has IPv6 addresses that lead nowhere, and some have no other: one of each kind first
  const [four, six] = [4, 6].map((family) => found.filter((one) => one.family === family)) as [LookupAddress[], LookupAddress[]];
  const ways = [...four.slice(0, 1), ...six.slice(0, 1), ...four.slice(1), ...six.slice(1)], straight = pastProxy(name, url.port) ? { proxy: false as const } : {};
  for (const [i, way] of ways.entries()) {
    const to = new URL(address);
    to.hostname = way.family === 6 ? `[${way.address}]` : way.address;
    const last = i === ways.length - 1, silent = last ? null : AbortSignal.timeout(NEXT_MS);
    try {
      return await fetch(to.href, {
        method: "POST", headers: { ...headers, host: url.host }, body, redirect: "error", signal: silent ? AbortSignal.any([signal, silent]) : signal, ...straight,
        // a connection that is kept would be found again by its address alone, whatever name it was made for
        keepalive: false, tls: { serverName: name },
      });
    } catch (error) {
      if (last || signal.aborted || !silent?.aborted && !NOT_THERE.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  throw new NotOutside();
}

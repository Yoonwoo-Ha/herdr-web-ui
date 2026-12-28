/**
 * Where an agent may go in the person's own Chrome: to the sites of the internet, by the name of an address and by where that name
 * leads to, on the computer that this Chrome is on. Not to that computer itself, to the networks that it is in, nor to another PC of
 * theirs: what stands there trusts whoever reaches it. And not to Ovis: they are signed in to all of their PCs there, and an agent
 * could say its own "yes".
 *
 * That is asked of each document, not of what a page fetches by itself: Chrome judges that, as in any tab. Whoever has a site may
 * have its name lead somewhere else a moment later. With https nobody answers there but who has a certificate for that name. With
 * plain http anybody does, so there it goes by the address that Chrome has really reached, too.
 */
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { inTime } from "./chrome-cdp.ts";

/** What IANA has given to no site: private, shared and local networks, what is said to many, what stands in examples. */
const NO_SITE = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) NO_SITE.addSubnet(network, bits, "ipv4");
// ways to an address of IPv4, which would hide what that is
for (const [network, bits] of [["2001::", 32], ["2001:db8::", 32], ["2002::", 16]] as const) NO_SITE.addSubnet(network, bits, "ipv6");
/** All that is given to sites of IPv6. */
const SITES = new BlockList();
SITES.addSubnet("2000::", 3, "ipv6");

/** What Chrome says of an address that the gate keeps from it, and hardly ever by itself. */
export const KEPT = "net::ERR_ACCESS_DENIED";
export const isKept = (error: unknown): boolean => error instanceof Error && error.message === KEPT;

/** Ovis itself, and whatever stands below that. */
const OVIS = "ovis.sh";
const LOOKS_MS = 5_000;

export interface Sites {
  /** Whether an address may be there at all, by what it says. What a page has made itself, or Chrome for it, is no site. `inPage`: in a frame of one, where other extensions show what is theirs. */
  readonly named: (url: string, inPage?: boolean) => boolean;
  /** Whether its name leads to the internet, and nowhere else. One that is not found does not. */
  readonly leads: (url: string) => Promise<boolean>;
  /** Whether a document may have come from there, or whoever leads on to one: of plain http only with the `address` that Chrome says it reached, and by its own port. At another one a proxy has answered, which has it from wherever. */
  readonly came: (url: string, address?: string, port?: number) => boolean;
}

/** The address of IPv4 that a network without one gives a site (RFC 6052), by the way in which a URL writes it. */
function inside(address: string): string | undefined {
  const [, high = "0", low] = /^\[64:ff9b::(?:([0-9a-f]{1,4}):)?([0-9a-f]{1,4})\]$/.exec(new URL(`http://[${address}]`).hostname) ?? [];
  if (low === undefined) return undefined;
  const all = parseInt(high, 16) * 0x1_0000 + parseInt(low, 16);
  return [24, 16, 8, 0].map((bits) => Math.floor(all / 2 ** bits) % 256).join(".");
}

/** How that computer finds a name, and the networks that it is in as of the last one that it was asked for, each as an address and its bits. An address in numbers leads to itself, and is asked for all the same. */
export interface Place { readonly resolve: (host: string) => Promise<readonly string[]>; readonly networks: () => readonly string[] }
/** This one. */
export const HERE: Place = {
  resolve: async (host) => (await lookup(host, { all: true })).map(({ address }) => address),
  networks: () => Object.values(networkInterfaces()).flatMap((all) => (all ?? []).flatMap(({ cidr }) => cidr ?? [])),
};

export interface SitesOptions {
  /** names that stand for the PC of the agents: whoever comes there from their own Chrome has all of it */
  readonly homes?: readonly string[];
  /** let through whatever they lead to: a trial's made-up site */
  readonly allows?: readonly string[];
}

export function sites({ resolve, networks }: Place, { homes = [], allows = [] }: SitesOptions = {}): Sites {
  const known = new Set(allows), closed = [OVIS, "localhost", ...homes].map((one) => one.toLowerCase());
  const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  const near = (): BlockList => {
    const all = new BlockList();
    for (const network of networks()) {
      const [address = "", bits] = network.split("/"), family = isIP(address);
      if (family !== 0) all.addSubnet(address, Number(bits), family === 4 ? "ipv4" : "ipv6");
    }
    return all;
  };
  const isSite = (address: string, own: BlockList): boolean => {
    const family = isIP(address);
    if (family === 4) return !NO_SITE.check(address, "ipv4") && !own.check(address, "ipv4");
    // with a zone it is one of the network at hand
    if (family !== 6 || address.includes("%")) return false;
    const four = inside(address);
    return four === undefined ? SITES.check(address, "ipv6") && !NO_SITE.check(address, "ipv6") && !own.check(address, "ipv6") : isSite(four, own);
  };
  function named(given: string, inPage = false): boolean {
    if (!URL.canParse(given)) return false;
    const url = new URL(given), { protocol, pathname } = url;
    if (protocol === "about:" || protocol === "data:" || protocol === "chrome-error:") return true;
    if (protocol === "blob:") return pathname.startsWith("null/") || named(pathname);
    if (protocol === "chrome-extension:") return inPage;
    if ((protocol !== "https:" && protocol !== "http:") || url.username || url.password) return false;
    const host = hostOf(url);
    if (known.has(host)) return true;
    // a name of one word is one of a network's own
    return isIP(host) === 0 ? host.includes(".") && !closed.some((name) => host === name || host.endsWith(`.${name}`)) : isSite(host, near());
  }
  return {
    named,
    async leads(given) {
      const url = new URL(given), host = hostOf(url);
      if ((url.protocol !== "https:" && url.protocol !== "http:") || known.has(host)) return true;
      const addresses = await inTime(resolve(host), LOOKS_MS).catch(() => []), own = near();
      return addresses.length > 0 && addresses.every((address) => isSite(address, own));
    },
    came(given, address = "", at) {
      if (!URL.canParse(given)) return false;
      const url = new URL(given), { protocol, port } = url;
      return protocol !== "http:" || known.has(hostOf(url)) || (at === Number(port || 80) && isSite(address.replace(/^\[|\]$/g, ""), near()));
    },
  };
}

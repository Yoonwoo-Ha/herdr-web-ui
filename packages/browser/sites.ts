/**
 * Where an agent may go in the person's own Chrome: to the sites of the internet, by the name of an address and by where that name
 * leads to, on the computer that this Chrome is on. Not to that computer itself, to the networks that it is in, nor to another PC of
 * theirs: what stands there trusts whoever reaches it. And not to Ovis: they are signed in to all of their PCs there, and an agent
 * could say its own "yes".
 *
 * That is asked of each document, not of what a page fetches by itself: Chrome judges that, as in any tab. Whoever has a site may
 * have its name lead somewhere else a moment later. With https nobody answers there but who has a certificate for that name. With
 * plain http anybody does, so there it goes by the address that Chrome has really reached, too.
 *
 * An extension cannot ask where a name leads. There it goes by the address that Chrome has reached for every document. Nor is it told in
 * which networks that computer is, and by IPv6 what stands at home has addresses of the internet as well. So what has come by one of those
 * counts only with https: whoever answers then has a certificate for a name of the internet, as no router or printer has.
 */
import { inTime } from "./cdp.ts";

/** An address in numbers: how many bits one of its kind has, and those of it. */
type Numbers = readonly [size: 32 | 128, value: bigint];
function numbersOf(address: string): Numbers | undefined {
  if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(address)) {
    const parts = address.split(".").map(Number);
    return parts.some((part) => part > 255) ? undefined : [32, parts.reduce((all, part) => all * 0x100n + BigInt(part), 0n)];
  }
  // with a zone it is one of the network at hand, and none by itself
  if (!address.includes(":") || !URL.canParse(`http://[${address}]`)) return undefined;
  const [head = [], tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::").map((half) => half === "" ? [] : half.split(":"));
  const parts = tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail] : head;
  return [128, parts.reduce((all, part) => all * 0x1_0000n + BigInt(`0x${part}`), 0n)];
}
/** Whether an address is of that network, which is written as one of it and its bits. */
function isOf([size, value]: Numbers, network: string): boolean {
  const [address = "", bits] = network.split("/"), its = numbersOf(address);
  return its?.[0] === size && (value ^ its[1]) >> BigInt(size - Number(bits)) === 0n;
}

/** What IANA has given to no site: private, shared and local networks, what is said to many, what stands in examples. And ways to an address of IPv4, which would hide what that is. */
const NO_SITE = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
  "2001::/32", "2001:db8::/32", "2002::/16",
];
/** All that is given to sites of IPv6. And the addresses of IPv4 that a network without them gives a site (RFC 6052). */
const SITES = "2000::/3", FOURS = "64:ff9b::/96";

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
  /**
   * Where nobody can ask where a name leads: whether whoever answers for that site by now is of the internet. That is good only for one of
   * https, whose name nobody else answers for. It is asked of a document that stands there already, as in a window that a page has just
   * opened: of that one Chrome has not said where it came from.
   */
  readonly asks?: ((url: string) => Promise<boolean>) | undefined;
}

/** How that computer finds a name, and the networks that it is in as of the last one that it was asked for, each as an address and its bits. An address in numbers leads to itself, and is asked for all the same. */
export interface Place { readonly resolve: (host: string) => Promise<readonly string[]>; readonly networks: () => readonly string[] }
/** Or by Chrome alone, which says by which address a site answers. */
export interface Asked { readonly answers: (origin: string) => Promise<string | undefined> }

export interface SitesOptions {
  /** names that stand for the PC of the agents: whoever comes there from their own Chrome has all of it */
  readonly homes?: readonly string[];
  /** let through whatever they lead to: a trial's made-up site */
  readonly allows?: readonly string[];
}

export function sites(place: Place | Asked, { homes = [], allows = [] }: SitesOptions = {}): Sites {
  const known = new Set(allows), closed = [OVIS, "localhost", ...homes].map((one) => one.toLowerCase());
  const { resolve, networks } = "resolve" in place ? place : { resolve: undefined, networks: undefined };
  const bare = (host: string): string => host.replace(/^\[|\]$/g, ""), hostOf = (url: URL): string => bare(url.hostname).replace(/\.+$/, "");
  /** `isPlain`: with http, by which anybody may answer. */
  const isSite = (its: Numbers | undefined, isPlain: boolean, own = networks?.() ?? []): boolean => {
    if (!its) return false;
    if (isOf(its, FOURS)) return isSite([32, BigInt.asUintN(32, its[1])], isPlain, own);
    return (its[0] === 32 || (isOf(its, SITES) && (networks !== undefined || !isPlain))) && ![...NO_SITE, ...own].some((network) => isOf(its, network));
  };
  function named(given: string, inPage = false): boolean {
    if (!URL.canParse(given)) return false;
    const url = new URL(given), { protocol, pathname } = url;
    if (protocol === "about:" || protocol === "data:" || protocol === "chrome-error:") return true;
    if (protocol === "blob:") return pathname.startsWith("null/") || named(pathname);
    if (protocol === "chrome-extension:") return inPage;
    if ((protocol !== "https:" && protocol !== "http:") || url.username || url.password) return false;
    const host = hostOf(url), its = numbersOf(host);
    if (known.has(host)) return true;
    // a name of one word is one of a network's own
    return its ? isSite(its, protocol === "http:") : host.includes(".") && !closed.some((name) => host === name || host.endsWith(`.${name}`));
  }
  return {
    named,
    async leads(given) {
      const url = new URL(given), host = hostOf(url), isPlain = url.protocol === "http:";
      if (!resolve || (url.protocol !== "https:" && !isPlain) || known.has(host)) return true;
      const addresses = await inTime(resolve(host), LOOKS_MS).catch(() => []);
      return addresses.length > 0 && addresses.every((address) => isSite(numbersOf(address), isPlain));
    },
    came(given, address = "", at) {
      if (!URL.canParse(given)) return false;
      const url = new URL(given), { protocol, port } = url, its = numbersOf(bare(address));
      if (known.has(hostOf(url))) return true;
      return protocol === "http:" ? at === Number(port || 80) && isSite(its, true) : protocol !== "https:" || resolve !== undefined || isSite(its, false);
    },
    asks: "answers" in place ? async (given) => {
      const { protocol, origin } = new URL(given);
      return protocol === "https:" && isSite(numbersOf(bare(await inTime(place.answers(origin), LOOKS_MS) ?? "")), false);
    } : undefined,
  };
}

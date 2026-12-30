/**
 * Where an agent may go in the person's own Chrome: wherever that Chrome gets to, as to a site of their company or to a server that they
 * are writing, but not to Ovis. They are signed in to all of their PCs there, and an agent could say its own "yes".
 *
 * Ovis's own site is known by its name. The Ovis of a PC may stand at any address of a network of theirs, so whatever comes from there is asked
 * whether it is one (`near`, gate.ts): each of them says so to anybody. No site of the internet is asked anything: an Ovis that has a name there is
 * known by its page.
 */
/** An address in numbers: how many bits one of its kind has, and those of it. */
type Numbers = readonly [size: 32 | 128, value: bigint];
function numbersOf(address: string): Numbers | undefined {
  if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(address)) {
    const parts = address.split(".").map(Number);
    return parts.some((part) => part > 255) ? undefined : [32, parts.reduce((all, part) => all * 0x100n + BigInt(part), 0n)];
  }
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

/** What IANA has given to no site: private, shared and local networks, what is said to many, what stands in examples. */
const NO_SITE = ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4"];
/** Nobody has a name of the internet that ends so, and could have it lead wherever they like: devices of a tailnet have the first one. */
const OWN_NAMES = ["ts.net", "local", "lan", "internal", "home.arpa", "localhost"];
/** Ovis itself, and whatever stands below that. */
const OVIS = "ovis.sh";

/** What Chrome says of an address that the gate keeps from it, and hardly ever by itself. */
export const KEPT = "net::ERR_ACCESS_DENIED";
export const isKept = (error: unknown): boolean => error instanceof Error && error.message === KEPT;

const hostOf = ({ hostname }: URL): string => hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, ""), isIn = (host: string, names: readonly string[]): boolean => names.some((name) => host === name || host.endsWith(`.${name}`));

export interface Sites {
  /** Whether an address may be there at all, by what it says. What a page has made itself, or Chrome for it, is no site. `inPage`: in a frame of one, where other extensions show what is theirs. */
  readonly named: (url: string, inPage?: boolean) => boolean;
  /** Whether what stands at that address may be of a network of theirs, and an Ovis. A name of the internet may lead there as well, which nobody can tell by it: `homes` has those that are known. */
  readonly near: (url: string) => boolean;
}

/** `homes`: names of the PC whose agents these are. */
export function sites({ homes = [] }: { readonly homes?: readonly string[] | undefined } = {}): Sites {
  const known = [...OWN_NAMES, ...homes.map((one) => one.toLowerCase())];
  function named(given: string, inPage = false): boolean {
    if (!URL.canParse(given)) return false;
    const url = new URL(given), { protocol, pathname } = url;
    if (protocol === "about:" || protocol === "data:" || protocol === "chrome-error:") return true;
    if (protocol === "blob:") return pathname.startsWith("null/") || named(pathname);
    if (protocol === "chrome-extension:") return inPage;
    return (protocol === "https:" || protocol === "http:") && !url.username && !url.password && !isIn(hostOf(url), [OVIS]);
  }
  return {
    named,
    near(given) {
      if (!URL.canParse(given)) return false;
      const url = new URL(given), host = hostOf(url), its = numbersOf(host);
      if (url.protocol !== "https:" && url.protocol !== "http:") return false;
      // each device at home has an address of IPv6 as those of the internet are
      return its ? its[0] === 128 || NO_SITE.some((network) => isOf(its, network)) : !host.includes(".") || isIn(host, known);
    },
  };
}

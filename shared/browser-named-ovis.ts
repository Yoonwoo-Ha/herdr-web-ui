/**
 * An Ovis server the browser policy lists by its name alone (a PC added by its tailnet name) is refused at the
 * addresses that name resolves to now too, by an address or under another name: the desktop app's built-in browser
 * (app/electron/src/browserTabs.ts) and the browser a server runs itself (server/browser-host/proxy.ts) both ask here.
 * Node only: the page imports shared/browser-policy.ts, never this.
 */
import { BlockList, isIP } from "node:net";
import { canonicalHost, machineHost, type BrowserPolicy } from "./browser-policy.ts";

/**
 * Where a PC saved by its name is refused at an address: tailnet, private, link-local and loopback addresses, a PC's
 * own. Never a public one, which a CDN or a shared proxy in front of a PC also serves every other site from.
 */
const UNSHARED = new BlockList();
for (const [net, bits] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10], ["169.254.0.0", 16], ["127.0.0.0", 8]] as const) UNSHARED.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["fc00::", 7], ["fe80::", 10], ["::1", 128]] as const) UNSHARED.addSubnet(net, bits, "ipv6");
const unshared = (form: string): boolean => {
  const bare = form.replace(/^\[|\]$/g, "");
  const family = isIP(bare);
  return family !== 0 && UNSHARED.check(bare, family === 6 ? "ipv6" : "ipv4");
};

export class NamedOvis {
  /** where each Ovis server saved by its name last resolved: kept while a lookup of it fails for a moment (MagicDNS) */
  private namedAt = new Map<string, string[]>();
  /** the lookup each kept answer came from: a slower, older one never replaces a newer one */
  private answered = new Map<string, number>();
  private asked = 0;

  /**
   * `everyAddress`: a public address of a PC saved by name is refused too (the server's own browser, whose proxy
   * already refused it so); without it only a PC's own kind of address is (`unshared`), as the desktop app decides.
   */
  constructor(private policy: () => BrowserPolicy, private everyAddress = false) {}

  /**
   * Whether one of `addresses` (in the host form the policy compares) at `port` is where an Ovis server of the policy
   * saved by its name resolves now, `resolve` answering a name's addresses in host form; where the name last resolved
   * while a lookup of it fails.
   */
  async at(addresses: readonly string[], port: number, resolve: (name: string) => Promise<string[]>): Promise<boolean> {
    const wanted = new Set(this.everyAddress ? addresses : addresses.filter(unshared));
    if (wanted.size === 0) return false;
    const names = this.names(port);
    const found = await Promise.all([...names].map(async (name) => {
      const order = ++this.asked;
      try {
        const at = await resolve(name);
        if ((this.answered.get(name) ?? 0) < order) {
          this.namedAt.set(name, at);
          this.answered.set(name, order);
        }
        return at;
      } catch {
        return this.namedAt.get(name) ?? [];
      }
    }));
    if (found.some((at) => at.some((each) => wanted.has(each)))) return true;
    // a PC saved by its name while the names resolved is checked too
    return [...this.names(port)].some((name) => !names.has(name)) && await this.at(addresses, port, resolve);
  }

  /** the names of the policy's Ovis servers at `port`, loopback names and addresses left out */
  private names(port: number): Set<string> {
    return new Set(this.policy().ovis.flatMap((server) => {
      const name = canonicalHost(server.host);
      return server.port !== port || machineHost(name) === "localhost" || isIP(name.replace(/^\[|\]$/g, "")) !== 0 ? [] : [name];
    }));
  }
}

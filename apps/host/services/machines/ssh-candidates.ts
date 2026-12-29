/**
 * The PCs this PC knows, which the phone apps' own SSH reads (GET /api/machines/ssh-candidates) to offer them for adding
 * on the phone. Two sources, both read only, neither connected to: the hosts named in this account's ssh config, and
 * the other PCs of its own Tailscale login, by their MagicDNS name.
 */
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

import { tailscaleBinary } from "../access/tailscale.ts";
import { type ConfigHost, MAX_HOSTS, sshConfigHosts } from "./ssh-config.ts";
import { includer, MAX_FILE_BYTES, readCapped } from "./ssh-include.ts";
import { canonicalIp, RESOLVE_TIMEOUT_MS, resolveWithin, systemResolve } from "./ssh-lookup.ts";

const TAILSCALE_PROBE_MS = 2500;
const MAX_TAILNET_PEERS = 32;
const PHONE_OS = new Set(["ios", "android"]);

interface PeerJson { DNSName?: string; UserID?: string; Online?: boolean; OS?: string; Tags?: string[]; TailscaleIPs?: string[] }
interface StatusJson { BackendState?: string; Self?: PeerJson; Peer?: Record<string, PeerJson> }

/** Online, untagged peers of this PC's own login, phones aside, from `tailscale status --json`. */
export function tailnetPeers(status: string | null): { name: string; dnsName: string; ips: string[] }[] {
  if (status === null) return [];
  let parsed: StatusJson;
  // user ids pass 2^53: kept as the digits written, or two ids can become one
  try { parsed = JSON.parse(status.replace(/("UserID"\s*:\s*)(\d+)/g, '$1"$2"')) as StatusJson; } catch { return []; }
  const own = parsed.Self?.UserID;
  if (parsed.BackendState !== "Running" || own === undefined || (parsed.Self?.Tags?.length ?? 0) > 0) return [];
  return Object.values(parsed.Peer ?? {})
    .filter((peer) => peer.Online === true && (peer.Tags?.length ?? 0) === 0 && String(peer.UserID) === String(own)
      && typeof peer.DNSName === "string" && peer.DNSName !== "" && !PHONE_OS.has((peer.OS ?? "").toLowerCase()))
    .slice(0, MAX_TAILNET_PEERS)
    .map((peer) => {
      const dnsName = peer.DNSName!.replace(/\.$/, "");
      // the machine name Tailscale's admin console shows and lets the person rename, not the OS hostname
      return { name: dnsName.split(".")[0]!.slice(0, 100), dnsName, ips: (peer.TailscaleIPs ?? []).filter((ip) => typeof ip === "string") };
    });
}

/** `tailscale status --json` from this PC's own CLI, or null when Tailscale is not here or does not answer in time */
export const readTailscaleStatus = async (): Promise<string | null> => {
  const binary = tailscaleBinary();
  if (binary === null) return null;
  const proc = Bun.spawn([binary, "status", "--json"], { windowsHide: true, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => proc.kill(), TAILSCALE_PROBE_MS);
  try {
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return code === 0 ? text : null;
  } catch { return null; } finally { clearTimeout(timer); }
};

export interface SshCandidate {
  /** the Host alias, or the Tailscale machine name */
  name: string;
  /** what ssh connects to: the alias itself (resolved through the config), or the MagicDNS name */
  destination: string;
  /** user@hostname as the config resolves it, or the MagicDNS name; null when the alias says nothing more */
  detail: string | null;
  source: "ssh_config" | "tailscale";
  /** the MagicDNS name of the PC of this PC's Tailscale login it is, when it is one (a config host may name one) */
  tailnet?: string;
  /** the User the config sets for it: absent when it sets none (ssh then uses this account's name), null when a Match
   * condition that cannot be weighed offline may set one */
  user?: string | null;
  /** the Port the config sets for it, when it sets one */
  port?: number;
  /** set when ssh goes there by way of another computer, or when where it goes is not known here: two of one address may be two PCs */
  indirect?: true;
}

export interface SshCandidatesOptions {
  sshDir?: string;
  /** the folder `~` stands for, and with `sshDir` the only one an Include may read in; the server account's own by default */
  home?: string;
  readStatus?: () => Promise<string | null>;
  /** the addresses a host name resolves to, as ssh would reach it (getaddrinfo: hosts file, DNS, MagicDNS) */
  resolve?: (host: string) => Promise<string[]>;
  resolveTimeoutMs?: number;
}

const listings = new WeakMap<SshCandidatesOptions, Promise<SshCandidate[]>>();

const FORGES = ["github.com", "gitlab.com", "bitbucket.org", "codeberg.org"];
const FORGE_DOMAINS = [".github.com", ".gitlab.com"];

/** A git forge's host, not a PC: a config host that reaches one (by its HostName, else its alias) is there for git alone. */
function forgeHost(name: string): boolean {
  const host = name.toLowerCase().replace(/\.$/, "");
  return FORGES.includes(host) || FORGE_DOMAINS.some((domain) => host.endsWith(domain));
}

export function sshCandidates(options: SshCandidatesOptions = {}): Promise<SshCandidate[]> {
  const running = listings.get(options);
  if (running !== undefined) return running;
  const listing = listCandidates(options).finally(() => listings.delete(options));
  listings.set(options, listing);
  return listing;
}

async function listCandidates(options: SshCandidatesOptions): Promise<SshCandidate[]> {
  const sshDir = options.sshDir ?? join(homedir(), ".ssh");
  const [config, status] = await Promise.all([readCapped(join(sshDir, "config"), MAX_FILE_BYTES), (options.readStatus ?? readTailscaleStatus)()]);
  const hosts = (config === null ? [] : await sshConfigHosts(config, includer(sshDir, options.home ?? homedir())))
    .filter(({ alias, hostname }) => !forgeHost(hostname ?? alias));
  const peers = tailnetPeers(status);
  // a config host is the Tailscale PC it reaches: its HostName when it sets one, else its alias, as ssh resolves it.
  // Then that row stands for it. An address, or the addresses a name resolves to, decide: all of them (of the
  // AddressFamily ssh uses) that PC's, else none (answers naming two PCs, or a PC and an address off the tailnet, claim
  // nothing), and a name whose lookup fails or is late claims none. A name is looked up as written (`box.example.`
  // stays absolute). A proxied host's name is resolved at the far end, wherever that leads, and an undetermined one may
  // go elsewhere, so neither claims a PC. An alias alone never claims a PC its HostName leads away from: one kept from
  // before a rename names a PC it no longer reaches
  const claimable = peers.length === 0 ? [] : hosts.filter((host) => host.proxied !== true && host.undetermined !== true);
  const names = [...new Set(claimable.map(({ alias, hostname }) => hostname ?? alias).filter((name) => isIP(name) === 0))];
  const resolved = await resolveWithin(names, { resolve: options.resolve ?? systemResolve, timeoutMs: options.resolveTimeoutMs ?? RESOLVE_TIMEOUT_MS });
  const peerByIp = new Map<string, (typeof peers)[number]>();
  for (const peer of peers) for (const ip of peer.ips) if (!peerByIp.has(canonicalIp(ip))) peerByIp.set(canonicalIp(ip), peer);
  const peerOf = ({ alias, hostname, addressFamily, proxied, undetermined }: ConfigHost) => {
    if (proxied === true || undetermined === true) return undefined;
    const written = hostname ?? alias;
    const addresses = (isIP(written) === 0 ? resolved.get(written) ?? [] : [canonicalIp(written)])
      .filter((address) => addressFamily === undefined || isIP(address) === (addressFamily === "inet" ? 4 : 6));
    const owners = new Set(addresses.map((address) => peerByIp.get(address)));
    return owners.size === 1 ? [...owners][0] : undefined;
  };
  const claimed = new Set<string>();
  const fromConfig: SshCandidate[] = [];
  for (const host of hosts) {
    const { alias, hostname, user } = host;
    const peer = peerOf(host);
    // only a host that reaches that PC the plain way stands for it: another port is another sshd there (WSL, a
    // container), and a User a Match may set is not known, so the PC's own row stays for those
    const plain = (host.port === undefined || host.port === 22) && host.userUnknown !== true;
    const claims = peer !== undefined && plain && !claimed.has(peer.dnsName);
    if (!claims && fromConfig.length + peers.length - claimed.size >= MAX_HOSTS) continue;
    if (claims) claimed.add(peer.dnsName);
    fromConfig.push({
      name: alias,
      destination: alias,
      detail: hostname === null ? (user === null ? null : `${user}@${alias}`) : user === null ? hostname : `${user}@${hostname}`,
      source: "ssh_config",
      ...(peer === undefined ? {} : { tailnet: peer.dnsName }),
      ...(user !== null ? { user } : host.userUnknown === true ? { user: null } : {}),
      ...(host.port === undefined ? {} : { port: host.port }),
      ...(host.proxied === true || host.undetermined === true ? { indirect: true } : {}),
    });
  }
  const fromTailnet: SshCandidate[] = peers
    .filter(({ dnsName }) => !claimed.has(dnsName))
    .map(({ name, dnsName }) => ({ name, destination: dnsName, detail: dnsName, source: "tailscale", tailnet: dnsName }));
  return [...fromConfig, ...fromTailnet].slice(0, MAX_HOSTS);
}

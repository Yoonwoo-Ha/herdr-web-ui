/**
 * The person's own Chromes as this PC reaches them: one of its own, and others by its own ssh, as it does the PCs that it can add
 * (machines/ssh-candidates.ts). On Windows only the extension is available. The SSH path needs a Unix socket.
 *
 * A trial says in its environment what it may have, and nothing else is looked for then: `OVIS_OWN_CHROME`, the program on that
 * computer, with `OVIS_OWN_CHROME_DATA`, its folder of profiles; `OVIS_OWN_CHROME_SSH`, the one configuration that ssh reads, whose
 * hosts are the computers to choose from; and `OVIS_OWN_CHROME_ALLOWS`, the hosts of its made-up sites, which are on no internet.
 *
 * A person can offer this PC to their extension unless OVIS_OWN_CHROME_EXTENSION=0.
 * This does not pair a browser or grant an agent access.
 */
import { readFile } from "node:fs/promises";
import { hostname, networkInterfaces, userInfo } from "node:os";
import type { ChromeComputers } from "../../../../packages/wire/v1.ts";
import { sites } from "../../../../packages/browser/sites.ts";
import { OWN_BROWSERS, type OwnBrowserId } from "../../../../packages/protocol/browser-control.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import { loadRelayIdentity } from "../../relay/identity.ts";
import type { MachineManager } from "../machines/machines.ts";
import type { SshCandidate } from "../machines/ssh-candidates.ts";
import { sshConfigHosts } from "../machines/ssh-config.ts";
import { inTime } from "./chrome-cdp.ts";
import { OwnChromes, type OwnChromesOptions } from "./own-chromes.ts";
import { door } from "./own-extension.ts";
import { type Far, far, NotReached, THIS_PC } from "./own-far.ts";

/** Whoever has a device in a tailnet has it under this name, the PC of the agents among them, and with Funnel by an address of the internet. */
const TAILNETS = "ts.net";
/** The list does not wait longer for what this PC says of its own Chrome. */
const LOOKS_MS = 3_000;

type Computers = ChromeComputers["computers"];
/** The names that ssh has for each computer: the same account at the same address and port is one. This PC is none of them, nor is what ssh would take for an option (own-far.ts). */
function named(all: readonly SshCandidate[]): [SshCandidate, ...SshCandidate[]][] {
  const me = userInfo().username, itself = ["localhost", hostname().toLowerCase(), ...Object.values(networkInterfaces()).flatMap((own) => own?.map(({ address }) => address) ?? [])].map((at) => JSON.stringify([me, at, 22])), places = new Map<string, [SshCandidate, ...SshCandidate[]]>();
  for (const one of all) {
    const { name, detail, tailnet, user = me, port = 22, indirect } = one, place = indirect || user === null ? name : JSON.stringify([user, tailnet ?? (detail ?? name).split("@").at(-1)!.toLowerCase(), port]);
    if (!itself.includes(place) && !one.destination.startsWith("-")) places.set(place, [...places.get(place) ?? [], one] as [SshCandidate, ...SshCandidate[]]);
  }
  return [...places.values()];
}
/** Each of them once, and first those that Tailscale says are on now: somebody may have a hundred servers in there, and their laptop below them. */
const oneEach = (all: readonly SshCandidate[]): Computers => named(all)
  .map(([{ destination, name, detail, tailnet }, ...others]) => ({ at: destination, name, detail: [...others.map((other) => other.name), ...detail ? [detail] : []].join(", ") || null, ...tailnet !== undefined && { on: true } }))
  .sort((a, b) => Number(b.on ?? false) - Number(a.on ?? false));

export function ownChromes(stateDir: string, machines: Pick<MachineManager, "list" | "listSshCandidates">, over: OwnChromesOptions["over"], env: Record<string, string | undefined> = process.env, platform = process.platform, relay: () => string | undefined = () => undefined, halts?: OwnChromesOptions["halts"]): OwnChromes | undefined {
  const extensionOnly = platform === "win32";
  if (extensionOnly && env["OVIS_OWN_CHROME_EXTENSION"] === "0") return undefined;
  const { OVIS_OWN_CHROME: program, OVIS_OWN_CHROME_DATA: data, OVIS_OWN_CHROME_SSH: config, OVIS_OWN_CHROME_ALLOWS: allows, OVIS_OWN_CHROME_EXTENSION: extension } = env;
  if (!extensionOnly && (program !== undefined || data !== undefined) && !(program && data)) throw new Error("OVIS_OWN_CHROME and OVIS_OWN_CHROME_DATA are given together: with one alone, or an empty one, this would reach the person's own profile");
  /** This PC, where it has one of them. */
  const here = async (): Promise<Computers> => {
    const has = async (browser: OwnBrowserId): Promise<boolean> => {
      try {
        const it = await far({ host: THIS_PC, socket: "", program, data, browser });
        try { return (await inTime(it.looks(), LOOKS_MS)).there; } finally { it.close(); }
      } catch { return false; }
    };
    return (await Promise.all((Object.keys(OWN_BROWSERS) as OwnBrowserId[]).map(has))).includes(true) ? [{ at: THIS_PC, name: hostname(), detail: null, here: true, on: true }] : [];
  };
  return new OwnChromes({
    stateDir, over, halts, door, extensionOnly, machines: () => machines.list(),
    ...extension !== "0" && { bridge: { identity: () => loadRelayIdentity(stateDir), name: () => machines.list().find(({ id }) => id === LOCAL_MACHINE)?.name || hostname(), relay: () => { const at = relay(); return at === undefined ? undefined : { at, id: loadRelayIdentity(stateDir).server_id }; } } },
    far: async (options) => {
      if (extensionOnly) throw new NotReached("system", "Only the Ovis extension connects a browser on Windows");
      const reaches = (host: string): Promise<Far> => far({ ...options, host, config, program, data });
      try { return await reaches(options.host); } catch (error) {
        // another of its names may have the key that is wanted there
        const others = error instanceof NotReached && (error.why === "key" || error.why === "unknown") && config === undefined ? named(await machines.listSshCandidates()).find((names) => names[0].destination === options.host)?.slice(1) ?? [] : [];
        for (const { destination } of others) try { return await reaches(destination); } catch { /* why the first one did not is what they are told */ }
        throw error;
      }
    },
    sites: (place) => sites(place, { homes: [TAILNETS, hostname()], ...allows !== undefined && { allows: allows.split(",") } }),
    computers: async () => extensionOnly ? [] : config === undefined ? (await Promise.all([here(), machines.listSshCandidates().then(oneEach)])).flat()
      : (await sshConfigHosts(await readFile(config, "utf8"))).map(({ alias, hostname }) => ({ at: alias, name: alias, detail: hostname })),
  });
}

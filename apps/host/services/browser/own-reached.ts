/**
 * The person's own Chromes as this PC reaches them: by its own ssh, as it does the PCs that it can add (machines/ssh-candidates.ts).
 * A PC with Windows has none: the way there ends in a Unix socket (own-far.ts), and nobody has tried that on it.
 *
 * A trial says in its environment what it may have, and nothing else is looked for then: `OVIS_OWN_CHROME`, the program on that
 * computer, with `OVIS_OWN_CHROME_DATA`, its folder of profiles; `OVIS_OWN_CHROME_SSH`, the one configuration that ssh reads, whose
 * hosts are the computers to choose from; and `OVIS_OWN_CHROME_ALLOWS`, the hosts of its made-up sites, which are on no internet.
 */
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import type { MachineManager } from "../machines/machines.ts";
import { sshConfigHosts } from "../machines/ssh-config.ts";
import { OwnChromes, type OwnChromesOptions } from "./own-chromes.ts";
import { door } from "./own-extension.ts";
import { far } from "./own-far.ts";
import { sites } from "./own-sites.ts";

/** Whoever has a device in a tailnet has it under this name, the PC of the agents among them, and with Funnel by an address of the internet. */
const TAILNETS = "ts.net";

export function ownChromes(stateDir: string, machines: Pick<MachineManager, "list" | "listSshCandidates">, over: OwnChromesOptions["over"], env: Record<string, string | undefined> = process.env, platform = process.platform): OwnChromes | undefined {
  if (platform === "win32") return undefined;
  const { OVIS_OWN_CHROME: program, OVIS_OWN_CHROME_DATA: data, OVIS_OWN_CHROME_SSH: config, OVIS_OWN_CHROME_ALLOWS: allows } = env;
  if ((program !== undefined || data !== undefined) && !(program && data)) throw new Error("OVIS_OWN_CHROME and OVIS_OWN_CHROME_DATA are given together: with one alone, or an empty one, this would reach the person's own profile");
  return new OwnChromes({
    stateDir, over, door, machines: () => machines.list(),
    far: (options) => far({ ...options, config, program, data }),
    sites: (place) => sites(place, { homes: [TAILNETS, hostname()], ...allows !== undefined && { allows: allows.split(",") } }),
    // those that Tailscale says are on now stand first: somebody may have a hundred servers in there, and their laptop below them
    computers: async () => config === undefined
      ? [...await machines.listSshCandidates()].sort((a, b) => Number(b.tailnet !== undefined) - Number(a.tailnet !== undefined)).map(({ destination, name, detail }) => ({ at: destination, name, detail }))
      : (await sshConfigHosts(await readFile(config, "utf8"))).map(({ alias, hostname }) => ({ at: alias, name: alias, detail: hostname })),
  });
}

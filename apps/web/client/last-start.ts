import type { Agents, Pc, Start } from "../../../packages/wire/v1.ts";
import { lastAgent } from "./last-agent.ts";
import { within } from "./outbox.ts";
import { launchOf, startsWith } from "./starts.ts";
import { fetch } from "./way.ts";

/** Somebody has pressed a button and waits: a PC that takes longer to name its agents has the form opened, which says what it waits for. */
const PATIENCE_MS = 5_000;

/** How the agent that was started last on this device starts by itself on the PC at `address`, as the form would start it untouched; null where that has none by that name, or does not say. */
export async function lastStart(address: string, own: Pc["settings"], there: Pc["settings"]): Promise<Start | null> {
  const agent = lastAgent();
  if (agent === "") return null;
  try {
    const got = await fetch(`${address}/v1/agents`, { signal: within(PATIENCE_MS) });
    const one = got.ok ? (await got.json() as Agents).agents.find(({ id }) => id === agent) : undefined;
    return one ? { agent, ...launchOf(one, startsWith(agent, own, there)) } : null;
  } catch { return null; }
}

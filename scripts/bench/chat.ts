// Chat completeness: for each harness, how much of its built-in command catalog has an ending Chat knows. Read from
// the catalog the host builds, with no agent running. It scores what the catalog declares, not what a command did.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentDriver } from "../../apps/host/agents/agent-driver.ts";
import { paneCommands } from "../../apps/host/panes/command-catalog.ts";
import { commandSendFrom } from "../../apps/host/panes/command-sends.ts";
import { commandSource } from "../../apps/host/skills/index.ts";
import type { HerdrPane, SlashCommand } from "../../packages/protocol/protocol.ts";
import { HARNESSES, type DimensionResult, type Harness } from "./definition.ts";
import { printDimension } from "./dimension.ts";
import { single, type Summary } from "./stats.ts";

/**
 * How a command typed without an argument ends, as the catalog and the drivers declare it:
 * - `data`: sent on the agent's own channel, whose answer is the result;
 * - `effect`: needs nothing more from the user, and the host reads its effect back;
 * - `dialog`: opens a dialog the catalog names, which Chat shows as a card, or one Chat opens itself in place of
 *   sending (Earlier sessions for a bare `/resume`, which the host withholds from the pane for that reason);
 * - `terminal`: Chat refuses it, because it opens the agent's own picker;
 * - `unknown`: typed into the terminal with no known ending.
 */
export type Ending = "data" | "effect" | "dialog" | "terminal" | "unknown";
const KNOWN: readonly Ending[] = ["data", "effect", "dialog"];

export function endingOf(agent: Harness, command: SlashCommand, catalog: SlashCommand[], pane: HerdrPane): Ending {
  const text = `/${command.name}`;
  const send = commandSendFrom(pane, agent, catalog, text);
  if (send?.withheld === true) return "dialog";
  if (send?.terminalRequired === true) return "terminal";
  if (agentDriver(agent).commands?.route(command.name, text) != null) return "data";
  const bare = command.forms?.find((form) => form.match === "bare");
  if (bare?.interaction === "none") return "effect";
  if (bare?.interaction === "dialog" && bare.dialog !== undefined) return "dialog";
  return "unknown";
}

export interface HarnessCatalog {
  readonly version: string | null;
  readonly total: number;
  readonly endings: Readonly<Record<Ending, readonly string[]>>;
}

export function readCatalog(agent: Harness, folder: string): HarnessCatalog {
  const version = [commandSource(agent)?.pin ?? []].flat()[0] ?? null;
  const catalog = paneCommands(agent, join(folder, "work"), join(folder, "home"), {}, version, {});
  const builtins = catalog.filter((command) => command.source === "builtin" && (command.trigger ?? "/") === "/");
  const pane = { pane_id: "bench", terminal_id: "bench", agent } as HerdrPane;
  const endings: Record<Ending, string[]> = { data: [], effect: [], dialog: [], terminal: [], unknown: [] };
  for (const command of builtins) endings[endingOf(agent, command, catalog, pane)].push(command.name);
  return { version, total: builtins.length, endings };
}

export function measureChat(): DimensionResult {
  const folder = mkdtempSync(join(tmpdir(), "ovis-bench-chat-"));
  for (const name of ["work", "home"]) mkdirSync(join(folder, name));
  try {
    const metrics: Record<string, Summary> = {};
    const unmeasured: { id: string; reason: string }[] = [];
    const details: Record<string, HarnessCatalog> = {};
    for (const agent of HARNESSES) {
      const catalog = readCatalog(agent, folder);
      details[agent] = catalog;
      if (catalog.total === 0) {
        unmeasured.push({ id: `chat.declared_share.${agent}`, reason: "the host builds no built-in catalog for this harness" });
        continue;
      }
      const known = KNOWN.reduce((count, ending) => count + catalog.endings[ending].length, 0);
      metrics[`chat.declared_share.${agent}`] = single((100 * known) / catalog.total);
      metrics[`chat.terminal_required.${agent}`] = single(catalog.endings.terminal.length);
    }
    return { metrics, unmeasured, details };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) printDimension(measureChat());

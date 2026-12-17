import type { CommandForm, SlashCommand } from "../../../packages/protocol/protocol.ts";
import { source as omo } from "./omo.ts";
import { source as claude } from "./claude.ts";
import { source as codex } from "./codex.ts";
import { source as pi } from "./pi.ts";
import { source as cmd } from "./cmd.ts";
import { source as omp } from "./omp.ts";
import { source as gjc } from "./gjc.ts";
import { source as opencode } from "./opencode.ts";
import { source as devin } from "./devin.ts";
import { source as grok } from "./grok.ts";
import { source as hermes } from "./hermes.ts";
import { source as agy } from "./agy.ts";
import { source as copilot } from "./copilot.ts";
import { source as letta } from "./letta.ts";
import { source as gemini } from "./gemini.ts";

export interface ProcessRoots {
  readonly agentDir?: string | null;
  readonly pluginDir?: string | null;
  readonly environ?: readonly string[] | null;
}
export interface AgentCommandContext {
  readonly home: string;
  readonly cwd: string | null | undefined;
  readonly repoRoot: string | null;
  readonly env: readonly string[] | null;
  readonly roots: ProcessRoots;
  readonly version?: string | null | undefined;
  /**
   * The server's own environment, the fallback for a setting the pane's process does not name
   * (absent: `process.env`). A scan on a file thread (`file-pool.ts`) is handed the server's copy:
   * a Bun thread keeps the environment the process started with, not what the server set since.
   */
  readonly serverEnv?: Readonly<Record<string, string | undefined>>;
}
export interface AgentCommandSource {
  readonly builtins: readonly string[];
  readonly descriptions?: Readonly<Record<string, string>>;
  readonly discover: (ctx: AgentCommandContext) => SlashCommand[];
  readonly forms?: Record<string, CommandForm[]>;
  readonly agentHidden?: readonly string[];
  readonly chatPaletteHidden?: readonly string[];
  /** the builtins whose argument Chat picks in the pane's model switch (SlashCommand.picker) */
  readonly pickers?: Readonly<Record<string, NonNullable<SlashCommand["picker"]>>>;
  readonly pin?: string | readonly string[];
  readonly skillsOverrideBuiltins?: boolean;
}
/** omo loads the first skill of a name, in root order (its own, ~/.agents, then the bundled one). */
const omoFirstByName: AgentCommandSource = {
  ...omo,
  discover(ctx) {
    const names = new Set<string>();
    return omo.discover(ctx).filter(({ name }) => !names.has(name) && Boolean(names.add(name)));
  },
};
const sources = { omo: omoFirstByName, claude, codex, pi, cmd, omp, gjc, opencode, devin, grok, hermes, agy, copilot, letta, gemini };
export type CommandAgent = keyof typeof sources;
export const AGENT_SOURCES: Record<string, AgentCommandSource> = sources;

/** Both the host driver and the file worker read the same command catalog. */
export function commandSource(agent: string | null | undefined): AgentCommandSource | undefined {
  return agent && Object.hasOwn(AGENT_SOURCES, agent) ? AGENT_SOURCES[agent] : undefined;
}

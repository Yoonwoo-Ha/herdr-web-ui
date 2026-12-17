/**
 * Commands sent through an agent's own API instead of typed into its terminal, where the agent has a route for that
 * command and the pane's own session can be reached (docs/agent-commands.md, "The three contracts"). Everything else
 * is typed as before. Once a request may have reached the agent, the command is never typed as well. A Codex on the
 * server Ovis started for it also takes a plain message at rest this way.
 */
import type { HerdrPane, SlashCommand } from "../../../packages/protocol/protocol.ts";
import { omoPaneSocket } from "./omo-pane-socket.ts";
import { openCodePaneService } from "./opencode-native.ts";
import type { CommandSend } from "./outcome.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import type { CommandDataRoute, DataSent } from "../agents/common/command-driver.ts";

/** The data route for a chat send that is exactly one command, or null to type it. */
export function commandDataRoute(command: CommandSend, text: string): CommandDataRoute | null {
  if (command.invocations.length !== 1) return null;
  return agentDriver(command.agent).commands?.route(command.invocations[0]!.name, text) ?? null;
}

/** Offer forms with a native result only on the pane whose connection supplies it. */
export function withDataRoutes(agent: string | null, paneId: string, commands: SlashCommand[]): SlashCommand[] {
  return agentDriver(agent).commands?.liveCatalog?.(paneId, commands) ?? commands;
}

/**
 * Sends a routed command through the pane's own agent session. Null when nothing reached the agent (no verified
 * session, the connection never opened, or a refusal before anything ran): the caller types it. Throws when the
 * request may have run without an answer, or ran and failed, so the command is not typed again.
 * `mayWrite` asks the sender once more right before the request's bytes leave; false sends nothing (null).
 */
export async function sendCommandAsData(pane: HerdrPane, route: CommandDataRoute, mayWrite: () => boolean, openCodeStateDir?: string, confirm?: () => Promise<boolean>): Promise<DataSent | null> {
  const commands = agentDriver(route.agent).commands;
  if (!commands) return null;
  return commands.send({
    pane, mayWrite, confirm,
    openCode: () => openCodePaneService(pane, undefined, openCodeStateDir),
    omoSocket: () => omoPaneSocket(pane),
  }, route);
}

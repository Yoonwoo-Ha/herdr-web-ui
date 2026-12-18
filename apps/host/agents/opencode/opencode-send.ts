import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { samePaneSession } from "../../../../packages/protocol/live-session.ts";
import { withCheck } from "../../herdr/channel.ts";
import { HerdrError, paneGet } from "../../herdr/client.ts";
import { openCodeTuiCommand } from "../../skills/opencode.ts";
import type { CommandDataRoute, DataSent } from "../common/command-driver.ts";
import { opencodeSessionOnScreen } from "./opencode.ts";
import { compactOpenCodeSession, openCodePermissionsRead, runOpenCodeCommand, type OpenCodeService } from "./opencode-service.ts";

export function openCodeCommand(name: string, text: string): CommandDataRoute | null {
  // An @skill goes with the typed text so the TUI can attach it.
  if (/(?:^|\s)@\S/u.test(text)) return null;
  // OpenCode's parseSlashHead preserves everything after the first separator.
  const head = /^\/(\S+)(?:\s([\s\S]*))?$/u.exec(text);
  if (!head || head[1] !== name) return null;
  const argument = head[2] ?? "";
  if (name === "compact") return argument.trim() === "" ? { agent: "opencode", kind: "compact" } : null;
  return openCodeTuiCommand(name) ? null : { agent: "opencode", kind: "command", name, text: argument };
}

export interface OpenCodeCommandContext {
  pane: HerdrPane;
  mayWrite: () => boolean;
  openCode: () => Promise<{ service: OpenCodeService; sessionID: string } | null>;
}

export async function sendOpenCodeCommand({ pane, mayWrite, openCode }: OpenCodeCommandContext, route: CommandDataRoute): Promise<DataSent | null> {
  if (route.agent !== "opencode") return null;
  if (process.platform === "win32") return null;
  const bound = await openCode();
  // only the 2.x API measured; and only the session the pane shows now, not one an older check bound nor one only last
  // seen there (an untitled OpenCode 2.4.5 session at rest): that command is typed into the terminal instead
  if (!bound || !openCodePermissionsRead(bound.service.version) || bound.sessionID !== opencodeSessionOnScreen(pane)) return null;
  const current = await paneGet(pane.pane_id);
  if (!samePaneSession(pane, current) || opencodeSessionOnScreen(current) !== bound.sessionID) {
    throw withCheck(new HerdrError("pending_target_changed", "The OpenCode terminal or session changed before the command was sent"), "opencode-session-changed-command");
  }
  const at = Date.now();
  const answer = route.kind === "compact"
    ? await compactOpenCodeSession(bound.service.config, bound.sessionID, mayWrite)
    : await runOpenCodeCommand(bound.service.config, bound.sessionID, route.name, route.text, mayWrite);
  if (answer === "unsent") return null;
  if (answer === "unknown") throw new HerdrError("timeout", "OpenCode did not answer the command sent to its session; check the terminal before sending it again");
  // 4xx: refused before anything ran (an unknown command is CommandNotFoundError, 404)
  if (answer.status >= 400 && answer.status < 500) return null;
  if (answer.status < 200 || answer.status >= 300) {
    throw new HerdrError("command_failed", `OpenCode could not run ${route.kind === "compact" ? "/compact" : `/${route.name}`} (HTTP ${answer.status})`);
  }
  return { at, ran: route.kind === "command" };
}

/**
 * The send targets this host confirmed itself for a roster's panes, by pane ID: what an SDK's list asks for beside the
 * roster (GET /api/session/passive?targets=1). A Claude Code pane gets one from the session record of the process in
 * front, Pi from its extension's current branch and Antigravity from its foreground owner and visit. A session a runtime or a hook reported never makes
 * one, and the roster's own rows are left as they were read. A send bound to one is checked against the same two
 * sources again before its paste and before its Enter (pending-frames.ts, target-guard.ts). Beside them, the reason
 * for a pane this host can never bind (targetRefusals), so an SDK names it rather than a bare `target: null`.
 */
import { OVIS_CLAUDE_SOURCE, sessionBinding, type TargetRefusal } from "../../../packages/protocol/live-session.ts";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { claudeSelectionCurrent, selectedClaudePane } from "../agents/claude/claude-selection.ts";
import { piBinding, piTarget } from "./pi-target.ts";
import { agyBinding, agySelection } from "../panes/agy-selection.ts";

export async function confirmedTargets(snapshot: SessionSnapshot): Promise<Record<string, string>> {
  const lifetime = snapshot.herdr_lifetime;
  // a roster of a runtime this host could not identify names no lifetime: nothing can be bound to it
  if (!lifetime) return {};
  // a machine bridge's panes run on the other PC: no process or extension here can confirm them
  const local = !process.env["OVIS_HC_MACHINE"];
  const looks = await Promise.all(snapshot.panes.map(async (pane) => {
    // the pin the lookup confirmed (none when its own reads of herdr's report already disagree)
    if (pane.agent === "agy") return local ? { pane, agy: await agySelection(pane.pane_id).catch(() => null) } : null;
    if (pane.agent === "pi") return local ? { pane, pi: (await piTarget(pane.pane_id)).seen } : null;
    // the reported session is dropped first: only this host's own look at the process in front names one here
    if (pane.agent === "claude") return { pane, claude: await selectedClaudePane({ ...pane, agent_session: null }).catch(() => null) };
    return null;
  }));
  const targets: [string, string][] = [];
  for (const look of looks) {
    if (look === null) continue;
    // asked after every look: a switch seen during another pane's look has already replaced this Claude's selection
    const binding = "agy" in look ? agyBinding(look.pane, look.agy, lifetime)
      : "pi" in look ? piBinding(look.pane, look.pi, lifetime)
      : look.claude?.agent_session?.source === OVIS_CLAUDE_SOURCE && claudeSelectionCurrent(look.claude) ? sessionBinding(look.claude, lifetime) : null;
    if (binding !== null) targets.push([look.pane.pane_id, binding]);
  }
  return Object.fromEntries(targets);
}

const WINDOWS_CODEX: TargetRefusal = {
  code: "platform_unsupported",
  message: "Ovis cannot confirm on Windows which conversation this Codex terminal shows, so it offers no target for it. Check the conversation in Terminal before sending.",
};

/**
 * Why a local Codex pane on Windows has no target, by pane ID. A Codex conversation is confirmed only through the private
 * app server Ovis launches it on (codex-servers.ts), which needs a POSIX shell, a Unix socket and a folder only this
 * account owns: none of these exists on Windows, so such a pane never names a conversation the SDK could bind.
 */
export function targetRefusals(snapshot: SessionSnapshot, platform: NodeJS.Platform = process.platform): Record<string, TargetRefusal> {
  // a machine bridge's panes run on the other PC, whose platform is not this one's
  if (platform !== "win32" || process.env["OVIS_HC_MACHINE"]) return {};
  return Object.fromEntries(snapshot.panes
    .filter((pane) => pane.agent === "codex" && sessionBinding(pane, snapshot.herdr_lifetime) === null)
    .map((pane) => [pane.pane_id, WINDOWS_CODEX]));
}

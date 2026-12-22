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
import { claudeSelectionCurrent, currentClaudePane } from "../agents/claude/claude-selection.ts";
import { piBinding, piTarget } from "./pi-target.ts";
import { agyBinding, agySelection } from "../panes/agy-selection.ts";
import { parseVersion } from "../../../packages/protocol/agent-catalog.ts";
import { CODEX_SERVER_RANGE, supportsCodexServer } from "../approvals/codex-server-wire.ts";
import { capabilities, type RuntimeCapabilities } from "../runtime/capabilities.ts";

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
    if (pane.agent === "claude") return { pane, claude: await currentClaudePane({ ...pane, agent_session: null }).catch(() => null) };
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

/** Chat shows this conversation and cannot send to it: what agy-windows-reading.ts proves is enough to read, never to type. */
const READ_ONLY_ON_WINDOWS: ReadonlyMap<string | null | undefined, TargetRefusal> = new Map([["agy", {
  code: "platform_unsupported",
  message: "Ovis can only read an Antigravity conversation on Windows: it cannot confirm which one this terminal takes input for, so it offers no target for it. Send from Terminal.",
}]]);

const CODEX_OFF: TargetRefusal = {
  code: "codex_target_off",
  message: `Ovis on herdr-core confirms a Codex conversation only when its host runs with OVIS_CODEX_SHELL=1 and Codex is ${CODEX_SERVER_RANGE}. Set it, restart Ovis and open Codex in a new tab. Until then use Terminal.`,
};

/** Herdr's Codex hook runs with the first turn (codex-rs core/src/session/turn.rs at rust-v0.179.0), not when Codex opens. */
export const CODEX_FIRST_PROMPT = "codex_first_prompt";
const CODEX_UNNAMED: TargetRefusal = {
  code: CODEX_FIRST_PROMPT,
  message: "On Herdr, Codex names its conversation only with its first prompt, and only with Herdr's Codex integration (`herdr integration install codex`, then review its hook in Codex). Send the first message in Terminal.",
};

/**
 * Why a local Codex pane has no target, and on Windows an Antigravity pane, by pane ID. On herdr-core a Codex
 * conversation is confirmed only through the private app server its shell launches it on (codex-servers.ts), which the
 * host must opt in to and which needs a POSIX shell, a Unix socket and a folder only this account owns: none of these
 * exists on Windows. Herdr is told it by its own Codex hook.
 */
export function targetRefusals(snapshot: SessionSnapshot, platform: NodeJS.Platform = process.platform,
  runtime: RuntimeCapabilities = capabilities(), optedIn = process.env["OVIS_CODEX_SHELL"]): Record<string, TargetRefusal> {
  // a machine bridge's panes run on the other PC, whose platform and settings are not this one's
  if (process.env["OVIS_HC_MACHINE"]) return {};
  const refusal = platform === "win32" ? WINDOWS_CODEX : runtime.runtime === "herdr" ? CODEX_UNNAMED : optedIn === "1" ? null : CODEX_OFF;
  return Object.fromEntries(snapshot.panes.flatMap((pane): [string, TargetRefusal][] => {
    // whatever session was reported for it: only this host's own look makes an Antigravity target (confirmedTargets)
    const readOnly = platform === "win32" ? READ_ONLY_ON_WINDOWS.get(pane.agent) : undefined;
    if (readOnly) return [[pane.pane_id, readOnly]];
    return refusal !== null && pane.agent === "codex" && sessionBinding(pane, snapshot.herdr_lifetime) === null ? [[pane.pane_id, refusal]] : [];
  }));
}

/**
 * Why the Codex whose start screen this is can never get a target on herdr-core: its version, as its own header names it.
 * On herdr no version is refused: there Codex's own hook names the conversation, not the app server.
 */
export function codexVersionRefusal(screen: string, runtime: RuntimeCapabilities = capabilities()): TargetRefusal | null {
  if (!runtime.launcher) return null;
  const version = parseVersion([...screen.matchAll(/OpenAI Codex \(v([^)\s]+)\)/g)].at(-1)?.[1] ?? "");
  if (version === null || supportsCodexServer(version)) return null;
  return { code: "codex_version_unsupported",
    message: `Ovis on herdr-core confirms the conversation of Codex ${CODEX_SERVER_RANGE}. This terminal runs ${version}. Use Terminal, or install one of those versions and open a new tab.` };
}

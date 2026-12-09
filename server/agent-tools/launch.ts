import { refuse } from "../../shared/harness-tool.ts";
import { dirname, join } from "node:path";
import { BROWSER_TOOL_SERVER, BUILT_IN_BROWSER_TOOL, browserToolChoices, browserToolCommand, isBrowserToolAgent, mcpLaunchArgs, mcpLaunchConfig, takesMcpArgs, withBrowserToolArgs, type BuiltInBrowserLaunch } from "../../shared/browser-tools.ts";
import { coreConnection, hcMachine, terminalPath } from "../herdr-core/runtime.ts";
import { paneProofOffered } from "./pane-proof.ts";
import { capabilities } from "../runtime/capabilities.ts";
import type { AgentToolHub } from "./hub.ts";
import { privateDir, writePrivate } from "./runs.ts";
import { projectSafeCommand } from "../entries.ts";
import { lockSessionResume, resumeSessionId, type ResumeLock } from "../session-resume.ts";
import type { PaneInfo } from "../../shared/herdr-api.generated.ts";

/**
 * Agents that take the relay from an extension Ovis writes for the launch and adds with `-e <file>`, which loads it for
 * that run only (as the approval hooks do, server/approvals/extension.ts): it registers the relay as an MCP server of
 * the session (`pi.registerMcpServer`; measured on OmO 5.1.81 / senpi 2026.11.19-5 and pi 1.6.0). Nothing the user
 * set is edited. An agent without the call loads the extension and gets no tool; the shell's `ovis agent` still has
 * the run's token. The tools are few, so they are declared to the model (`direct`), and `agent_read` with `wait_s` holds a call up
 * to 95 s (server/agent-tools/mcp.ts), longer than either agent's default request timeout; each names it its own way
 * and senpi refuses a field it does not know.
 */
const EXTENSION_AGENTS: Record<string, object> = {
  omo: { lifecycle: "eager", requestTimeoutMs: 100_000 },
  pi: { timeout: 100 },
};
const extensionSource = (servers: readonly { name: string; command: string; args: readonly string[] }[], fields: object) => [
  "// Ovis's agent tools for one launch of this agent (server/agent-tools/launch.ts). Written by Ovis; pi reads it again on /new and /reload, so it stays until the run ends.",
  `const SERVERS = ${JSON.stringify(Object.fromEntries(servers.map(({ name, command, args }) => [name, { type: "stdio", command, args, exposure: "direct", ...fields }])))};`,
  "export default function ovisAgentTool(pi) {",
  "  if (typeof pi.registerMcpServer !== \"function\") return;",
  "  for (const [name, server] of Object.entries(SERVERS)) pi.registerMcpServer(name, server);",
  "}",
  "",
].join("\n");

let hub: AgentToolHub | null = null;
export const OVIS_AGENT_LAUNCH_LABEL = "ovis.agent-launch";
export function useAgentToolHub(current: AgentToolHub | null): void { hub = current; }
/** Whether this PC runs agent tools: only then has it FAP for a device (`/api/fap`, the `fap-events` feature). */
export function fapRunning(): boolean { return hub !== null; }
/** A person's resume cannot open beside a FAP child or leave its old resume grant behind. */
export const personAgentResume = {
  active: (harness: string, session: string) => hub?.resumedChildActive(harness, session) ?? Promise.resolve(false),
  take: (harness: string, session: string) => hub?.personResuming(harness, session),
};

/** For launches without a store-specific resume route. The caller holds the returned lock until launch settles. */
export async function beginPersonResume(harness: string, session: string, snapshot: () => Promise<{ panes: readonly PaneInfo[] }>): Promise<
  { lock: ResumeLock } | { agent_started: false; error: { code: string; message: string } }
> {
  const lock = lockSessionResume(harness, session);
  if (!lock) return { agent_started: false, error: { code: "resume_in_progress", message: "This session is being resumed." } };
  let starting = false;
  try {
    if ((await snapshot()).panes.some(pane => !pane.pane_id.includes("/") && resumeSessionId(harness, pane.agent_session) === session)
      || await personAgentResume.active(harness, session)) {
      return { agent_started: false, error: { code: "session_in_use", message: "A live pane already runs this session." } };
    }
    personAgentResume.take(harness, session);
    starting = true;
    return { lock };
  } finally { if (!starting) lock[Symbol.dispose](); }
}
/** POST /api/fap: a person's device calls FAP with its own access as the authority (AgentToolHub.device). */
export function fapDevice(input: unknown, who: { id: string; role: "drive" | "watch" }, signal: AbortSignal): Promise<object> {
  return hub ? hub.device(input, who, signal) : Promise.resolve(refuse("unavailable", "Agent tools are not running on this PC."));
}
/** FAP's events for a device's WebSocket (AgentToolHub.deviceEvents); one refusal line where agent tools are not running. */
export function deviceFapEvents(who: string, after: { epoch: string; seq: number } | undefined, alive: () => boolean, write: (line: object) => void, signal: AbortSignal): Promise<void> {
  if (!hub) { write(refuse("unavailable", "Agent tools are not running on this PC.")); return Promise.resolve(); }
  return hub.deviceEvents(who, after, alive, write, signal);
}
/** The owner's "Always allow" pairs for starts on other PCs (AgentToolHub.alwaysAllowed), for Settings. */
export function alwaysAllowed(): ReturnType<AgentToolHub["alwaysAllowed"]> { return hub?.alwaysAllowed() ?? []; }
/** Takes one back at once (AgentToolHub.revokeAlways); false when there is no such pair. */
export function revokeAlways(id: string, owner: boolean): "removed" | "owner_only" | "not_found" {
  // a pair is the owner's word: only he takes it back, as only he gives it
  if (!owner) return "owner_only";
  return hub?.revokeAlways(id) ? "removed" : "not_found";
}
/** What the chat typed into a pane, as a FAP turn with its receipt (AgentToolHub.chatSent); null where none is kept. */
export function chatSentThroughFap(pane: string, agent: string, text: string, who: string, at: number): { turn_id: string; receipt: object } | null {
  // the message went already: a record that cannot be written costs its receipt, never the send's answer
  try { return hub?.chatSent(pane, agent, text, who, at) ?? null; }
  catch (error) { console.warn(`Agent tools: the chat's turn could not be recorded (${error instanceof Error ? error.message : String(error)}).`); return null; }
}
/** The receipt of a person's Stop on an ACP child (AgentToolHub.personHeld), or null where agent tools are not running. */
export function personHeldReceipt(pane: string, who: string): object | null {
  // the Stop went already: a record that cannot be written costs its receipt, never the Stop's answer
  try { return hub?.personHeld(pane, who) ?? null; }
  catch (error) { console.warn(`Agent tools: the Stop could not be recorded (${error instanceof Error ? error.message : String(error)}).`); return null; }
}
/** Types a line of the agent's own into a terminal pane (AgentToolHub.typeCommand); null where agent tools are not running, so nothing can type it safely. */
export function typeAgentCommand(pane: string, harness: string, text: string, runs: () => Promise<boolean>): Promise<ReturnType<typeof refuse> | null> | null {
  return hub?.typeCommand(pane, harness, text, runs) ?? null;
}
/** A person typed into `pane` through Ovis: a FAP terminal child there becomes theirs, since a person wins over the parent. Returns what hands it back when nothing they sent reached it. */
export function personTypedInto(pane: string): () => void { return hub?.personTyped(pane) ?? (() => {}); }
/** A person closed `pane` in Ovis: an agent's child there is written as their close (AgentToolHub.personClosed). */
export function personClosedPane(pane: string, who: string): void {
  // the pane is closed already: a record that cannot be written costs the record, never the close's answer
  try { hub?.personClosed(pane, who); }
  catch (error) { console.warn(`Agent tools: the close could not be recorded (${error instanceof Error ? error.message : String(error)}).`); }
}
export function forgetLocalRun(pane: string, keep?: string): void { if (hcMachine() === null) hub?.runs.forgetTerminal(pane, keep); }
export async function markLocalAgentLaunch(pane: string, platform: string): Promise<void> {
  if (platform !== "linux" || pane.includes("/") || hcMachine() !== null || capabilities().attach !== "hc") return;
  // The new process may call before launch is confirmed, even for harnesses that never get a token.
  await coreConnection().call("terminal.label", { terminal: pane, labels: { [OVIS_AGENT_LAUNCH_LABEL]: "1" } });
  hub?.runs.forgetPaneRun(pane);
}
/** `builtIn` issues the desktop app's built-in browser launch (server/agent-launch.ts), asked only when it is the agent's choice; null leaves the tool out. */
export function launchHarnessTool(pane: string, kind: string, options: { args?: string[]; platform: string; browsers: unknown; builtIn?: () => BuiltInBrowserLaunch | null }) {
  if (!hub || hcMachine() !== null || !capabilities().acpChildren || options.platform === "win32") return null;
  const extension = Object.hasOwn(EXTENSION_AGENTS, kind) ? EXTENSION_AGENTS[kind] : null;
  if (!(extension || takesMcpArgs(kind)) || hub.setting.level === "off") return null;
  const r = hub.runs.reserve(0, kind);
  try {
    const relay = hub.command(r.tokenFile);
    const tools = [{ name: relay.name, command: relay.command, args: relay.args }];
    const browser = isBrowserToolAgent(kind) ? browserToolChoices(options.browsers)[kind] : undefined;
    // the built-in browser comes through this door's own browser calls; its grant is issued for the agent's environment
    if (browser === BUILT_IN_BROWSER_TOOL) options.builtIn?.();
    else if (browser !== undefined && browser !== "none" && !npxFound()) console.warn(`browser tool: not added to ${kind}: it is started with npx, which neither this server nor its terminals find (install Node.js)`);
    else if (browser !== undefined && browser !== "none") {
      const [command, ...rest] = browserToolCommand(browser, options.platform);
      tools.push({ name: BROWSER_TOOL_SERVER, command, args: rest });
    }
    let args: string[];
    if (takesMcpArgs(kind)) {
      let file = "";
      if (kind !== "codex") {
        file = privateFile(hub, `${r.id}.json`);
        writePrivate(file, mcpLaunchConfig(kind, tools));
      }
      args = withBrowserToolArgs(options.args ?? [], mcpLaunchArgs(kind, tools, file));
    } else {
      const file = privateFile(hub, `${r.id}.js`);
      writePrivate(file, extensionSource(tools, extension!));
      args = ["-e", file, ...options.args ?? []];
    }
    r.bind({ self: pane, depth: 0, started_by: null, root: r.id, harness: kind });
    const runs = hub.runs;
    const confirmed = async () => {
      // Lack of proof costs only recovery of this credential after restart.
      const terminal = await coreConnection().call("terminal.get", { terminal: pane }).catch(() => null);
      const pid = terminal?.foreground?.pid;
      if (pid && pid !== terminal?.pid) runs.rememberForeground(r.id, pid);
    };
    return { id: r.id, args, cancel: r.cancel, socket: hub.address, tokenFile: r.tokenFile, confirmed };
  } catch (error) { r.cancel(); throw error; }
}

/**
 * Whether npx, which starts the MCP server of a browser tool's package, is on this server's PATH or the one its
 * terminals get from the login shell (an agent's shell may find Node through nvm when the server does not). Windows
 * finds `npx.cmd` through PATHEXT, as `cmd /c npx` does.
 */
export function npxFound(): boolean {
  // the herdr runtime's terminals take their PATH from herdr, and another machine's from that machine, neither of which
  // this server reads: the tool is given there, as before
  if (capabilities().attach !== "hc" || hcMachine() !== null) return true;
  return [process.env["PATH"], terminalPath()].some((path) => path !== undefined && path !== "" && Bun.which("npx", { PATH: path }) !== null);
}

/**
 * The `ovis-agent` door with the browser calls alone (mcp.ts PaneDoor), for an agent this PC starts with the built-in
 * browser while its agent tools give it no door (they are off): its calls are made as the pane it runs in. Null where
 * this PC has no agent tool socket (Windows, a server on another machine of the core).
 */
export function browserPaneDoor(platform: string): { name: string; command: string; args: string[] } | null {
  // a door whose pane cannot be proved here (Windows, Linux before 6.5) would list calls it can never make
  if (!hub || hcMachine() !== null || !paneProofOffered(platform)) return null;
  const [command, ...args] = projectSafeCommand("agent-mcp");
  return command ? { name: "ovis-agent", command, args: [...args, "--socket", hub.address, "--pane"] } : null;
}

/**
 * The arguments that give an agent of a launch extension the built-in browser alone, for a launch without the agent tools
 * (they are off): its own extension with the browser door, written at `file`; where this PC has no agent tool socket,
 * Playwright MCP on the browser's endpoint, while npx is there to start it. Null for an agent that takes no extension.
 */
export function browserExtension(kind: string, file: string, builtIn: BuiltInBrowserLaunch, platform: string): string[] | null {
  const fields = Object.hasOwn(EXTENSION_AGENTS, kind) ? EXTENSION_AGENTS[kind]! : null;
  if (fields === null) return null;
  const door = browserPaneDoor(platform);
  const playwright = door === null && npxFound()
    ? (([command, ...args]) => ({ name: BROWSER_TOOL_SERVER, command, args }))(browserToolCommand(BUILT_IN_BROWSER_TOOL, platform, builtIn)) : null;
  const server = door ?? playwright;
  if (server === null) return null;
  privateDir(dirname(file));
  writePrivate(file, extensionSource([server], fields));
  return ["-e", file];
}

function privateFile(current: AgentToolHub, name: string): string {
  const dir = join(current.runs.dir, "mcp");
  privateDir(dir);
  return join(dir, name);
}

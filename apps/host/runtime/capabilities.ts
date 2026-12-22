import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import { knownStatus } from "../../../packages/protocol/agent-status.ts";
import type { HerdrCoreLayout, HerdrIdentity } from "../../../packages/protocol/machines.ts";
import { HC_UPDATE_REQUIRED, supportedHcVersion } from "../../../packages/protocol/hc-version.ts";
import { MIN_HERDR_VERSION, supportedHerdrVersion } from "../herdr/version.ts";

export interface RuntimeCapabilities {
  /**
   * The runtime's own name. Read only where the question is which program this is (`herdr update`
   * updates herdr; herdr starts two agent kinds without a manifest), never for what it can do.
   */
  readonly runtime: string;
  /**
   * How a live terminal is attached. `pty-cli`: a PTY runs the runtime's own attach command (herdr's
   * `terminal attach`), which scrolls by itself and lets a second viewer watch the one who holds the
   * pane. `hc`: a stream on the server's hc connection, which needs no PTY host; nothing there
   * scrolls, so the browser keeps the history the attach replays, and every viewer shares the stream,
   * so there is no watching.
   */
  readonly attach: "pty-cli" | "hc";
  /**
   * Who works out what runs in a pane. `detected`: the runtime does, from the pane itself: which
   * agent, its status (a guess the server settles) and its session. `reported`: the runtime passes on
   * only what a program reported about itself, so every status is the program's own word, and what an
   * agent does not report (Letta's status, an omp session on macOS) Ovis reads from the agent's own files.
   */
  readonly agents: "detected" | "reported";
  /**
   * Which processes `pane.process_info` names in front: `job`, every process of the foreground job;
   * `leader`, only its first, so an agent below a launcher, or shown by an attach client, is looked for.
   */
  readonly foreground: "job" | "leader";
  /** how a finish read here reaches the runtime's other clients: `label`, a `herdr.seen` label written on its terminal; null, it does not */
  readonly seen: "label" | null;
  readonly pins: boolean;
  readonly machines: boolean;
  /**
   * Which process hands a new terminal its environment: `server`, the one listening on the runtime's
   * socket; `core`, the core hc reports (the socket is this server's own adapter).
   */
  readonly spawner: "server" | "core";
  /**
   * Whether an agent start can run a launcher Ovis wrote in place of the agent's own command (`agent.start`'s
   * `program`, which the herdr-core adapter types into the pane's shell): how a Codex starts on its own app server
   * (apps/host/approvals/codex.ts). herdr starts only an agent's own command.
   */
  readonly launcher: boolean;
  /**
   * Whether the runtime keeps a single shared TUI focus that close/layout operations can disturb:
   * `true` on herdr (serialized through `focusQueues` in `apps/host/herdr/client.ts`); `false` on
   * herdr-core, which has no shared focus.
   */
  readonly focus: boolean;
}

export const HERDR: RuntimeCapabilities = {
  runtime: "herdr", attach: "pty-cli", agents: "detected", foreground: "job", seen: null, pins: false, machines: false, spawner: "server", launcher: false, focus: true,
};

export const HERDR_CORE: RuntimeCapabilities = {
  runtime: "herdr-core", attach: "hc", agents: "reported", foreground: "leader", seen: "label", pins: true, machines: true, spawner: "core", launcher: true, focus: false,
};

/** Ask the same set of screen readers on detection and on answer. No input authority is inferred. */
export function checksPromptCards(runtime: RuntimeCapabilities, agent: string | null | undefined): boolean {
  return !!agent && (runtime.agents === "reported" || agent === "claude" || agent === "codex");
}

/**
 * Whether a pane's screen is read for a card nothing else reports. Classic herdr already detects most prompts. Supplement
 * just Claude and Codex using detection text from the running program, independent of a viewer's scroll position.
 */
export function readsPromptCards(runtime: RuntimeCapabilities, pane: { readonly agent?: string | null; readonly agent_status: AgentStatus }): boolean {
  const status = knownStatus(pane.agent_status);
  return checksPromptCards(runtime, pane.agent) && (status === "working" || status === "unknown");
}

/** A core can be older than the operations Ovis knows. Require its actual method list. */
export function supportsJobs(runtime: RuntimeCapabilities, methods: readonly string[]): boolean {
  return runtime.spawner === "core" && ["terminal.run", "terminal.get", "terminal.read", "terminal.kill"].every(key => methods.includes(key));
}

let served: RuntimeCapabilities | null = null;

export function capabilities(): RuntimeCapabilities {
  return served ?? HERDR;
}

export function serveRuntime(runtime: RuntimeCapabilities | null): void {
  served = runtime;
}

/**
 * What a ping's `capabilities` say of the runtime, as a PC's identity tells its viewers
 * (packages/protocol/machines.ts HerdrIdentity): herdr-core's name and the layout calls it answers, each one it
 * did not say yes to off. Nothing for herdr's TUI server, which names no runtime and whose
 * workspaces, tabs and splits are its own.
 */
export function runtimeIdentity(said: Record<string, unknown> | undefined): Pick<HerdrIdentity, "runtime" | "layout" | "restore_screen"> {
  if (said?.["runtime"] !== "herdr-core") return {};
  const offered = said["layout"];
  const yes = (call: keyof HerdrCoreLayout): boolean => typeof offered === "object" && offered !== null && (offered as Record<string, unknown>)[call] === true;
  return { runtime: "herdr-core", layout: { rename: yes("rename"), split: yes("split"), move: yes("move"), arrange: yes("arrange"), worktrees: yes("worktrees") }, ...(said["restore_screen"] === true ? { restore_screen: true } : {}) };
}

/** herdr-core speaks the bridge's protocol but has its own version numbers. */
export function runtimeIncompatibility(identity: HerdrIdentity | undefined, purpose: "connect" | "discover" = "connect"): string | null {
  if (!identity || !Number.isInteger(identity.protocol) || identity.protocol < 22) return "herdr protocol 22 or newer is required. Update herdr explicitly.";
  // Discovery only identifies the runtime. An older herdr still proves that a candidate is not the requested core.
  if (purpose === "discover") return null;
  if (identity.runtime === "herdr-core") return supportedHcVersion(identity.version) ? null : HC_UPDATE_REQUIRED;
  return supportedHerdrVersion(identity.version) ? null : `The running herdr must be ${MIN_HERDR_VERSION} or newer. Update herdr and restart it before connecting.`;
}

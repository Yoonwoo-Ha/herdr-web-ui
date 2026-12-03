import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { freeAgentName } from "./agent-name.ts";
import { launchedAgents, STARTUP_MS } from "./launched-agents.ts";
import { isShellAgentKind, shellAgentExecutable, startShellAgent, type ShellAgentLocator } from "./shell-agent.ts";
import { cmdLauncher } from "./approvals/cmd.ts";
import { agentStart, HerdrError, paneGet, sessionSnapshot } from "./herdr/client.ts";
import { requestFault } from "./http.ts";
import { agentStartArgs } from "./claude-settings-file.ts";
import type { ApprovalHub } from "./approvals/hub.ts";
import type { CodexServers } from "./approvals/codex.ts";
import { DSH_EFFORTS, launchArgsFault } from "../shared/launch-rules.ts";
import { BROWSER_CDP_ENV, BROWSER_PANE_ID, BUILT_IN_BROWSER_TOOL, TERMINAL_GRANT, browserToolArgs, browserToolChoices, browserToolConfig, isBrowserToolAgent, mcpLaunchArgs, mcpLaunchConfig, takesMcpArgs, withBrowserToolArgs, type BuiltInBrowserLaunch } from "../shared/browser-tools.ts";
import { hcMachine } from "./herdr-core/runtime.ts";
import { capabilities } from "./runtime/capabilities.ts";
import { userHome } from "./user-home.ts";
import { beginPersonResume, browserExtension, browserPaneDoor, forgetLocalRun, launchHarnessTool, markLocalAgentLaunch, npxFound } from "./agent-tools/launch.ts";
import { storedSessionOfLaunch, type ResumeLock } from "./session-resume.ts";

export type AgentPayload = { kind?: unknown; name?: unknown; args?: unknown };

export function agentFault(agent: AgentPayload | undefined): string | null {
  if (agent === undefined) return null;
  if (typeof agent !== "object" || typeof agent.kind !== "string" || agent.kind.length === 0) return "agent.kind is required";
  if ((agent.name !== undefined && typeof agent.name !== "string")
    || (agent.args !== undefined && (!Array.isArray(agent.args) || !agent.args.every((arg) => typeof arg === "string")))) {
    return "agent.name must be a string and agent.args must be an array of strings";
  }
  // the dialog's model, effort and Codex prompt, checked as the dialog checks them: a client is not trusted to
  return agent.args === undefined ? null : launchArgsFault(agent.kind, agent.args as string[]);
}

/**
 * A dsh-tui launch's arguments without `--effort <level>`, which dsh-tui 0.20.0 has no flag for, and the level they
 * named. Read as launchArgsFault reads them: only before `--` (what follows is passed on as it is), and a level
 * outside DSH_EFFORTS is no level, so nothing the check would refuse is ever saved.
 */
export function dshEffortArgs(args: readonly string[]): { args: string[]; effort: string | undefined } {
  const rest: string[] = [];
  let effort: string | undefined;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (arg === "--") { rest.push(...args.slice(at)); break; }
    let value: string | undefined;
    if (arg === "--effort") value = args[++at] ?? "";
    else if (arg.startsWith("--effort=")) value = arg.slice("--effort=".length);
    else { rest.push(arg); continue; }
    effort = (DSH_EFFORTS as readonly string[]).includes(value) ? value : undefined;
  }
  return { args: rest, effort };
}

/**
 * Starts dsh-tui with its `--effort <level>` saved to `<home>/.dsh-tui/effort.json` instead, the file dsh-tui's own
 * `/effort <id>` writes and its boot reads (lib/types/effortPrefs.js), so the session starts on it and later ones
 * keep it, as after `/effort`; a /settings "default reasoning effort" set in dsh-tui still outranks it there. The
 * file is written just before the command is typed, since dsh-tui reads it as it boots, and put back as it was when
 * the start fails, unless something else wrote it meanwhile (even the same level). One file serves every dsh-tui and
 * none takes a level of its own, so two launches at about the same time may both start on the later level. With no
 * home a chosen level cannot be saved, so dsh-tui is not started.
 */
async function startDshTui(paneId: string, args: string[], options: { locator?: ShellAgentLocator }, home: string): Promise<number | null> {
  const { args: rest, effort } = dshEffortArgs(args);
  if (effort === undefined) return startShellAgent("dsh-tui", paneId, rest, options);
  if (home === "") throw new Error("the effort level could not be saved to ~/.dsh-tui/effort.json: this server has no home folder (HOME is not set)");
  const file = join(home, ".dsh-tui", "effort.json");
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  const written = JSON.stringify({ effort }, null, 2);
  mkdirSync(join(home, ".dsh-tui"), { recursive: true });
  writeFileSync(file, written);
  const same = (stats: Stats, then: Stats): boolean => stats.ino === then.ino && stats.size === then.size && stats.mtimeMs === then.mtimeMs && stats.ctimeMs === then.ctimeMs;
  const ours = statSync(file);
  try {
    return await startShellAgent("dsh-tui", paneId, rest, options);
  } catch (error) {
    try {
      if (existsSync(file) && same(statSync(file), ours) && readFileSync(file, "utf8") === written) {
        if (before === null) rmSync(file);
        else writeFileSync(file, before);
      }
    } catch (restoreError) {
      console.warn(`dsh-tui effort: ${file} could not be put back (${restoreError instanceof Error ? restoreError.message : String(restoreError)})`);
    }
    throw error;
  }
}

type Probe = (kind: string) => Promise<{ version: string | null; executable?: string | null } | null>;
let approvals: { hub: ApprovalHub; probe: Probe; codex: CodexServers | null } | null = null;

/**
 * What an agent this server starts asks its approvals through (server/approvals/hub.ts), and how its installed version
 * is read, which decides whether it gets the hook; and where a Codex gets its own app server (server/approvals/codex.ts).
 */
export function useApprovalHub(hub: ApprovalHub | null, probe: Probe = async () => null, codex: CodexServers | null = null): void {
  approvals = hub === null ? null : { hub, probe, codex };
}

/**
 * The launcher a Codex starts through on its own app server, or undefined for one that starts as before: only where the
 * runtime can run a launcher (herdr-core), on this PC, never on Windows, and for the versions it was measured on.
 */
async function codexLauncher(kind: string, paneId: string, args: string[] | undefined, platform: string): Promise<string | undefined> {
  if (kind !== "codex" || approvals?.codex == null || !capabilities().launcher || hcMachine() !== null || platform === "win32") return undefined;
  return approvals.codex.launch(paneId, args, (await approvals.probe(kind))?.version ?? null) ?? undefined;
}

let aliasOf: (kind: string) => Promise<string | null> = async () => null;

/** Where a kind found only as an alias of the user's interactive shell is read, as the file it names (AgentDetector.aliasTarget). */
export function readAgentAliases(read: (kind: string) => Promise<string | null>): void {
  aliasOf = read;
}


interface BuiltInBrowserHost {
  /**
   * the file the endpoint agents' browsers are driven through writes its port in while it is open: the desktop app's
   * built-in browser's (OVIS_BROWSER_CDP, app/electron/src/browserCdp.ts), or the server's own (server/browser-host/host.ts),
   * which drives the person's own browser when they chose it; null where there is none
   */
  door: () => string | null;
  /** whether the shared Built-in browser setting is on, or the person chose their own browser for agents */
  enabled: () => boolean;
  /** where each launch's token goes (shared/browser-tools.ts BROWSER_TOKENS_DIR) */
  tokensDir: string;
  /** the server's own program and the arguments that run its `browser-cdp` entry */
  command: [string, ...string[]];
}

let browserTools: { read: () => unknown; dir: string; builtIn: BuiltInBrowserHost | null } | null = null;

/**
 * Where the launch reads the shared `agentBrowserTools` setting from, the folder its MCP config files go in, and what
 * the desktop app's built-in browser needs (null: never offered).
 */
export function readBrowserToolSetting(read: () => unknown, dir: string, builtIn: BuiltInBrowserHost | null = null): void {
  browserTools = { read, dir: resolve(dir), builtIn };
}

/** writes `text` at `file` through a new file renamed over it (only the user can read it): a link there is replaced, never written through */
function writeAnew(file: string, text: string): void {
  const staged = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(staged, text, { flag: "wx", mode: 0o600 });
    renameSync(staged, file);
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
}

/** the built-in browser's endpoint while the app has it open, read from the file the app keeps it in */
function doorUrl(host: BuiltInBrowserHost): string | null {
  const door = host.door();
  if (door === null) return null;
  try {
    const port = (JSON.parse(readFileSync(door, "utf8")) as { port?: unknown }).port;
    return typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65_536 ? `http://127.0.0.1:${port}` : null;
  } catch {
    return null;
  }
}

/**
 * A launch's token for the built-in browser, under a key made for it and named for its agent (`<kind>-<random>`,
 * shared/browser-tools.ts BROWSER_TOKENS_DIR): the token file and, beside it, the pane that owns it, written now or, for a
 * pane the start makes itself (an agent's child), by `bind`. A pane moved keeps its key and only that owner changes, so a
 * later pane given the old id never meets this agent's token. The app answers a token only while its file and its pane
 * are there.
 */
type BrowserGrant = BuiltInBrowserLaunch & { key: string; revoke: () => void; bind: (pane: string) => void };

function builtInLaunch(host: BuiltInBrowserHost, kind: string, paneId: string | null): BrowserGrant | null {
  // no endpoint where the app said it would be (the app not up): the agent starts without the tool, and no token is written
  const url = host.enabled() ? doorUrl(host) : null;
  if (url === null || (paneId !== null && !BROWSER_PANE_ID.test(paneId))) return null;
  const key = `${kind}-${randomBytes(16).toString("hex")}`;
  const tokenFile = join(host.tokensDir, `${key}.token`);
  if ([tokenFile, ...host.command].some((part) => part.includes("'"))) return null;
  mkdirSync(host.tokensDir, { recursive: true, mode: 0o700 });
  const revoke = () => dropBuiltInKey(host, key);
  const bind = (pane: string) => {
    if (!BROWSER_PANE_ID.test(pane)) return;
    // the pane's agent started anew: its earlier tokens go
    for (const { key: earlier, pane: owner } of builtInOwners(host.tokensDir)) if (owner === pane && earlier !== key) dropBuiltInKey(host, earlier);
    builtInGrantedAt.set(key, Date.now());
    writeAnew(join(host.tokensDir, `${key}.pane`), pane);
  };
  try {
    builtInGrantedAt.set(key, Date.now());
    writeAnew(tokenFile, randomBytes(32).toString("base64url"));
    if (paneId !== null) bind(paneId);
    return { command: host.command, url, tokenFile, key, revoke, bind };
  } catch (error) {
    revoke();
    throw error;
  }
}

/**
 * When this server issued or moved each key's token, by the clock a snapshot's asking time is read from (Date.now()):
 * a key not here is older than every snapshot this server asked for.
 */
const builtInGrantedAt = new Map<string, number>();
const builtInPending = new Set<string>();

/** While its agent starts, a launch's token is no snapshot's to take back (keepBuiltInBrowserTokens). */
export function holdBuiltInBrowserLaunch(key: string): void {
  builtInPending.add(key);
}

/** Its agent started: a snapshot asked while the start was under way cannot revoke the token, a later one can. */
export function releaseBuiltInBrowserLaunch(key: string): void {
  if (builtInPending.delete(key)) builtInGrantedAt.set(key, Date.now());
}
/** the keys whose agent a snapshot has shown in its pane: past its startup */
const builtInSeen = new Set<string>();

/** each token key with the pane that owns it now */
function builtInOwners(tokensDir: string): { key: string; pane: string }[] {
  let names: string[];
  try {
    names = readdirSync(tokensDir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const key = /^([A-Za-z0-9_-]{1,120})\.pane$/.exec(name)?.[1];
    if (key === undefined) return [];
    try {
      return [{ key, pane: readFileSync(join(tokensDir, name), "utf8").trim() }];
    } catch {
      return [];
    }
  });
}

/** removes a launch's token, its owner and the agent config made for it */
function dropBuiltInKey(host: BuiltInBrowserHost, key: string): void {
  builtInPending.delete(key);
  builtInSeen.delete(key);
  builtInGrantedAt.delete(key);
  for (const name of [`${key}.token`, `${key}.pane`, `${key}.born`]) rmSync(join(host.tokensDir, name), { force: true });
  if (!browserTools) return;
  let configs: string[];
  try {
    configs = readdirSync(browserTools.dir);
  } catch {
    return;
  }
  for (const name of configs) if (name.endsWith(`-${key}.json`) || name.endsWith(`-${key}.js`)) rmSync(join(browserTools.dir, name), { force: true });
}

/**
 * Takes back a pane's token for the built-in browser: its agent's calls stop being answered at once. `agentOnly` (its agent
 * ended, the pane stays) keeps the grant the pane's own processes hold (TERMINAL_GRANT), which goes with the pane.
 */
export function forgetBuiltInBrowserToken(paneId: string, agentOnly = false): void {
  const host = browserTools?.builtIn;
  if (!host) return;
  for (const { key, pane } of builtInOwners(host.tokensDir)) if (pane === paneId && !(agentOnly && key.startsWith(`${TERMINAL_GRANT}-`))) dropBuiltInKey(host, key);
}

/**
 * Takes back the tokens of panes not in a snapshot asked for at `askedAt` with an agent (`paneIds`; one that ended while the
 * server was not running heard no end). A token issued or moved since the snapshot was asked for is newer than it, and
 * kept; so is one issued within an agent's startup (STARTUP_MS) for a pane the snapshot still lists (`listed`) and no
 * snapshot asked after the grant has shown with an agent (`withAgent`): herdr on Windows answers agent.start before it
 * sees the agent, and lists its pane without one for a moment. A grant made for a pane's own processes (TERMINAL_GRANT)
 * is kept while the snapshot lists its pane, agent or none.
 */
export function keepBuiltInBrowserTokens(paneIds: ReadonlySet<string>, askedAt: number, listed: ReadonlySet<string> = new Set(), withAgent: ReadonlySet<string> = new Set()): void {
  const host = browserTools?.builtIn;
  if (!host) return;
  const owners = builtInOwners(host.tokensDir);
  for (const { key, pane } of owners) {
    const at = builtInGrantedAt.get(key);
    if (withAgent.has(pane) && at !== undefined && askedAt > at) builtInSeen.add(key);
    const starting = at !== undefined && !builtInSeen.has(key) && listed.has(pane) && askedAt - at < STARTUP_MS;
    const kept = paneIds.has(pane) || (key.startsWith(`${TERMINAL_GRANT}-`) && listed.has(pane));
    if (!kept && !builtInPending.has(key) && !starting && (at === undefined || at < askedAt)) dropBuiltInKey(host, key);
  }
  // a token with no pane beside it is no launch's (the app answers none): it goes too
  const keys = new Set(owners.map(({ key }) => key));
  try {
    for (const name of readdirSync(host.tokensDir)) {
      const key = /^([A-Za-z0-9_-]{1,120})\.token$/.exec(name)?.[1];
      if (key !== undefined && !keys.has(key) && !builtInGrantedAt.has(key)) rmSync(join(host.tokensDir, name), { force: true });
    }
  } catch {}
}

/** A pane moved (herdr gave it another id): its agent keeps its token, now owned by the new id. */
export function moveBuiltInBrowserToken(from: string, to: string): void {
  const host = browserTools?.builtIn;
  if (!host || !BROWSER_PANE_ID.test(to)) return;
  for (const { key, pane } of builtInOwners(host.tokensDir)) {
    if (pane !== from) continue;
    builtInGrantedAt.set(key, Date.now());
    writeAnew(join(host.tokensDir, `${key}.pane`), to);
  }
}

/**
 * The built-in browser's launch for an agent this PC starts in `paneId` (null: a pane the start makes itself, bound
 * later), with its token issued, when it is that agent's choice; null when it is not, or off or out of reach.
 */
export function builtInBrowserFor(kind: string, paneId: string | null): BrowserGrant | null {
  if (browserTools === null || !isBrowserToolAgent(kind) || browserToolChoices(browserTools.read())[kind] !== BUILT_IN_BROWSER_TOOL) return null;
  const host = browserTools.builtIn;
  // the app's endpoint and the token are this PC's: an agent another machine of the core starts cannot reach them
  const launch = host !== null && hcMachine() === null ? builtInLaunch(host, kind, paneId) : null;
  if (launch === null) console.warn(`browser tool: the built-in browser is not added to ${kind}: it is off, its endpoint is not open, or the agent runs on another machine of the core`);
  return launch;
}

/**
 * The built-in browser's endpoint and token file for an agent started through `agentStart`, typed into its environment
 * as well: not on Windows, where the start cannot carry an environment (herdr-core's adapter types it through
 * `/usr/bin/env`, and refuses it there). The agent's browser tool needs none of it: its MCP server's command line names
 * both (shared/browser-tools.ts browserToolCommand).
 */
export function browserDoorFor(grant: BrowserGrant | null | undefined, platform: string): { browserDoor?: { url: string; tokenFile: string } } {
  return grant && platform !== "win32" ? { browserDoor: { url: grant.url, tokenFile: grant.tokenFile } } : {};
}

/**
 * Why the browser calls (agent-tools/browser-calls.ts) are not offered to an agent of `kind`: the Built-in browser is off,
 * the person chose None as that agent's browser tool, or the browser's endpoint is not open on this PC (no desktop app
 * and no browser of the server's own, a server on another machine of the core); null when they are.
 */
export function browserCallsRefusal(kind: string): "off" | "not_chosen" | "unreachable" | null {
  const host = browserTools?.builtIn;
  if (!browserTools || !host || hcMachine() !== null) return "unreachable";
  if (!host.enabled()) return "off";
  if (isBrowserToolAgent(kind) && browserToolChoices(browserTools.read())[kind] === "none") return "not_chosen";
  return doorUrl(host) === null ? "unreachable" : null;
}

/**
 * The grant the browser calls drive `paneId`'s tabs with: the one its agent already holds (so the calls and a browser
 * tool of its own drive the same tabs), else one issued now, named for `kind`, which follows the pane as a launch's does.
 * `born`, when hc made the pane: a pane's own grant (TERMINAL_GRANT) made for an earlier pane at that address (hc gave
 * it again after a restart) is taken back, never handed on. `agent`, the agent detected in the pane: its choice applies.
 */
export function browserGrantForPane(kind: string, paneId: string, { born, agent }: { born?: number; agent?: string } = {}): { key: string; url: string; token: string } | "off" | "not_chosen" | "unreachable" {
  const refusal = browserCallsRefusal(agent ?? kind);
  if (refusal !== null) return refusal;
  const host = browserTools!.builtIn!, url = doorUrl(host);
  if (url === null || !BROWSER_PANE_ID.test(paneId)) return "unreachable";
  const tokenOf = (key: string): string | null => {
    try {
      const token = readFileSync(join(host.tokensDir, `${key}.token`), "utf8").trim();
      return /^[A-Za-z0-9_-]{32,256}$/.test(token) ? token : null;
    } catch {
      return null;
    }
  };
  const bornOf = (key: string): string | null => {
    try {
      return readFileSync(join(host.tokensDir, `${key}.born`), "utf8").trim();
    } catch {
      return null;
    }
  };
  const own = (key: string) => key.startsWith(`${TERMINAL_GRANT}-`);
  for (const { key, pane } of builtInOwners(host.tokensDir)) {
    if (pane !== paneId) continue;
    // a pane's own process (`born` named) takes its pane's own grant made for this pane, or the grant this server gave
    // the agent it started there (so the two drive the same tabs); a launch's grant from before this server ran may be
    // an earlier pane's at this address, whose close it did not hear
    if (born !== undefined && (own(key) ? bornOf(key) !== String(born) : !builtInGrantedAt.has(key))) {
      if (own(key)) dropBuiltInKey(host, key);
      continue;
    }
    const token = tokenOf(key);
    if (token !== null) return { key, url, token };
  }
  // issued beside the pane's other grants (a launch's keeps its tabs), not in their place as a new launch's is
  const issued = builtInLaunch(host, kind, born === undefined ? paneId : null);
  if (issued === null) return "unreachable";
  try {
    if (born !== undefined) {
      writeAnew(join(host.tokensDir, `${issued.key}.born`), String(born));
      builtInGrantedAt.set(issued.key, Date.now());
      writeAnew(join(host.tokensDir, `${issued.key}.pane`), paneId);
    }
  } catch (error) {
    issued.revoke();
    throw error;
  }
  const token = tokenOf(issued.key);
  return token === null ? "unreachable" : { key: issued.key, url, token };
}

/** a launch's token taken back, with what was made for it */
export function dropBuiltInBrowserLaunch(key: string): void {
  const host = browserTools?.builtIn;
  if (host) dropBuiltInKey(host, key);
}

async function waitForBrowserDoor(kind: string, paneId: string): Promise<void> {
  const tools = browserTools;
  if (tools === null) return;
  const host = tools.builtIn;
  if (!host || host.door() === null || !isBrowserToolAgent(kind) || !BROWSER_PANE_ID.test(paneId) || hcMachine() !== null
    || browserToolChoices(tools.read())[kind] !== BUILT_IN_BROWSER_TOOL) return;
  // Electron watches the preferences once a second. Let it catch up to a just-saved enable,
  // without holding the launch indefinitely when the desktop isn't running.
  const until = performance.now() + 3000;
  while (doorUrl(host) === null && host.enabled() && performance.now() < until) await Bun.sleep(50);
}

/** `args` with the agent's browser tool added, `builtIn` being the built-in browser's launch issued for it when that is its choice */
export function withBrowserTool(kind: string, args: string[] | undefined, platform: string, builtIn?: BrowserGrant | null): string[] | undefined {
  return configureBrowserTool(kind, args, { platform, issue: () => builtIn ?? null });
}

function configureBrowserTool(kind: string, args: string[] | undefined, { platform, issue }: { platform: string; issue: () => BrowserGrant | null }): string[] | undefined {
  if (browserTools === null || !takesMcpArgs(kind)) return args;
  const tool = browserToolChoices(browserTools.read())[kind];
  if (tool === undefined || tool === "none") return args;
  let builtIn: BrowserGrant | undefined;
  // the built-in browser comes as the browser calls of an `ovis-agent` door of its pane (agent-tools/launch.ts); where
  // this PC has no agent tool socket (Windows, the herdr runtime) Playwright MCP stays its way in, which needs npx
  const door = tool === BUILT_IN_BROWSER_TOOL ? browserPaneDoor(platform) : null;
  if (door === null && !npxFound()) {
    console.warn(`browser tool: not added to ${kind}: it is started with npx, which this PC does not have (install Node.js)`);
    return args;
  }
  if (tool === BUILT_IN_BROWSER_TOOL) {
    const launch = issue();
    if (launch === null) return args;
    builtIn = launch;
  }
  let file = "";
  if (kind !== "codex") {
    if (hcMachine() !== null) {
      console.warn(`browser tool: not added to ${kind}, which starts on another machine than this PC's config file`);
      return args;
    }
    file = join(browserTools.dir, builtIn === undefined ? `${kind}-${tool}.json` : `${kind}-${tool}-${builtIn.key}.json`);
    const config = door !== null ? mcpLaunchConfig(kind, [door]) : browserToolConfig(kind, tool, platform, builtIn);
    if (!existsSync(file) || readFileSync(file, "utf8") !== config) {
      mkdirSync(browserTools.dir, { recursive: true, mode: 0o700 });
      // a new file renamed over the old one: a link left at that name is replaced, never written through
      const staged = `${file}.${randomUUID()}.tmp`;
      try {
        writeFileSync(staged, config, { flag: "wx", mode: 0o600 });
        renameSync(staged, file);
      } catch (error) {
        rmSync(staged, { force: true });
        throw error;
      }
    }
  }
  return withBrowserToolArgs(args ?? [], door !== null ? mcpLaunchArgs(kind, [door], file) : browserToolArgs(kind, tool, platform, file, builtIn));
}

export async function agentLaunch(paneId: string, agent: AgentPayload, launched?: (pid: number) => void, locator?: ShellAgentLocator, options: { platform?: string; settingsDir?: string; home?: string; resumeLock?: ResumeLock } = {}): Promise<{ agent_started: true } | { agent_started: false; error: { code: string; message: string } }> {
  let program: string | undefined;
  let tool: ReturnType<typeof launchHarnessTool> = null;
  let resumeLock: ResumeLock | undefined;
  const browserLaunch: { grant?: BrowserGrant } = {};
  try {
    const kind = agent.kind as string;
    const plain = agent.args as string[] | undefined;
    const shell = isShellAgentKind(kind);
    const coreCmd = kind === "cmd" && capabilities().launcher;
    // another machine of the core: its path would be this PC's, and its start is never seen there (no pids)
    if (shell && hcMachine() !== null) return { agent_started: false, error: { code: "other_machine", message: `${kind} starts only on the PC that runs Ovis` } };
    const session = storedSessionOfLaunch(kind, plain ?? []);
    const resume = session && !options.resumeLock?.matches(kind, session) ? await beginPersonResume(kind, session, sessionSnapshot) : null;
    if (resume && "error" in resume) return resume;
    resumeLock = resume?.lock;
    const coreCmdProgram = !coreCmd ? null
      : locator === undefined ? shellAgentExecutable(kind, options.platform) : await locator.executable(kind);
    if (coreCmd && coreCmdProgram === null) return { agent_started: false, error: { code: "agent_start_failed", message: `${kind} is not on this server's PATH or its login shell's` } };
    // an agent another machine of the core starts could not reach this PC's hub
    // a Claude's status line is the one its project's settings set, above the user's (server/approvals/claude.ts)
    const paneCwd = (): Promise<string | null> => kind === "claude" ? paneGet(paneId).then((pane) => pane.cwd ?? null, () => null) : Promise.resolve(null);
    let args = plain;
    if (approvals !== null && approvals.hub.handles(kind) && hcMachine() === null) {
      const probe = await approvals.probe(kind);
      const cmdPath = capabilities().launcher && (options.platform ?? process.platform) !== "win32" ? probe?.executable : null;
      args = approvals.hub.launchArgs(kind, paneId, plain, kind !== "cmd" || cmdPath ? probe?.version ?? null : null, await paneCwd());
      if (kind === "cmd" && cmdPath && args?.[0] === "--mod" && args[1] && args.length === (plain?.length ?? 0) + 2) {
        program = cmdLauncher(args[1], cmdPath, plain ?? []);
      }
    }
    await markLocalAgentLaunch(paneId, options.platform ?? process.platform);
    if (shell && !coreCmd) {
      const shellOptions = locator ? { locator } : {};
      const platform = options.platform ?? process.platform;
      // OmO is given the built-in browser this way, by its launch extension and its environment
      await waitForBrowserDoor(kind, paneId);
      const builtIn = builtInBrowserFor(kind, paneId);
      if (builtIn !== null) {
        browserLaunch.grant = builtIn;
        holdBuiltInBrowserLaunch(builtIn.key);
      }
      tool = kind === "dsh-tui" ? null : launchHarnessTool(paneId, kind, { args, platform, browsers: browserTools?.read(), builtIn: () => builtIn });
      // with the agent tools off there is no launch extension to carry it: one of its own does
      const browserArgs = tool === null && builtIn && browserTools ? browserExtension(kind, join(browserTools.dir, `${kind}-${BUILT_IN_BROWSER_TOOL}-${builtIn.key}.js`), builtIn, platform) : null;
      if (browserArgs !== null) args = [...browserArgs, ...args ?? []];
      const env = {
        ...(tool ? { OVIS_AGENT_SOCKET: tool.socket, OVIS_AGENT_TOKEN_FILE: tool.tokenFile } : {}),
        ...(builtIn ? { [BROWSER_CDP_ENV.url]: builtIn.url, [BROWSER_CDP_ENV.tokenFile]: builtIn.tokenFile } : {}),
      };
      const pid = kind === "dsh-tui" && args !== undefined
        ? await startDshTui(paneId, args, shellOptions, options.home ?? userHome())
        : await startShellAgent(kind, paneId, tool?.args ?? args, Object.keys(env).length > 0 ? { ...shellOptions, env } : shellOptions);
      if (pid !== null) launched?.(pid);
      await tool?.confirmed();
    }
    else {
      const given = typeof agent.name === "string" && agent.name.length > 0 ? agent.name : null;
      // on Windows a Claude Code's inline JSON --settings goes as a file's path (server/claude-settings-file.ts)
      const platform = options.platform ?? process.platform;
      await waitForBrowserDoor(kind, paneId);
      const issue = () => {
        const grant = builtInBrowserFor(kind, paneId);
        if (grant !== null) {
          browserLaunch.grant = grant;
          holdBuiltInBrowserLaunch(grant.key);
        }
        return grant;
      };
      tool = launchHarnessTool(paneId, kind, { args, platform, browsers: browserTools?.read(), builtIn: issue });
      const launchArgs = tool?.args ?? configureBrowserTool(kind, args, { platform, issue });
      const startArgs = launchArgs === undefined ? undefined : agentStartArgs(kind, launchArgs, { platform: options.platform, dir: options.settingsDir });
      // an agent only an alias names (#3727) starts by that file where the start line quotes the name, which no shell
      // expands as an alias; herdr types the name as it is. Without the Codex launcher, which starts `codex` by name.
      const aliased = program === undefined && coreCmdProgram === null && capabilities().launcher && hcMachine() === null ? await aliasOf(kind) : null;
      if (aliased === null) program ??= await codexLauncher(kind, paneId, startArgs, options.platform ?? process.platform);
      // a Command Code started with the Ovis mod runs through its launcher (cmdLauncher) above
      const executable = program ?? coreCmdProgram ?? undefined;
      // herdr refuses a name another agent holds. Two creations at once can pick the same
      // free one: the refused one picks again. It also refuses a pane whose shell is not up
      // yet (`agent_pane_busy`, herdr 0.9.3), which a pane made a moment ago can be.
      const shellDeadline = Date.now() + 10_000;
      for (let attempt = 1; ; ) {
        try {
          await agentStart({
            name: given ?? freeAgentName(kind, (await sessionSnapshot()).agents.map((running) => running.name)),
            kind,
            paneId,
            ...(startArgs === undefined ? {} : { args: startArgs }),
            ...(executable === undefined ? {} : { program: executable }),
            ...(aliased === null ? {} : { agentProgram: aliased }),
            ...(tool ? { toolDoor: { socket: tool.socket, tokenFile: tool.tokenFile } } : {}),
            ...browserDoorFor(browserLaunch.grant, platform),
            timeoutMs: 60_000,
          });
          await tool?.confirmed();
          break;
        } catch (error) {
          if (!(error instanceof HerdrError)) throw error;
          if (error.code === "agent_pane_busy" && Date.now() < shellDeadline) {
            await Bun.sleep(100);
            continue;
          }
          if (given !== null || attempt === 3 || error.code !== "agent_name_taken") throw error;
          attempt += 1;
        }
      }
    }
    forgetLocalRun(paneId, tool?.id);
    launchedAgents.launched(paneId, kind);
    if (browserLaunch.grant) releaseBuiltInBrowserLaunch(browserLaunch.grant.key);
    return { agent_started: true };
  } catch (error) {
    browserLaunch.grant?.revoke();
    // a launcher that never ran: its folder goes, and Ovis stops waiting for its server
    tool?.cancel();
    if (program !== undefined && agent.kind === "codex") approvals?.codex?.abandon(paneId, program);
    if (program !== undefined && agent.kind === "cmd") approvals?.hub.forget(paneId);
    return {
      agent_started: false,
      error: requestFault(error, "agent_start_failed"),
    };
  } finally {
    resumeLock?.[Symbol.dispose]();
  }
}

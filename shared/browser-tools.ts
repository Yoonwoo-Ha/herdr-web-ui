/**
 * An external browser tool an agent Ovis starts may be given (Settings → Browser → Browser tool): an MCP server the agent
 * runs itself, pinned to one version, whose browser keeps its profile only for the session (`--isolated`), so
 * none of the user's sign-ins goes with it. Ovis neither sees nor limits that browser.
 *
 * Only agents that take an MCP server on their command line are offered one: the server adds it to the launch
 * (server/agent-launch.ts) and never writes the agent's own settings. Checked 2026-11-21 with each CLI's
 * `--help` and a start in an empty HOME: Claude Code 2.1.326 (`--mcp-config <file>`), Codex 0.169.0
 * (`-c mcp_servers.<name>.…`), GitHub Copilot CLI 1.0.109 (`--additional-mcp-config @<file>`). Left out: agents
 * whose `mcp` commands write their own settings files (grok, agy, droid, letta, OpenCode), and Gajae Code, whose
 * `--mcp-config` waits at most 1.75 s for a server to connect, less than an `npx` start takes.
 */
export const BROWSER_TOOLS = {
  "chrome-devtools": { name: "Chrome DevTools MCP", package: "chrome-devtools-mcp", version: "1.13.0" },
  playwright: { name: "Playwright MCP", package: "@playwright/mcp", version: "0.0.86" },
} as const;
/**
 * The desktop app's own built-in browser: the agent's browser tool drives tabs of its own there, through a Chrome
 * DevTools Protocol endpoint of this PC (127.0.0.1) the app answers with that launch's tabs only, by the launch's token
 * (app/electron/src/browserCdp.ts). The agent drives it with the browser calls of its `ovis-agent` door
 * (server/agent-tools/browser-calls.ts), which Ovis serves over that endpoint itself; only where this PC has no agent
 * tool socket (Windows, the herdr runtime) does it get Playwright MCP pointed at it instead, through npx and the
 * server's `browser-cdp` entry (server/browser-cdp.ts), which reads the token from its file so it is never on a command
 * line or typed into the pane. Where Ovis types its start, BROWSER_CDP_ENV for a browser tool of its own. Offered only
 * where the app or the server runs the browser and its Built-in browser setting is on; Ovis's block list applies.
 */
export const BUILT_IN_BROWSER_TOOL = "ovis";
/** what the launch of an agent given the built-in browser needs from this PC's server */
export interface BuiltInBrowserLaunch {
  /** the server's own program and the arguments that run its `browser-cdp` entry */
  command: [string, ...string[]];
  /** the app's endpoint without the token: `http://127.0.0.1:<port>` */
  url: string;
  tokenFile: string;
}
/** what an agent given the built-in browser finds in its environment: the endpoint, and the file its token (a Bearer token) is in */
export const BROWSER_CDP_ENV = { url: "OVIS_BROWSER_CDP_URL", tokenFile: "OVIS_BROWSER_TOKEN_FILE" } as const;
/** where the server keeps each launch's token, in its state folder: `<key>.token`, and beside it `<key>.pane`, the pane that owns it now */
export const BROWSER_TOKENS_DIR = "browser-tokens";
export const BROWSER_TOKEN_FILE = /^([A-Za-z0-9_-]{1,120})\.token$/;
export const BROWSER_OWNER_FILE = /^([A-Za-z0-9_-]{1,120})\.pane$/;
/** what a `<key>.pane` holds: a pane id, as herdr (`w2:p1`) and herdr-core (`t1`) name them */
export const BROWSER_PANE_ID = /^[A-Za-z0-9_:-]{1,120}$/;

export type BrowserToolId = keyof typeof BROWSER_TOOLS | typeof BUILT_IN_BROWSER_TOOL;
export const BROWSER_TOOL_IDS = [...Object.keys(BROWSER_TOOLS), BUILT_IN_BROWSER_TOOL] as BrowserToolId[];

/**
 * The agents offered a browser tool. OmO takes no MCP server on its command line: it is offered the built-in browser
 * alone, which reaches it through its launch's extension (server/agent-tools/launch.ts) and its environment.
 */
export const BROWSER_TOOL_AGENTS = ["claude", "codex", "copilot", "omo"] as const;
export type BrowserToolAgent = (typeof BROWSER_TOOL_AGENTS)[number];
export type McpArgsAgent = Exclude<BrowserToolAgent, "omo">;
export type BrowserToolChoice = BrowserToolId | "none";
/** An absent agent can receive a default; an explicit "none" cannot. */
export type BrowserToolChoices = Partial<Record<BrowserToolAgent, BrowserToolChoice>>;

/**
 * the agent a grant is named for when a process in a pane hc started calls the browser itself (server/agent-tools/hub.ts
 * paneBrowse): its grant lasts as long as its pane, as no agent may be running there to end it
 */
export const TERMINAL_GRANT = "terminal";

/** the name the tool's MCP server has in the agent, so the user's own servers of the same tool keep theirs */
export const BROWSER_TOOL_SERVER = "ovis-browser";

export const isBrowserToolAgent = (kind: string): kind is BrowserToolAgent => (BROWSER_TOOL_AGENTS as readonly string[]).includes(kind);
export const takesMcpArgs = (kind: string): kind is McpArgsAgent => isBrowserToolAgent(kind) && kind !== "omo";
export const browserToolsFor = (agent: BrowserToolAgent): BrowserToolId[] => takesMcpArgs(agent) ? BROWSER_TOOL_IDS : [BUILT_IN_BROWSER_TOOL];

/** the choices kept from a stored value: None or a tool offered to an agent that takes one */
export function browserToolChoices(value: unknown): BrowserToolChoices {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const choices: BrowserToolChoices = {};
  for (const agent of BROWSER_TOOL_AGENTS) {
    const tool = (value as Record<string, unknown>)[agent];
    if (tool === "none" || (browserToolsFor(agent) as unknown[]).includes(tool)) choices[agent] = tool as BrowserToolChoice;
  }
  return choices;
}

/** an npx package's start; on Windows `npx` is a batch file, which an agent starts only through cmd */
function npx(name: string, version: string, platform: string, ...args: string[]): [string, ...string[]] {
  const run: [string, ...string[]] = ["npx", "-y", `${name}@${version}`, ...args];
  return platform === "win32" ? ["cmd", "/c", ...run] : run;
}

/**
 * The choices once the built-in browser is turned on: an agent with no browser tool yet gets the built-in browser, so a new
 * one started from Ovis browses where the person watches; a tool chosen before is kept. Unchanged where agents have no way
 * into the built-in browser (`offered` false: the desktop app on Windows, or neither the app nor a browser of the server's own).
 */
export function withBuiltInBrowserTool(choices: BrowserToolChoices, offered: boolean): BrowserToolChoices {
  if (!offered) return choices;
  const chosen: BrowserToolChoices = { ...choices };
  for (const agent of BROWSER_TOOL_AGENTS) chosen[agent] ??= BUILT_IN_BROWSER_TOOL;
  return chosen;
}

/**
 * The command the agent runs for the tool. The built-in browser's, where this PC has no agent tool socket, is Playwright MCP without a profile of its own (it
 * drives the app's agent tabs), started by the server's `browser-cdp` entry, given this launch's endpoint and token file by `builtIn`.
 */
export function browserToolCommand(tool: BrowserToolId, platform: string, builtIn?: BuiltInBrowserLaunch): [string, ...string[]] {
  if (tool === BUILT_IN_BROWSER_TOOL) {
    const playwright = npx(BROWSER_TOOLS.playwright.package, BROWSER_TOOLS.playwright.version, platform);
    return builtIn === undefined ? ["ovis-server", "browser-cdp", "--", ...playwright] : [...builtIn.command, "--endpoint", builtIn.url, "--token-file", builtIn.tokenFile, "--", ...playwright];
  }
  const { package: name, version } = BROWSER_TOOLS[tool];
  return npx(name, version, platform, "--isolated");
}

/** The MCP config file Claude Code or Copilot reads the tool from; Codex takes it as `-c` settings instead. */
export function browserToolConfig(agent: Exclude<McpArgsAgent, "codex">, tool: BrowserToolId, platform: string, builtIn?: BuiltInBrowserLaunch): string {
  const [command, ...args] = browserToolCommand(tool, platform, builtIn);
  return mcpLaunchConfig(agent, [{ name: BROWSER_TOOL_SERVER, command, args }]);
}

interface LaunchServer { readonly name: string; readonly command: string; readonly args: readonly string[] }
export function mcpLaunchConfig(agent: Exclude<McpArgsAgent, "codex">, servers: readonly LaunchServer[]): string {
  return `${JSON.stringify({ mcpServers: Object.fromEntries(servers.map(({ name, command, args }) => [name,
    agent === "claude" ? { type: "stdio", command, args } : { type: "local", command, args, tools: ["*"] }])) }, null, 2)}\n`;
}
/** Preserve the literal form for PowerShell; a path containing a quote needs TOML's escaped form. */
const literal = (text: string): string => /['\u0000-\u001f\u007f]/.test(text) ? JSON.stringify(text) : `'${text}'`;

export function mcpLaunchArgs(agent: McpArgsAgent, servers: readonly LaunchServer[], file: string): string[] {
  if (agent === "claude") return ["--mcp-config", file];
  if (agent === "copilot") return ["--additional-mcp-config", `@${file}`];
  return servers.flatMap(({name, command, args}) => [
    "-c", `mcp_servers.${name}.command=${literal(command)}`, "-c", `mcp_servers.${name}.args=[${args.map(literal).join(",")}]`,
  ]);
}

/** The arguments that give the agent the tool, `file` being where its browserToolConfig was written (unused for Codex). */
export function browserToolArgs(agent: McpArgsAgent, tool: BrowserToolId, platform: string, file: string, builtIn?: BuiltInBrowserLaunch): string[] {
  const [command, ...args] = browserToolCommand(tool, platform, builtIn);
  return mcpLaunchArgs(agent, [{ name: BROWSER_TOOL_SERVER, command, args }], file);
}

/** `args` with the tool's arguments put before a `--` that ends the options (Codex's prompt follows it), else at the end */
export function withBrowserToolArgs(args: readonly string[], added: readonly string[]): string[] {
  const end = args.indexOf("--");
  return end < 0 ? [...args, ...added] : [...args.slice(0, end), ...added, ...args.slice(end)];
}

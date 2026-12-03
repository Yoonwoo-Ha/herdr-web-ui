import { afterEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { grantedPanes, tokenOwner } from "../shared/browser-cdp-door.ts";
import * as herdr from "./herdr/client.ts";
import { HERDR_CORE, serveRuntime } from "./runtime/capabilities.ts";
import * as shellAgent from "./shell-agent.ts";
import { agentLaunch, browserGrantForPane, builtInBrowserFor, dropBuiltInBrowserLaunch, forgetBuiltInBrowserToken, keepBuiltInBrowserTokens, moveBuiltInBrowserToken, readBrowserToolSetting, withBrowserTool } from "./agent-launch.ts";
import * as discovery from "./herdr-core/discovery.ts";
import * as terminalEnv from "./herdr-core/terminal-env.ts";
import { HcConnection } from "./herdr-core/connection.ts";
import * as adapter from "./herdr-core/adapter.ts";
import { coreDestination } from "./runtime-move-service.ts";
import { STARTUP_MS } from "./launched-agents.ts";

const dirs: string[] = [];
afterEach(() => {
  setSystemTime();
  readBrowserToolSetting(() => undefined, tmpdir(), null);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENDPOINT = "http://127.0.0.1:4321";
const PLAYWRIGHT = ["npx", "-y", "@playwright/mcp@0.0.86"];

function host(enabled: boolean, doorAt: string | null | "missing" = "made") {
  const dir = mkdtempSync(join(tmpdir(), "ovis-builtin-tool-"));
  dirs.push(dir);
  // the app's endpoint file where the app would have written it while its endpoint is open
  const door = doorAt === null ? null : join(dir, "cdp.json");
  if (doorAt === "made") writeFileSync(join(dir, "cdp.json"), JSON.stringify({ port: 4321 }));
  const tokensDir = join(dir, "browser-tokens");
  readBrowserToolSetting(() => ({ claude: "ovis", codex: "ovis", omo: "ovis" }), join(dir, "browser tools"), { door: () => door, enabled: () => enabled, tokensDir, command: ["/opt/ovis/ovis-server", "browser-cdp"] });
  return { dir, tokensDir };
}

/** the launch's arguments when Ovis starts `kind` in `pane`, its built-in browser issued as agentLaunch issues it */
const give = (kind: string, args: string[] | undefined, pane: string) => withBrowserTool(kind, args, "linux", builtInBrowserFor(kind, pane));

/** the token file an agent was given, read from its MCP config */
function tokenOf(args: string[]): string {
  const config = JSON.parse(readFileSync(args[args.indexOf("--mcp-config") + 1]!, "utf8"));
  const given: string[] = config.mcpServers["ovis-browser"].args;
  return given[given.indexOf("--token-file") + 1]!;
}

/** the pane that owns a token now */
const ownerOf = (token: string) => readFileSync(token.replace(/\.token$/, ".pane"), "utf8");

describe("the built-in browser as an agent's browser tool", () => {
  it("gives a pane's agent Playwright MCP on the app's endpoint with its own token file, and takes the token back when the pane goes", () => {
    const { dir, tokensDir } = host(true);
    const args = give("claude", ["--model", "opus"], "p7")!;
    expect(args.slice(0, 3)).toEqual(["--model", "opus", "--mcp-config"]);
    const token = tokenOf(args);
    expect(token.startsWith(tokensDir)).toBe(true);
    expect(args[3]).toBe(join(dir, "browser tools", `claude-ovis-${token.slice(tokensDir.length + 1, -".token".length)}.json`));
    const config = JSON.parse(readFileSync(args[3]!, "utf8"));
    expect(config.mcpServers["ovis-browser"]).toEqual({ type: "stdio", command: "/opt/ovis/ovis-server", args: ["browser-cdp", "--endpoint", ENDPOINT, "--token-file", token, "--", ...PLAYWRIGHT] });
    // the token itself is in no argument: those are typed into the pane
    expect(JSON.stringify(config)).not.toContain(readFileSync(token, "utf8"));
    expect(token.slice(tokensDir.length + 1)).toMatch(/^claude-[0-9a-f]{32}\.token$/);
    if (process.platform !== "win32") expect(statSync(token).mode & 0o777).toBe(0o600);
    expect(readFileSync(token, "utf8")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(ownerOf(token)).toBe("p7");
    // started anew: a new key, and the old token and its config are gone
    const again = give("claude", [], "p7")!;
    expect(tokenOf(again)).not.toBe(token);
    expect(existsSync(token)).toBe(false);
    expect(existsSync(args[3]!)).toBe(false);
    const againToken = tokenOf(again);
    forgetBuiltInBrowserToken("p7");
    expect(existsSync(againToken)).toBe(false);
    expect(existsSync(again[again.indexOf("--mcp-config") + 1]!)).toBe(false);
  });

  it("leaves out a tool npx would start where this PC has no npx, rather than giving the agent one that cannot start", () => {
    host(true);
    const path = process.env["PATH"];
    process.env["PATH"] = mkdtempSync(join(tmpdir(), "no-npx-"));
    dirs.push(process.env["PATH"]);
    serveRuntime(HERDR_CORE);
    try {
      expect(give("claude", ["--model", "opus"], "p9")).toEqual(["--model", "opus"]);
      expect(withBrowserTool("codex", [], "linux")).toEqual([]);
      // on the herdr runtime, whose terminals' PATH this server does not read, the tool is still given
      serveRuntime(null);
      expect(give("codex", [], "p10")?.[0]).toBe("-c");
    } finally { process.env["PATH"] = path; serveRuntime(null); }
  });

  it("passes Codex the same as -c settings", () => {
    const { tokensDir } = host(true);
    const args = give("codex", ["--", "do it"], "p8")!;
    expect(args[0]).toBe("-c");
    expect(args[1]).toBe("mcp_servers.ovis-browser.command='/opt/ovis/ovis-server'");
    expect(args[3]).toMatch(new RegExp(`^mcp_servers\\.ovis-browser\\.args=\\['browser-cdp','--endpoint','${ENDPOINT}','--token-file','${tokensDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/codex-[0-9a-f]{32}\\.token','--','npx','-y','@playwright/mcp@0\\.0\\.86'\\]$`));
    expect(args.slice(4)).toEqual(["--", "do it"]);
  });

  it("adds nothing while the setting is off, outside the desktop app, or for a pane id that is not one", () => {
    // each host's own token folder stays unmade: nothing was issued there, nor next to it
    const off = host(false);
    expect(give("claude", ["--x"], "p1")).toEqual(["--x"]);
    const outside = host(true, null);
    expect(give("claude", ["--x"], "p1")).toEqual(["--x"]);
    const odd = host(true);
    expect(give("claude", ["--x"], "../p1")).toEqual(["--x"]);
    for (const { dir, tokensDir } of [off, outside, odd]) {
      expect(existsSync(tokensDir)).toBe(false);
      expect(readdirSync(dir).filter((name) => name !== "cdp.json")).toEqual([]);
    }
  });

  it("starts the agent without the tool, and writes no token, when the app's endpoint is not open", () => {
    const { tokensDir } = host(true, "missing");
    expect(give("claude", ["--model", "opus"], "p9")).toEqual(["--model", "opus"]);
    expect(existsSync(tokensDir)).toBe(false);
  });

  it("gives the first launch the browser tool when the desktop opens its endpoint just after enable", async () => {
    const { dir, tokensDir } = host(true, "missing");
    const door = join(dir, "cdp.json");
    let opening = false;
    readBrowserToolSetting(() => ({ claude: "ovis" }), join(dir, "browser tools"), {
      door: () => door, tokensDir, command: ["/opt/ovis/ovis-server", "browser-cdp"],
      enabled: () => {
        if (!opening) {
          opening = true;
          queueMicrotask(() => writeFileSync(door, JSON.stringify({ port: 4321 })));
        }
        return true;
      },
    });
    const start = spyOn(herdr, "agentStart").mockResolvedValue(undefined);
    try {
      const result = await agentLaunch("p9", { kind: "claude", name: "claude-p9", args: [] }, undefined, undefined, { platform: "linux" });
      expect(result.agent_started).toBe(true);
      const args = start.mock.calls[0]?.[0].args ?? [];
      expect(args).toContain("--mcp-config");
      expect(existsSync(tokenOf(args))).toBe(true);
    } finally {
      start.mockRestore();
    }
  });

  it("takes back the tokens of panes a snapshot no longer lists, but not one issued or moved after it was asked for", () => {
    const { tokensDir } = host(true);
    setSystemTime(new Date(1_000));
    const kept = tokenOf(give("claude", [], "kept")!);
    const gone = tokenOf(give("claude", [], "gone")!);
    const moving = tokenOf(give("claude", [], "moving")!);
    writeFileSync(join(tokensDir, "nobody.token"), "x".repeat(43));
    setSystemTime(new Date(2_000));
    const askedAt = Date.now();
    // in the same millisecond as the asking, and later: newer than the snapshot
    const late = tokenOf(give("claude", [], "late")!);
    moveBuiltInBrowserToken("moving", "moved");
    keepBuiltInBrowserTokens(new Set(["kept"]), askedAt);
    expect([existsSync(kept), existsSync(gone), existsSync(late), existsSync(moving), existsSync(join(tokensDir, "nobody.token"))]).toEqual([true, false, true, true, false]);
  });

  it("keeps a just-started agent's token through a snapshot that lists its pane before herdr sees the agent, until its startup is over", () => {
    host(true);
    setSystemTime(new Date(1_000));
    const starting = tokenOf(give("claude", [], "w7:p1")!);
    const closed = tokenOf(give("claude", [], "w8:p1")!);
    // herdr on Windows: agent.start answered, the pane listed with no agent yet, and w8:p1 gone
    keepBuiltInBrowserTokens(new Set(), 3_000, new Set(["w7:p1"]));
    expect([existsSync(starting), existsSync(closed)]).toEqual([true, false]);
    keepBuiltInBrowserTokens(new Set(), 1_000 + STARTUP_MS, new Set(["w7:p1"]));
    expect(existsSync(starting)).toBe(false);
    // one whose agent a snapshot has shown, and the next no longer: it left, startup or not
    const left = tokenOf(give("claude", [], "w9:p1")!);
    keepBuiltInBrowserTokens(new Set(["w9:p1"]), 2_000, new Set(["w9:p1"]), new Set(["w9:p1"]));
    keepBuiltInBrowserTokens(new Set(), 3_000, new Set(["w9:p1"]));
    expect(existsSync(left)).toBe(false);
    // a snapshot asked before the grant showed an earlier agent there, which proves nothing of this one
    const fresh = tokenOf(give("claude", [], "w10:p1")!);
    keepBuiltInBrowserTokens(new Set(["w10:p1"]), 500, new Set(["w10:p1"]), new Set(["w10:p1"]));
    keepBuiltInBrowserTokens(new Set(), 3_000, new Set(["w10:p1"]));
    expect(existsSync(fresh)).toBe(true);
  });

  it("takes back, after a restart, the tokens of panes that ended meanwhile", () => {
    const { tokensDir } = host(true);
    // left by the server before this one, which this one never issued: older than its first snapshot
    mkdirSync(tokensDir, { recursive: true });
    for (const [key, pane] of [["k-ended", "ended"], ["k-live", "live"]] as const) {
      writeFileSync(join(tokensDir, `${key}.token`), "x".repeat(43));
      writeFileSync(join(tokensDir, `${key}.pane`), pane);
    }
    keepBuiltInBrowserTokens(new Set(["live"]), Date.now());
    expect([existsSync(join(tokensDir, "k-ended.token")), existsSync(join(tokensDir, "k-ended.pane")), existsSync(join(tokensDir, "k-live.token"))]).toEqual([false, false, true]);
  });

  it("gives an agent in a herdr pane (`w2:p1`) the tool, answered by the app for that pane, and keeps it when the pane moves", () => {
    const { tokensDir } = host(true);
    const token = tokenOf(give("claude", [], "w2:p1")!);
    expect(ownerOf(token)).toBe("w2:p1");
    expect(tokenOwner(tokensDir, readFileSync(token, "utf8"))).toEqual({ grant: basename(token, ".token"), pane: "w2:p1" });
    expect(grantedPanes(tokensDir)).toEqual([{ pane: "w2:p1", kind: "claude" }]);
    moveBuiltInBrowserToken("w2:p1", "w3:p1");
    expect(ownerOf(token)).toBe("w3:p1");
  });

  it("gives the browser calls a pane's own grant, kept while the pane lives with no agent in it, and its launch's grant where it has one", () => {
    host(true);
    const launched = tokenOf(give("claude", [], "p1")!);
    const reused = browserGrantForPane("claude", "p1");
    expect(typeof reused === "object" && reused.token).toBe(readFileSync(launched, "utf8"));
    // a process of the pane itself takes the grant this server gave the agent it started there, so both drive the same tabs
    expect(browserGrantForPane("terminal", "p1", { born: 7 })).toEqual(reused);
    // but never one left from before this server ran: it may be an earlier pane's at this address
    const { tokensDir } = host(true);
    mkdirSync(tokensDir, { recursive: true });
    writeFileSync(join(tokensDir, `claude-${"b".repeat(32)}.token`), "t".repeat(43));
    writeFileSync(join(tokensDir, `claude-${"b".repeat(32)}.pane`), "p8");
    const ownGrant = browserGrantForPane("terminal", "p8", { born: 7 });
    expect(typeof ownGrant === "object" && ownGrant.key).toMatch(/^terminal-/);
    expect(existsSync(join(tokensDir, `claude-${"b".repeat(32)}.token`))).toBe(true);
    const shell = browserGrantForPane("terminal", "p2");
    if (typeof shell !== "object") throw new Error(`no grant: ${shell}`);
    expect(shell).toMatchObject({ url: ENDPOINT, key: expect.stringMatching(/^terminal-[0-9a-f]{32}$/) });
    keepBuiltInBrowserTokens(new Set(["p1"]), Date.now() + 1000, new Set(["p1", "p2"]));
    expect(browserGrantForPane("terminal", "p2")).toEqual(shell);
    keepBuiltInBrowserTokens(new Set(["p1"]), Date.now() + 2000, new Set(["p1"]));
    expect(browserGrantForPane("terminal", "p2")).not.toEqual(shell);
  });

  it("keeps a pane's own grant past its agent's exit and for that pane only, never for a later pane at its address", () => {
    host(true);
    const first = browserGrantForPane("terminal", "p4", { born: 100 });
    if (typeof first !== "object") throw new Error("no grant: " + first);
    expect(browserGrantForPane("terminal", "p4", { born: 100 })).toEqual(first);
    forgetBuiltInBrowserToken("p4", true);
    expect(browserGrantForPane("terminal", "p4", { born: 100 })).toEqual(first);
    const later = browserGrantForPane("terminal", "p4", { born: 200 });
    expect(typeof later === "object" && later.key).not.toBe(first.key);
    forgetBuiltInBrowserToken("p4");
    expect(browserGrantForPane("terminal", "p4", { born: 200 })).not.toEqual(later);
  });

  it("refuses the browser calls while the browser is off or the agent's choice is None", () => {
    host(false);
    expect(browserGrantForPane("terminal", "p2")).toBe("off");
    const { dir } = host(true);
    readBrowserToolSetting(() => ({ codex: "none" }), join(dir, "browser tools"), { door: () => join(dir, "cdp.json"), enabled: () => true, tokensDir: join(dir, "browser-tokens"), command: ["/opt/ovis/ovis-server", "browser-cdp"] });
    expect(browserGrantForPane("codex", "p3")).toBe("not_chosen");
    expect(browserGrantForPane("terminal", "p3", { agent: "codex" })).toBe("not_chosen");
    expect(typeof browserGrantForPane("claude", "p3")).toBe("object");
  });

  it("keeps a moved pane's agent on its token, so a later pane given the old id never meets it", () => {
    host(true);
    const moved = tokenOf(give("claude", [], "w1-p1")!);
    moveBuiltInBrowserToken("w1-p1", "w2-p1");
    expect(ownerOf(moved)).toBe("w2-p1");
    const reused = tokenOf(give("claude", [], "w1-p1")!);
    expect(reused).not.toBe(moved);
    expect([existsSync(moved), ownerOf(reused)]).toEqual([true, "w1-p1"]);
    keepBuiltInBrowserTokens(new Set(["w2-p1", "w1-p1"]), Date.now() + 1000);
    expect(existsSync(moved)).toBe(true);
  });

  it("takes back the token of an agent that did not start, and only that one", async () => {
    const { tokensDir } = host(true);
    const other = tokenOf(give("claude", [], "other")!);
    const start = spyOn(herdr, "agentStart").mockImplementation(async () => { throw new herdr.HerdrError("agent_start_failed", "no"); });
    try {
      const result = await agentLaunch("p5", { kind: "claude", name: "claude-p5", args: [] }, undefined, undefined, { platform: "linux" });
      expect(result.agent_started).toBe(false);
    } finally {
      start.mockRestore();
    }
    expect(readdirSync(tokensDir).filter((name) => name.endsWith(".pane")).map((name) => readFileSync(join(tokensDir, name), "utf8"))).toEqual(["other"]);
    expect(existsSync(other)).toBe(true);
  });

  it("keeps a moved agent's browser grant through the source runtime's snapshots, which never list its pane", async () => {
    const { dir, tokensDir } = host(true);
    const destinationToken = () => readdirSync(tokensDir).filter((name) => name.endsWith(".pane")).map((name) => readFileSync(join(tokensDir, name), "utf8"));
    // a snapshot of the source runtime, asked after the grant: the destination pane is in none of them
    const sourceSnapshot = () => keepBuiltInBrowserTokens(new Set(["source"]), Date.now() + 1, new Set(["source"]), new Set(["source"]));
    const spies = [
      spyOn(discovery, "findHc").mockResolvedValue({ bin: "unused", version: "test" }),
      spyOn(terminalEnv, "userTerminalEnv").mockResolvedValue({}),
      spyOn(HcConnection.prototype, "call").mockResolvedValue({
        address: "destination", argv: [], cols: 80, created_ms: 0, cwd: dir, labels: {}, rows: 24, screen: "", state: "live",
      }),
      spyOn(adapter, "startHerdrCoreAdapter").mockImplementation(async (_hc, socketPath) => {
        writeFileSync(socketPath, "");
        return { socketPath, stop: () => {} };
      }),
      spyOn(herdr, "sessionSnapshot").mockResolvedValue({ agents: [], layouts: [], panes: [], protocol: 1, tabs: [], version: "test", workspaces: [] }),
      spyOn(herdr, "agentStart").mockImplementation(async () => { sourceSnapshot(); return {}; }),
    ];
    try {
      const destination = await coreDestination(dir, "move-test");
      try {
        await destination.start("destination", ["claude", "--resume", "session"]);
        sourceSnapshot();
        expect(destinationToken()).toEqual(["destination"]);
      } finally {
        destination.close();
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("takes back only the destination's browser grant when a move cannot start its agent", async () => {
    const { dir, tokensDir } = host(true);
    give("claude", [], "source");
    const spies = [
      spyOn(discovery, "findHc").mockResolvedValue({ bin: "unused", version: "test" }),
      spyOn(terminalEnv, "userTerminalEnv").mockResolvedValue({}),
      spyOn(HcConnection.prototype, "call").mockResolvedValue({
        address: "destination", argv: [], cols: 80, created_ms: 0, cwd: dir, labels: {}, rows: 24, screen: "", state: "live",
      }),
      spyOn(adapter, "startHerdrCoreAdapter").mockImplementation(async (_hc, socketPath) => {
        writeFileSync(socketPath, "");
        return { socketPath, stop: () => {} };
      }),
      spyOn(herdr, "sessionSnapshot").mockResolvedValue({ agents: [], layouts: [], panes: [], protocol: 1, tabs: [], version: "test", workspaces: [] }),
      spyOn(herdr, "agentStart").mockImplementation(async ({ args }) => {
        const token = tokenOf(args ?? []);
        expect(ownerOf(token)).toBe("destination");
        throw new herdr.HerdrError("agent_start_failed", "destination refused the launch");
      }),
    ];
    try {
      const destination = await coreDestination(dir, "move-test");
      try {
        await expect(destination.start("destination", ["claude", "--resume", "session"])).rejects.toThrow("destination refused the launch");
        expect(readdirSync(tokensDir)).toHaveLength(2);
        expect(readdirSync(tokensDir).filter((name) => name.endsWith(".pane")).map((name) => readFileSync(join(tokensDir, name), "utf8"))).toEqual(["source"]);
      } finally {
        destination.close();
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("takes back the grant when the launch's MCP config cannot be written", async () => {
    const { dir, tokensDir } = host(true);
    writeFileSync(join(dir, "browser tools"), "not a directory");
    const result = await agentLaunch("p5", { kind: "claude", name: "claude-p5", args: [] }, undefined, undefined, { platform: "linux" });
    expect(result.agent_started).toBe(false);
    expect(readdirSync(tokensDir)).toEqual([]);
  });

  it("keeps a token another pane was given while a launch that then failed was waiting", async () => {
    const { tokensDir } = host(true);
    let asked!: () => void;
    const waiting = new Promise<void>((done) => { asked = done; });
    let answer!: () => void;
    const answered = new Promise<void>((done) => { answer = done; });
    const start = spyOn(herdr, "agentStart").mockImplementation(async () => {
      asked();
      await answered;
      throw new herdr.HerdrError("agent_start_failed", "no");
    });
    let meanwhile = "";
    try {
      const launching = agentLaunch("p5", { kind: "claude", name: "claude-p5", args: [] }, undefined, undefined, { platform: "linux" });
      await waiting;
      const issued = readdirSync(tokensDir).filter((name) => name.endsWith(".token"));
      expect(issued).toHaveLength(1);
      keepBuiltInBrowserTokens(new Set(), Date.now() + 1);
      expect(readdirSync(tokensDir).filter((name) => name.endsWith(".token"))).toEqual(issued);
      meanwhile = tokenOf(give("claude", [], "other")!);
      answer();
      expect((await launching).agent_started).toBe(false);
    } finally {
      start.mockRestore();
    }
    expect(existsSync(meanwhile)).toBe(true);
  });

  it("gives an agent started on Windows in a herdr pane the built-in browser by its MCP config alone, its start carrying no environment there", async () => {
    const { tokensDir } = host(true);
    let given: Parameters<typeof herdr.agentStart>[0] | undefined;
    const start = spyOn(herdr, "agentStart").mockImplementation(async (options) => { given = options; return {}; });
    try {
      expect((await agentLaunch("w7:p1", { kind: "claude", name: "claude-1", args: [] }, undefined, undefined, { platform: "win32" })).agent_started).toBe(true);
    } finally {
      start.mockRestore();
    }
    expect(given?.browserDoor).toBeUndefined();
    const tokenFile = tokenOf(given!.args!);
    expect(ownerOf(tokenFile)).toBe("w7:p1");
    // the browser answers that token for the herdr pane that owns it
    expect(tokenOwner(tokensDir, readFileSync(tokenFile, "utf8"))?.pane).toBe("w7:p1");
  });

  it("hands an agent Ovis types the start of the endpoint and its token file, never the token", async () => {
    host(true);
    let given: Parameters<typeof herdr.agentStart>[0] | undefined;
    const start = spyOn(herdr, "agentStart").mockImplementation(async (options) => { given = options; return {}; });
    try {
      expect((await agentLaunch("p6", { kind: "claude", name: "claude-p6", args: [] }, undefined, undefined, { platform: "linux" })).agent_started).toBe(true);
    } finally {
      start.mockRestore();
    }
    expect(given?.browserDoor?.url).toBe(ENDPOINT);
    expect(given?.args).toContain("--mcp-config");
    expect(ownerOf(given!.browserDoor!.tokenFile)).toBe("p6");
    expect(JSON.stringify(given)).not.toContain(readFileSync(given!.browserDoor!.tokenFile, "utf8"));
  });

  it("gives OmO the endpoint alone (no MCP server on its command line), and an agent it was not chosen for nothing", () => {
    const { tokensDir } = host(true);
    const omo = builtInBrowserFor("omo", "p3")!;
    expect(omo.url).toBe(ENDPOINT);
    expect(ownerOf(omo.tokenFile)).toBe("p3");
    expect(withBrowserTool("omo", ["--x"], "linux", omo)).toEqual(["--x"]);
    expect(builtInBrowserFor("copilot", "p4")).toBeNull();
    expect(readdirSync(tokensDir).filter((name) => name.endsWith(".token"))).toEqual([omo.tokenFile.slice(tokensDir.length + 1)]);
  });

  it("holds a child's token without a pane until its pane is made, and drops it when the start fails", () => {
    const { tokensDir } = host(true);
    const child = builtInBrowserFor("codex", null)!;
    expect(existsSync(child.tokenFile)).toBe(true);
    expect(readdirSync(tokensDir).filter((name) => name.endsWith(".pane"))).toEqual([]);
    // a snapshot asked for before it was issued does not take it
    keepBuiltInBrowserTokens(new Set(), Date.now() - 1);
    expect(existsSync(child.tokenFile)).toBe(true);
    child.bind("c9");
    expect(ownerOf(child.tokenFile)).toBe("c9");
    const failed = builtInBrowserFor("codex", null)!;
    dropBuiltInBrowserLaunch(failed.key);
    expect(existsSync(failed.tokenFile)).toBe(false);
  });

  it("gives an OmO started with the agent tools off the built-in browser by an extension of its own, and takes both back when it does not start", async () => {
    const { tokensDir } = host(true);
    const started = spyOn(shellAgent, "startShellAgent").mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("no"));
    try {
      expect((await agentLaunch("p2", { kind: "omo", args: ["--model", "x"] }, undefined, undefined, { platform: "linux" })).agent_started).toBe(true);
      const [, , args, options] = started.mock.calls[0]!;
      expect(args?.[0]).toBe("-e");
      expect(args?.slice(2)).toEqual(["--model", "x"]);
      const registered: [string, { args: string[] }][] = [];
      const { default: extension } = await import(args![1]!) as { default: (pi: unknown) => void };
      extension({ registerMcpServer: (name: string, config: { args: string[] }) => registered.push([name, config]) });
      expect(registered.map(([name]) => name)).toEqual(["ovis-browser"]);
      expect(registered[0]![1].args.slice(0, 3)).toEqual(["browser-cdp", "--endpoint", ENDPOINT]);
      expect(options?.env).toMatchObject({ OVIS_BROWSER_CDP_URL: ENDPOINT, OVIS_BROWSER_TOKEN_FILE: expect.stringMatching(/omo-[0-9a-f]{32}\.token$/) });

      expect((await agentLaunch("p3", { kind: "omo" }, undefined, undefined, { platform: "linux" })).agent_started).toBe(false);
      const [, , failedArgs] = started.mock.calls[1]!;
      expect(existsSync(failedArgs![1]!)).toBe(false);
      expect(readdirSync(tokensDir).filter((name) => name.endsWith(".pane")).map((name) => readFileSync(join(tokensDir, name), "utf8"))).toEqual(["p2"]);
    } finally {
      started.mockRestore();
    }
  });
});

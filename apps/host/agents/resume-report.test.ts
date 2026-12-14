import { describe, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { codexResumeArgv } from "../approvals/codex-server-wire.ts";
import { claudeResumeArgv } from "./claude/claude-argv.ts";
import type { Terminal } from "../../../packages/hc/hc-api.generated.ts";
import { agentResume, agyResumeArgv, type FrontedTerminal, type ResumeProcesses, resumeReport, ResumeReports } from "./resume-report.ts";

const SESSION = "5f3c1a2e-8b44-4d0e-9a51-2c8e6f0b1d77";
const THREAD = "019a7c2e-1b2c-7d3e-8f40-5a6b7c8d9e0f";
const AGY = "edf7f0db-8d25-4745-b387-4fe21d8b1d2a";
const TOKEN = "c2f56357bb1e8066364893769045aa00";

/** the body and mac of a sequence, as a terminal checks it: SHA-256 of the body, ":" and the token */
function parsed(sequence: string): { pairs: Record<string, string>; signed: boolean } {
  const match = /^\x1b\]7577;(.*):mac=([0-9a-f]{64})\x1b\\$/.exec(sequence);
  if (!match) throw new Error(`not an OSC 7577 report: ${JSON.stringify(sequence)}`);
  const [, body, mac] = match;
  const pairs = Object.fromEntries(body!.split(":").map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
  return { pairs, signed: createHash("sha256").update(`${body}:${TOKEN}`).digest("hex") === mac };
}
const decoded = (list: string) => list.split(",").map((item) => Buffer.from(item, "base64").toString("utf8"));

describe("resumeReport", () => {
  it("reports the command and folder in base64, signed with the token, which it never sends", () => {
    const sequence = resumeReport({ pid: 4242, time: 1796217040, argv: ["claude", "--model", "opus", "--resume", SESSION], cwd: "/home/me/수정 project" }, TOKEN)!;
    const { pairs, signed } = parsed(sequence);
    expect(signed).toBe(true);
    expect(sequence).not.toContain(TOKEN);
    expect({ pid: pairs["pid"], time: pairs["time"], argv: decoded(pairs["argv"]!), cwd: decoded(pairs["cwd"]!) })
      .toEqual({ pid: "4242", time: "1796217040", argv: ["claude", "--model", "opus", "--resume", SESSION], cwd: ["/home/me/수정 project"] });
  });

  it("takes a report back with clear", () => {
    const { pairs, signed } = parsed(resumeReport({ pid: 4242, time: 1796217040, clear: true }, TOKEN)!);
    expect({ pairs, signed }).toEqual({ pairs: { pid: "4242", time: "1796217040", clear: "1" }, signed: true });
  });

  it("reports nothing a terminal would refuse", () => {
    const report = (argv: string[], cwd = "/w") => resumeReport({ pid: 1, time: 1, argv, cwd }, TOKEN);
    expect(report(["./claude"])).toBeNull();
    expect(report(["-x"])).toBeNull();
    expect(report(["claude", "line\nbreak"])).toBeNull();
    expect(report(["claude"], "relative")).toBeNull();
    expect(report(["claude", "x".repeat(2000)])).toBeNull();
    expect(resumeReport({ pid: 1, time: 1, argv: ["claude"], cwd: "/w" }, "short")).toBeNull();
  });
});

describe("claudeResumeArgv", () => {
  const there = () => true;
  it("keeps how Ovis started it and opens the session it shows now instead of the one it started with", () => {
    expect(claudeResumeArgv(["claude", "--settings", "/state/hooks.json", "--model", "opus", "--permission-mode", "plan", "--session-id", "0b0b0b0b-0000-4000-8000-000000000000", "--", "first prompt"], SESSION, there))
      .toEqual(["claude", "--settings", "/state/hooks.json", "--model", "opus", "--permission-mode", "plan", "--resume", SESSION]);
    expect(claudeResumeArgv(["/home/me/.local/bin/claude", "-r", "old", "--fork-session", "--continue", "--mcp-config", "/a.json", "/b.json", "--verbose"], SESSION, there))
      .toEqual(["/home/me/.local/bin/claude", "--mcp-config", "/a.json", "/b.json", "--verbose", "--resume", SESSION]);
    // a Claude told to answer a last unanswered message on resume would send it again
    expect(claudeResumeArgv(["claude", "--reply-on-resume", "--model", "opus"], SESSION, there)).toEqual(["claude", "--model", "opus", "--resume", SESSION]);
    expect(claudeResumeArgv(["/usr/bin/node", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", "--resume=old"], SESSION))
      .toEqual(["/usr/bin/node", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", "--resume", SESSION]);
  });

  it("leaves out a settings or MCP file gone since, without which Claude would not start", () => {
    const gone = (path: string) => !path.startsWith("/gone/");
    expect(claudeResumeArgv(["claude", "--settings", "/gone/hooks.json", "--mcp-config", "/a.json", "/gone/b.json", "--settings={\"x\":1}", "--model", "opus"], SESSION, gone))
      .toEqual(["claude", "--mcp-config", "/a.json", "--settings={\"x\":1}", "--model", "opus", "--resume", SESSION]);
    expect(claudeResumeArgv(["claude", "--settings=/gone/hooks.json", "--mcp-config", "/gone/a.json"], SESSION, gone)).toEqual(["claude", "--resume", SESSION]);
  });

  it("starts a program whose path changes with its version, or its title, by name", () => {
    expect(claudeResumeArgv(["/home/me/.local/share/claude/versions/2.1.330"], SESSION)).toEqual(["claude", "--resume", SESSION]);
    expect(claudeResumeArgv(["Claude"], SESSION)).toEqual(["claude", "--resume", SESSION]);
  });

  it("brings back no subcommand, print run, background job or unsaved session", () => {
    // `--append-system-prompt ""` as hc lists it, without the empty word: the next option would be read as its value
    for (const argv of [["claude", "attach", "0123abcd"], ["claude", "-p", "hi"], ["claude", "--bg"], ["claude", "--no-session-persistence"], ["claude", "mcp", "list"], ["claude", "-w"], ["claude", "-cd"], ["claude", "--append-system-prompt", "--continue"]]) {
      expect(claudeResumeArgv(argv, SESSION), argv.join(" ")).toBeNull();
    }
    expect(claudeResumeArgv(["claude"], "not-a-session")).toBeNull();
  });
});

describe("codexResumeArgv", () => {
  it("resumes the thread on the plain TUI with the launch's flags, without the server that ended with the terminal", () => {
    expect(codexResumeArgv(["codex", "--remote", "unix:///tmp/ovis-codex-x/app.sock", "-m", "gpt-6", "-c", "model_reasoning_effort=high", "--", "first prompt"], THREAD))
      .toEqual(["codex", "resume", "-m", "gpt-6", "-c", "model_reasoning_effort=high", THREAD]);
    expect(codexResumeArgv(["/usr/bin/node", "/usr/lib/node_modules/@openai/codex/bin/codex.js", "resume", "--last", "--model=gpt-6"], THREAD))
      .toEqual(["codex", "resume", "--model", "gpt-6", THREAD]);
    expect(codexResumeArgv(["codex", "resume", "0b0b0b0b-0000-4000-8000-000000000000", "-s", "read-only"], THREAD.toUpperCase()))
      .toEqual(["codex", "resume", "-s", "read-only", THREAD]);
  });

  it("brings back no other subcommand, flag it does not know or prompt it was started with", () => {
    for (const argv of [["codex", "exec", "hi"], ["codex", "--yolo"], ["codex", "hello"], ["codex", "-m"], ["echo", "codex"]]) {
      expect(codexResumeArgv(argv, THREAD), argv.join(" ")).toBeNull();
    }
    expect(codexResumeArgv(["codex"], "last")).toBeNull();
  });
});

function terminal(address: string, pid: number, front: { pid: number; argv: string[] }, more: Partial<Terminal> = {}): Terminal {
  return { address, argv: ["/bin/bash"], cols: 80, rows: 24, created_ms: 0, cwd: "/w", labels: {}, screen: "exact", state: "live", keep: true, pid, foreground: { ...front, cwd: "/w/project", name: front.argv[0]! }, ...more };
}

describe("agentResume", () => {
  const claudeFront = terminal("t1", 10, { pid: 11, argv: ["claude", "--model", "opus"] }) as FrontedTerminal;
  const codexFront = terminal("t2", 20, { pid: 21, argv: ["codex", "-m", "gpt-6"] }) as FrontedTerminal;
  const read = { claude: async () => SESSION, codex: async () => THREAD, agy: async () => AGY };

  it("opens the conversation each agent shows now", async () => {
    expect(await agentResume(claudeFront, null, read)).toEqual({ key: `claude:${SESSION}`, argv: ["claude", "--model", "opus", "--resume", SESSION] });
    expect(await agentResume(codexFront, null, read)).toEqual({ key: `codex:${THREAD}`, argv: ["codex", "resume", "-m", "gpt-6", THREAD] });
    // macOS's native build: its version as the name, "Claude" as its title
    const native = { ...claudeFront, foreground: { ...claudeFront.foreground, name: "2.1.999", argv: ["Claude"] } };
    expect(await agentResume(native, null, read)).toEqual({ key: `claude:${SESSION}`, argv: ["claude", "--resume", SESSION] });
  });

  it("carries a store the process names in its own environment, which the terminal brought back may not have", async () => {
    let home: string | undefined;
    const reading = { ...read, codex: async (_: FrontedTerminal, at: string | undefined) => { home = at; return THREAD; } };
    expect(await agentResume(claudeFront, ["CLAUDE_CONFIG_DIR=/profiles/work"], reading))
      .toEqual({ key: `claude:${SESSION}`, argv: ["/usr/bin/env", "CLAUDE_CONFIG_DIR=/profiles/work", "claude", "--model", "opus", "--resume", SESSION] });
    expect(await agentResume(codexFront, ["CODEX_HOME=/profiles/codex"], reading))
      .toEqual({ key: `codex:${THREAD}`, argv: ["/usr/bin/env", "CODEX_HOME=/profiles/codex", "codex", "resume", "-m", "gpt-6", THREAD] });
    expect(home).toBe("/profiles/codex");
    expect(await agentResume(claudeFront, ["CLAUDE_CONFIG_DIR=relative"], reading)).toBe("unknown");
  });

  it("tells a conversation it cannot tell from another program, which it leaves to report its own", async () => {
    expect(await agentResume(claudeFront, null, { ...read, claude: async () => null })).toBe("unknown");
    expect(await agentResume(terminal("t4", 40, { pid: 41, argv: ["claude", "-p", "hi"] }) as FrontedTerminal, null, read)).toBe("unknown");
    expect(await agentResume(terminal("t3", 30, { pid: 31, argv: ["omo"] }) as FrontedTerminal, null, read)).toBeNull();
  });

  it("reopens an Agy on the conversation its store shows, not the one its command line began on", async () => {
    const begun = terminal("t5", 50, { pid: 51, argv: ["agy", "--conversation", "7105539f-e2c3-47b0-956b-88cf412d7326"] }) as FrontedTerminal;
    expect(await agentResume(begun, null, read)).toEqual({ key: `agy:${AGY}`, argv: ["agy", "--conversation", AGY] });
    expect(await agentResume(terminal("t6", 60, { pid: 61, argv: ["agy"] }) as FrontedTerminal, null, read)).toEqual({ key: `agy:${AGY}`, argv: ["agy", "--conversation", AGY] });
    // nothing sent in it yet (no store held), or a one-shot run: no conversation to come back to
    expect(await agentResume(terminal("t6", 60, { pid: 61, argv: ["agy"] }) as FrontedTerminal, null, { ...read, agy: async () => null })).toBe("unknown");
    expect(await agentResume(terminal("t7", 70, { pid: 71, argv: ["agy", "-p", "hi"] }) as FrontedTerminal, null, read)).toBe("unknown");
    for (const argv of [["agy", "--print=hi"], ["agy", "--prompt=hi"], ["agy", "--print", "hi"], ["agy", "--prompt", "hi"], ["agy", "-phi"]]) {
      expect([argv.join(" "), await agentResume(terminal("t7", 70, { pid: 71, argv }) as FrontedTerminal, null, read)]).toEqual([argv.join(" "), "unknown"]);
    }
    // an option that only begins like one is not a one-shot run; an option it does not know withholds the resume
    expect(await agentResume(terminal("t8", 80, { pid: 81, argv: ["agy", "--project", "p1"] }) as FrontedTerminal, null, read)).toEqual({ key: `agy:${AGY}`, argv: ["agy", "--project", "p1", "--conversation", AGY] });
    expect(await agentResume(terminal("t8", 80, { pid: 81, argv: ["agy", "--printer-friendly"] }) as FrontedTerminal, null, read)).toBe("unknown");
  });

  it("carries the options Agy ran with that mean the same again, and drops the conversation and prompt it began on", () => {
    expect(agyResumeArgv(["agy", "--sandbox", "--mode", "plan", "--model", "gemini-4", "--effort=high", "--agent", "coder", "--project", "p1",
      "--add-dir", "/w/docs", "--settings", "/home/u/agy-settings.json", "--log-file=/tmp/agy.log", "-r", "old", "-c"], AGY))
      .toEqual(["agy", "--sandbox", "--mode", "plan", "--model", "gemini-4", "--effort", "high", "--agent", "coder", "--project", "p1",
        "--add-dir", "/w/docs", "--settings", "/home/u/agy-settings.json", "--log-file", "/tmp/agy.log", "--conversation", AGY]);
    // Go's flag forms: one dash or two, a value after = or as the next word, a boolean set explicitly
    expect(agyResumeArgv(["/opt/agy/bin/agy", "-sandbox=true", "-mode=auto", "-settings", "/home/u/agy.json"], AGY))
      .toEqual(["/opt/agy/bin/agy", "--sandbox=true", "--mode", "auto", "--settings", "/home/u/agy.json", "--conversation", AGY]);
    // the initial prompt was sent already: it is not sent again
    expect(agyResumeArgv(["agy", "-i", "fix the failing test", "--mode", "accept-edits", "--resume=old", "--continue"], AGY)).toEqual(["agy", "--mode", "accept-edits", "--conversation", AGY]);
  });

  it("withholds the resume where an option cannot be carried as it ran", () => {
    for (const argv of [
      ["agy", "--remote-agent"], ["agy", "--remote-agent", "--project", "remote-p"], ["agy", "--remote-control"], ["agy", "--new-project"],
      ["agy", "--add-dir", "docs"], ["agy", "--settings", "settings.json"], ["agy", "--log-file", "agy.log"],
      // inline settings would be held whole in the report; permissions skipped would come back with no one there
      ["agy", "--settings", "{\"theme\":\"dark\"}"], ["agy", "--settings={}"], ["agy", "--dangerously-skip-permissions"], ["agy", "-dangerously-skip-permissions=true"],
      ["agy", "--mode", "yolo"], ["agy", "--effort", "extreme"], ["agy", "--model", "--sandbox"], ["agy", "--model"],
      ["agy", "--output-format", "json"], ["agy", "--input-format=stream-json"], ["agy", "--json-schema", "{}"],
      ["agy", "--sandbox=maybe"], ["agy", "--unknown-flag"], ["agy", "hello"], ["agy", "--", "hello"],
    ]) expect([argv.join(" "), agyResumeArgv(argv, AGY)]).toEqual([argv.join(" "), null]);
  });
});

describe("ResumeReports", () => {
  function setup(version: string, listed: Terminal[]) {
    let terminals = listed;
    const writes: { tty: string; pid: string; argv?: string[]; clear?: string }[] = [];
    const ttys = new Map<number, string>([[10, "/dev/pts/1"], [11, "/dev/pts/1"], [12, "/dev/pts/1"], [20, "/dev/pts/2"], [21, "/dev/pts/2"], [30, "/dev/pts/3"], [31, "/dev/pts/9"]]);
    const processes: ResumeProcesses = {
      environ: async () => [`OSC7577_TOKEN=${TOKEN}`],
      tty: async (pid) => ttys.get(pid) ?? null,
      write: (tty, text) => {
        const { pairs, signed } = parsed(text);
        expect(signed).toBe(true);
        writes.push({ tty, pid: pairs["pid"]!, ...(pairs["argv"] ? { argv: decoded(pairs["argv"]) } : {}), ...(pairs["clear"] ? { clear: pairs["clear"] } : {}) });
        return true;
      },
    };
    let sessions: Record<string, string> = {};
    const reports = new ResumeReports({
      hc: {
        hello: async () => ({ version, core: { id: "c", name: "pc" }, methods: [], features: [] }),
        call: (async (method: string, params: { terminal?: string }) => method === "terminal.get" ? terminals.find((one) => one.address === params.terminal) : { terminals }) as never,
      },
      resumeOf: async (found) => sessions[found.address] === "?" ? "unknown" : sessions[found.address] ? { key: sessions[found.address]!, argv: ["claude", "--resume", sessions[found.address]!] } : null,
      processes,
      now: () => 1796217040_000,
    });
    return { reports, writes, show: (next: Record<string, string>) => { sessions = next; }, list: (next: Terminal[]) => { terminals = next; } };
  }
  const t1 = terminal("t1", 10, { pid: 11, argv: ["claude"] });
  const t2 = terminal("t2", 20, { pid: 21, argv: ["claude"] });

  it("reports into the agent's own terminal once, and again when its conversation or process changes", async () => {
    const { reports, writes, show, list } = setup("0.1.23", [t1]);
    show({ t1: "a" });
    await reports.sweep();
    await reports.sweep();
    expect(writes).toEqual([{ tty: "/dev/pts/1", pid: "11", argv: ["claude", "--resume", "a"] }]);
    show({ t1: "b" });
    await reports.sweep();
    // hc brought it back: the new process is reported again, as hc uses a report once
    list([terminal("t1", 10, { pid: 12, argv: ["claude"] })]);
    await reports.sweep();
    expect(writes.slice(1)).toEqual([{ tty: "/dev/pts/1", pid: "11", argv: ["claude", "--resume", "b"] }, { tty: "/dev/pts/1", pid: "12", argv: ["claude", "--resume", "b"] }]);
  });

  it("reports nothing to a core older than 0.1.23, a terminal not kept, a process on another terminal, or another machine's", async () => {
    for (const [version, listed] of [["0.1.22", [t1]], ["0.1.23", [{ ...t1, keep: false }]], ["0.1.23", [terminal("t3", 30, { pid: 31, argv: ["claude"] })]], ["0.1.23", [{ ...t1, address: "lab/t1" }]]] as const) {
      const { reports, writes, show } = setup(version, [...listed]);
      show({ t1: "a", t3: "a", "lab/t1": "a" });
      await reports.sweep();
      expect(writes, version).toEqual([]);
    }
  });

  it("never brings one conversation back in two terminals: what either reported is taken back, once", async () => {
    const { reports, writes, show, list } = setup("0.1.23", [t1]);
    show({ t1: "a", t2: "a" });
    await reports.sweep();
    list([t1, t2]);
    await reports.sweep();
    await reports.sweep();
    expect(writes).toEqual([{ tty: "/dev/pts/1", pid: "11", argv: ["claude", "--resume", "a"] }, { tty: "/dev/pts/1", pid: "11", clear: "1" }, { tty: "/dev/pts/2", pid: "21", clear: "1" }]);
  });

  it("takes back a report whose conversation can no longer be told, and one an earlier run may have made", async () => {
    // regression: a Codex that went to /new kept its report of the thread it had left, which a loss then opened
    const { reports, writes, show } = setup("0.1.23", [t1]);
    show({ t1: "a" });
    await reports.sweep();
    show({ t1: "?" });
    await reports.sweep();
    await reports.sweep();
    expect(writes).toEqual([{ tty: "/dev/pts/1", pid: "11", argv: ["claude", "--resume", "a"] }, { tty: "/dev/pts/1", pid: "11", clear: "1" }]);
    const restarted = setup("0.1.23", [t1]);
    restarted.show({ t1: "?" });
    await restarted.reports.sweep();
    expect(restarted.writes).toEqual([{ tty: "/dev/pts/1", pid: "11", clear: "1" }]);
  });

  it("arms a conversation that moved to another terminal only once the first one let it go", async () => {
    const { reports, writes, show, list } = setup("0.1.23", [t2, t1]);
    show({ t1: "a", t2: "b" });
    await reports.sweep();
    // t2 now shows a, t1 moved on to c: t1's change goes through before t2 takes a, whatever the order listed
    show({ t1: "c", t2: "a" });
    await reports.sweep();
    expect(writes.slice(2)).toEqual([{ tty: "/dev/pts/1", pid: "11", argv: ["claude", "--resume", "c"] }, { tty: "/dev/pts/2", pid: "21", argv: ["claude", "--resume", "a"] }]);
    // t1's process gone: its report went with it, and t2 may take c
    list([t2]);
    show({ t2: "c" });
    await reports.sweep();
    expect(writes.at(-1)).toEqual({ tty: "/dev/pts/2", pid: "21", argv: ["claude", "--resume", "c"] });
  });

  it("writes nothing once stopped, a sweep still running included", async () => {
    const { reports, writes, show } = setup("0.1.23", [t1]);
    show({ t1: "a" });
    const sweeping = reports.sweep();
    void reports.stop();
    await sweeping;
    expect(writes).toEqual([]);
  });

  it("says nothing of a sweep that fails once it was stopped: its server is ending, and the failure is the line's going", async () => {
    const { reports, list } = setup("0.1.23", [t1]);
    list(null as never);
    const warned: unknown[] = [];
    const warn = spyOn(console, "warn").mockImplementation((...args: unknown[]) => { warned.push(args); });
    try {
      const sweeping = reports.sweep();
      void reports.stop();
      await sweeping;
    } finally { warn.mockRestore(); }
    expect(warned).toEqual([]);
  });
});

import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Terminal } from "../../../packages/hc/hc-api.generated.ts";
import { codexLaunchOptions, teamAutoResumeRefusal } from "./codex/codex-launch-options.ts";
import { agyCandidate, CANDIDATE_STALE_MS, type CandidateLaunch, codexCandidate, endedByPerson, type Fingerprint, ResumeCandidates } from "./resume-candidates.ts";
import { candidateView, discardCandidate, resumeCandidate, type CandidateService, type LaunchExact } from "./resume-candidate-service.ts";
import { ResumeLedger } from "./resume-ledger.ts";
import { agentResume, type FrontedTerminal, type ResumeProcesses, ResumeReports } from "./resume-report.ts";

const THREAD = "019a7c2e-1b2c-7d3e-8f40-5a6b7c8d9e0f";
const AGY = "edf7f0db-8d25-4745-b387-4fe21d8b1d2a";
const CODEX = "/opt/codex/bin/codex";
const TEAM = join(homedir(), ".codex-team");
const TOKEN = "c2f56357bb1e8066364893769045aa00";

function terminal(address: string, pid: number, front: { pid: number; argv: string[]; name?: string } | null, more: Partial<Terminal> = {}): Terminal {
  return {
    address, argv: ["/bin/zsh"], cols: 80, rows: 24, created_ms: 1000, cwd: "/w/project", labels: {}, screen: "exact", state: "live", keep: true, pid,
    foreground: front === null ? null : { cwd: "/w/project", name: front.name ?? front.argv[0]!.split("/").at(-1)!, pid: front.pid, argv: front.argv }, ...more,
  };
}

describe("codexLaunchOptions", () => {
  it("reads only a command line a resume can carry whole: resume <thread> and --yolo", () => {
    expect(codexLaunchOptions([CODEX])).toEqual({ yolo: false, thread: null });
    expect(codexLaunchOptions([CODEX, "resume", THREAD, "--yolo"])).toEqual({ yolo: true, thread: THREAD });
    expect(codexLaunchOptions([CODEX, "--dangerously-bypass-approvals-and-sandbox"])).toEqual({ yolo: true, thread: null });
    // what Codex itself withholds its report for: a plain resume would not rebuild it
    for (const argv of [[CODEX, "-c", "model=x"], [CODEX, "--sandbox", "read-only"], [CODEX, "resume"], [CODEX, "--yolo", "resume", THREAD], [CODEX, "-p", "team"]]) {
      expect(codexLaunchOptions(argv), argv.join(" ")).toBeNull();
    }
  });
});

describe("agentResume of a team Codex (local patch 26)", () => {
  const read = { claude: async () => null, codex: async () => THREAD, agy: async () => null, codexHome: async () => TEAM, codexAutoResume: async () => true };
  const front = (argv: string[]) => terminal("t1", 10, { pid: 11, argv }) as FrontedTerminal;

  it("reopens a Codex run with its own CODEX_HOME in that store, the home's path the only thing carried", async () => {
    expect(await agentResume(front([CODEX]), null, read)).toEqual({ key: `codex:${THREAD}`, argv: ["/usr/bin/env", `CODEX_HOME=${TEAM}`, CODEX, "resume", THREAD] });
    expect(await agentResume(front([CODEX, "resume", THREAD]), null, read)).toEqual({ key: `codex:${THREAD}`, argv: ["/usr/bin/env", `CODEX_HOME=${TEAM}`, CODEX, "resume", THREAD] });
    expect(await agentResume(front([CODEX]), null, { ...read, codex: async () => null })).toBe("unknown");
  });

  it("leaves the default store's Codex, a --yolo one and one with any other option alone", async () => {
    expect(await agentResume(front([CODEX]), null, { ...read, codexHome: async () => join(homedir(), ".codex") })).toBeNull();
    expect(await agentResume(front([CODEX]), null, { ...read, codexHome: async () => null })).toBeNull();
    expect(await agentResume(front([CODEX, "--yolo"]), null, read)).toBeNull();
    expect(await agentResume(front([CODEX, "-c", "model=x"]), null, read)).toBeNull();
    expect(await agentResume(front(["codex"]), null, read)).toBeNull();
  });
});

describe("ResumeReports into a Codex that hides itself (local patch 26)", () => {
  it("signs with the token of the terminal's own shell and writes to its terminal, the kernel telling the agent reads it", async () => {
    const team = terminal("t1", 10, { pid: 11, argv: [CODEX] });
    const writes: { tty: string; body: string }[] = [];
    const processes: ResumeProcesses = {
      // the Codex hides its environment and descriptors; its shell does not
      environ: async (pid) => pid === 10 ? [`OSC7577_TOKEN=${TOKEN}`] : null,
      tty: async (pid) => pid === 10 ? "/dev/pts/4" : null,
      ttyNumber: async (pid) => pid === 10 || pid === 11 ? 34820 : null,
      write: (tty, text) => { writes.push({ tty, body: text }); return true; },
    };
    const reports = new ResumeReports({
      hc: { call: (async (method: string) => method === "terminal.get" ? team : { terminals: [team] }) as never },
      resumeOf: async () => ({ key: `codex:${THREAD}`, argv: ["/usr/bin/env", `CODEX_HOME=${TEAM}`, CODEX, "resume", THREAD] }),
      processes, now: () => 1796217040_000,
    });
    await reports.sweep();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.tty).toBe("/dev/pts/4");
    const sequence = writes[0]!.body;
    const [open, close] = [`${String.fromCharCode(27)}]7577;`, `${String.fromCharCode(27)}\\`];
    expect(sequence.startsWith(open) && sequence.endsWith(close)).toBe(true);
    const [body, mac] = sequence.slice(open.length, -close.length).split(":mac=");
    expect(createHash("sha256").update(`${body}:${TOKEN}`).digest("hex")).toBe(mac!);
    // another terminal's agent is never reported into this one
    writes.length = 0;
    const other = new ResumeReports({
      hc: { call: (async (method: string) => method === "terminal.get" ? team : { terminals: [team] }) as never },
      resumeOf: async () => ({ key: `codex:${THREAD}`, argv: [CODEX, "resume", THREAD] }),
      processes: { ...processes, ttyNumber: async (pid) => pid === 11 ? 1 : 34820 }, now: () => 1796217040_000,
    });
    await other.sweep();
    expect(writes).toEqual([]);
  });
});

describe("classifying a conversation no report brings back", () => {
  const codexRead = { codex: async () => THREAD };
  it("keeps a --yolo Codex, its team store with it, and no other Codex", async () => {
    const yolo = terminal("t1", 10, { pid: 11, argv: [CODEX, "resume", THREAD, "--yolo"] }) as FrontedTerminal;
    expect(await codexCandidate(yolo, codexRead, async () => TEAM)).toMatchObject({ agent: "codex", conversation: THREAD, home: TEAM, permission: "yolo", args: ["resume", THREAD, "--yolo"], executable: CODEX, cwd: "/w/project" });
    expect(await codexCandidate(yolo, codexRead, async () => join(homedir(), ".codex"))).toMatchObject({ home: null, config: join(homedir(), ".codex", "config.toml") });
    // without --yolo: a team Codex Ovis resumes by itself is none, one it may not is kept with its own approvals
    const team = terminal("t1", 10, { pid: 11, argv: [CODEX] }) as FrontedTerminal;
    expect(await codexCandidate(team, codexRead, async () => TEAM, async () => true)).toBeNull();
    expect(await codexCandidate(team, codexRead, async () => TEAM, async () => false)).toMatchObject({ home: TEAM, permission: "default", args: ["resume", THREAD] });
    expect(await codexCandidate(terminal("t1", 10, { pid: 11, argv: [CODEX] }) as FrontedTerminal, codexRead, async () => join(homedir(), ".codex"))).toBeNull();
    expect(await codexCandidate(terminal("t1", 10, { pid: 11, argv: ["codex", "--yolo"] }) as FrontedTerminal, codexRead, async () => null)).toBeNull();
  });

  it("keeps an Agy that skips permissions, its options carried as agyResumeArgv carries them, and no other", async () => {
    const store = join(homedir(), ".gemini", "antigravity-cli");
    const read = { agy: async () => ({ conversation: AGY, root: store }) };
    const skip = terminal("t2", 20, { pid: 21, argv: ["agy", `--conversation=${AGY}`, "--dangerously-skip-permissions"], name: "agy" }) as FrontedTerminal;
    expect(await agyCandidate(skip, read, () => "/opt/agy/bin/agy")).toMatchObject({ agent: "agy", conversation: AGY, args: ["--conversation", AGY, "--dangerously-skip-permissions"], executable: "/opt/agy/bin/agy", permission: "skip-permissions" });
    expect(await agyCandidate(terminal("t2", 20, { pid: 21, argv: ["agy", "--conversation", AGY], name: "agy" }) as FrontedTerminal, read, () => "/opt/agy/bin/agy")).toBeNull();
    expect(await agyCandidate(skip, { agy: async () => ({ conversation: AGY, root: "/elsewhere" }) }, () => "/opt/agy/bin/agy")).toBeNull();
  });
});

const launch = (more: Partial<CandidateLaunch> = {}): CandidateLaunch => ({
  agent: "codex", conversation: THREAD, cwd: "/w/project", home: TEAM, permission: "yolo", args: ["resume", THREAD, "--yolo"], executable: CODEX, config: `${TEAM}/config.toml`, ...more,
});
const print = (path: string | null, digest = "d1"): Fingerprint | null => path === null ? null : { path, size: 1, mtimeMs: 1, ino: 1, digest };

function store(file: string | null = null, clock = { now: 1_000_000, boot: "boot-1" }, starts: Record<number, number> = {}) {
  const candidates = new ResumeCandidates(file, { now: () => clock.now, boot: () => clock.boot, started: (pid) => starts[pid] ?? pid * 10, print, title: () => "Fix the build" });
  return { candidates, clock, starts };
}

describe("ResumeCandidates", () => {
  const running = terminal("t1", 10, { pid: 11, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
  const shell = (pid = 10, more: Partial<Terminal> = {}) => terminal("t1", pid, { pid, argv: ["/bin/zsh"] }, more);

  it("drops a conversation a person ended, its agent's resume line on the screen of the same shell", () => {
    const { candidates } = store();
    candidates.observe([running], [{ terminal: running, launch: launch() }]);
    expect(candidates.list()).toMatchObject([{ state: "running", title: "Fix the build", team: true, terminal: { address: "t1", created: 1000 } }]);
    expect(candidates.awaiting([])).toEqual(["t1"]);
    candidates.observe([shell()], [], new Map([["t1", `rise% codex --yolo\nTo continue this session, run:\n  codex resume ${THREAD}\nrise%`]]));
    expect(candidates.list()).toEqual([]);
  });

  it("keeps for a person to resume an agent that died in its shell, or whose end could not be read", () => {
    for (const screens of [new Map([["t1", `zsh: killed     'resume' '${THREAD}' '--yolo'\nrise%`]]), new Map<string, string>()]) {
      const { candidates } = store();
      candidates.observe([running], [{ terminal: running, launch: launch() }]);
      candidates.observe([shell()], [], screens);
      expect(candidates.list()).toMatchObject([{ state: "running" }]);
      candidates.observe([shell()], [], screens);
      expect(candidates.list()).toMatchObject([{ state: "restorable" }]);
    }
  });


  it("keeps a conversation whose terminal came back with another shell (a reboot, a core restart), across a restart of Ovis", () => {
    const file = join(mkdtempSync(join(tmpdir(), "resume-candidates-")), "resume-candidates.json");
    const first = store(file);
    first.candidates.observe([running], [{ terminal: running, launch: launch() }]);
    // the reboot: another boot, the shell's pid used again by chance
    first.clock.boot = "boot-2";
    const again = store(file, first.clock);
    again.candidates.observe([shell()], []);
    again.candidates.observe([shell()], []);
    expect(again.candidates.list()).toMatchObject([{ state: "restorable", conversation: THREAD }]);
    expect((statSync(file).mode & 0o777).toString(8)).toBe("600");
    // a second reboot before anyone resumed it keeps it too
    const third = store(file, { ...first.clock, boot: "boot-3" });
    third.candidates.observe([shell(30)], []);
    expect(third.candidates.list()).toMatchObject([{ state: "restorable" }]);
    // no token, key or environment in the file: ids, paths and flags only
    const saved = readFileSync(file, "utf8");
    expect(saved).not.toContain("OSC7577_TOKEN");
    expect(Object.keys(JSON.parse(saved)[0]).sort()).toEqual(["agent", "args", "config", "configPrint", "conversation", "cwd", "executable", "executablePrint", "gone", "home", "homeIdentity", "id", "owner", "permission", "reboot", "recordedMs", "seenMs", "shell", "state", "team", "terminal", "title"]);
  });

  it("keeps it running while its own process is still in front, a lookup that failed this sweep", () => {
    const { candidates } = store();
    candidates.observe([running], [{ terminal: running, launch: launch() }]);
    candidates.observe([running], []);
    candidates.observe([running], []);
    expect(candidates.list()).toMatchObject([{ state: "running" }]);
  });

  it("drops what ran in a terminal that is closed or whose address names another terminal now", () => {
    const { candidates } = store();
    candidates.observe([running], [{ terminal: running, launch: launch() }]);
    candidates.observe([shell(40, { created_ms: 9999 })], []);
    candidates.observe([shell(40, { created_ms: 9999 })], []);
    expect(candidates.list()).toEqual([]);
  });

  it("follows a terminal to its next conversation, and takes a restorable one back to running once it runs again", () => {
    const { candidates, clock } = store();
    candidates.observe([running], [{ terminal: running, launch: launch() }]);
    const next = "019a7c2e-1b2c-7d3e-8f40-000000000001";
    candidates.observe([running], [{ terminal: running, launch: launch({ conversation: next, args: ["resume", next, "--yolo"] }) }]);
    expect(candidates.list().map((entry) => entry.conversation)).toEqual([next]);
    clock.boot = "boot-2";
    candidates.observe([shell()], []);
    expect(candidates.list()).toMatchObject([{ state: "restorable" }]);
    const resumed = terminal("t1", 50, { pid: 51, argv: [CODEX, "resume", next, "--yolo"] }) as FrontedTerminal;
    candidates.observe([resumed], [{ terminal: resumed, launch: launch({ conversation: next, args: ["resume", next, "--yolo"] }) }]);
    expect(candidates.list()).toMatchObject([{ state: "running", conversation: next }]);
  });
});

describe("resumeCandidate", () => {
  function service(over: Partial<CandidateService> = {}, listed: Terminal[] = [terminal("t1", 60, { pid: 60, argv: ["/bin/zsh"] })]) {
    const { candidates, clock } = store();
    const running = terminal("t1", 10, { pid: 11, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
    candidates.observe([running], [{ terminal: running, launch: launch() }]);
    clock.boot = "boot-2";
    candidates.observe([terminal("t1", 60, { pid: 60, argv: ["/bin/zsh"] })], []);
    const started: { paneId: string; agent: { kind: string; args: string[] }; exact: { program: string; env?: Record<string, string> } }[] = [];
    const launchExact: LaunchExact = async (paneId, agent, exact) => { started.push({ paneId, agent, exact }); return { agent_started: true }; };
    const svc: CandidateService = {
      store: candidates, hc: { call: (async () => ({ terminals: listed })) as never }, launch: launchExact,
      read: { codex: async () => null, agy: async () => null, codexHome: async () => null },
      kept: () => true, changed: () => [], folder: () => true, ...over,
    };
    return { svc, id: candidates.list()[0]!.id, started, clock };
  }

  it("starts the conversation as it ran, in its own terminal, its store set for it alone", async () => {
    const { svc, id, started } = service();
    expect(candidateView(svc, svc.store.get(id)!)).toMatchObject({ title: "Fix the build", team: true, home: TEAM, permission: "yolo", pane_id: "t1", command: [`CODEX_HOME=${TEAM}`, CODEX, "resume", THREAD, "--yolo"] });
    expect(await resumeCandidate(svc, id)).toEqual({ status: 200, body: { resumed: true, pane_id: "t1" } });
    expect(started).toEqual([{ paneId: "t1", agent: { kind: "codex", args: ["resume", THREAD, "--yolo"] }, exact: { program: CODEX, env: { CODEX_HOME: TEAM } } }]);
  });

  it("asks again for a changed program or config, and starts once the person confirmed it", async () => {
    const { svc, id, started } = service({ changed: () => ["executable"] });
    expect(await resumeCandidate(svc, id)).toMatchObject({ status: 409, body: { error: { code: "candidate_changed", changed: ["executable"] } } });
    expect(started).toEqual([]);
    expect(await resumeCandidate(svc, id, ["executable"])).toMatchObject({ status: 200 });
  });

  it("refuses a conversation open elsewhere, a busy, moved or other terminal, a gone or stale one, and a second resume at once", async () => {
    const elsewhere = terminal("t9", 90, { pid: 91, argv: [CODEX, "resume", THREAD] });
    const refusals: [string, ReturnType<typeof service>][] = [
      ["session_in_use", service({ read: { codex: async () => THREAD, agy: async () => null, codexHome: async () => null } }, [terminal("t1", 60, { pid: 60, argv: ["/bin/zsh"] }), elsewhere])],
      ["pane_busy", service({}, [terminal("t1", 60, { pid: 61, argv: ["vim"] })])],
      ["cwd_changed", service({}, [terminal("t1", 60, { pid: 60, argv: ["/bin/zsh"] }, { foreground: { pid: 60, argv: ["/bin/zsh"], name: "zsh", cwd: "/elsewhere" } })])],
      ["terminal_changed", service({}, [terminal("t1", 60, { pid: 60, argv: ["/bin/zsh"] }, { created_ms: 5 })])],
      ["candidate_missing", service({ kept: () => false })],
    ];
    for (const [code, { svc, id, started }] of refusals) {
      expect(await resumeCandidate(svc, id), code).toMatchObject({ status: 409, body: { error: { code } } });
      expect(started, code).toEqual([]);
    }
    const stale = service();
    stale.clock.now += CANDIDATE_STALE_MS + 1;
    expect(await resumeCandidate(stale.svc, stale.id)).toMatchObject({ body: { error: { code: "candidate_stale" } } });
    const twice = service();
    using _held = twice.svc.store.hold(twice.id);
    expect(await resumeCandidate(twice.svc, twice.id)).toMatchObject({ body: { error: { code: "resume_in_progress" } } });
  });

  it("never resumes one still running, and discards on request", async () => {
    const { candidates } = store();
    const running = terminal("t1", 10, { pid: 11, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
    candidates.observe([running], [{ terminal: running, launch: launch() }]);
    const svc: CandidateService = { store: candidates, hc: { call: (async () => ({ terminals: [running] })) as never }, launch: async () => ({ agent_started: true }) };
    const id = candidates.list()[0]!.id;
    expect(await resumeCandidate(svc, id)).toMatchObject({ body: { error: { code: "candidate_running" } } });
    expect(discardCandidate(svc, id)).toEqual({ status: 200, body: { discarded: true } });
    expect(candidates.list()).toEqual([]);
  });
});

describe("26R regressions", () => {
  const yolo = terminal("t1", 10, { pid: 11, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
  it("holds a candidate whose CODEX_HOME cannot be told, never taking it for the default store", async () => {
    expect(await codexCandidate(yolo, { codex: async () => THREAD }, async () => null)).toBeNull();
  });

  it("keeps the store and the prints of the same process when a later look fails or reads another home", () => {
    let digest = "d1";
    const candidates = new ResumeCandidates(null, { now: () => 1, boot: () => "b", started: (pid) => pid * 10, title: () => null,
      print: (path) => path === null ? null : { path, size: 1, mtimeMs: 1, ino: 1, digest } });
    candidates.observe([yolo], [{ terminal: yolo, launch: launch() }]);
    // the program is replaced while it runs, and a later look reads the shared store as the default one
    digest = "d2";
    candidates.observe([yolo], [{ terminal: yolo, launch: launch({ home: null, config: "/u/.codex/config.toml" }) }]);
    expect(candidates.list()).toMatchObject([{ home: TEAM, team: true, config: `${TEAM}/config.toml`, executablePrint: { digest: "d1" }, configPrint: { digest: "d1" } }]);
  });

  it("keeps the first prints of a process across a restart of Ovis, and takes new ones for a new process", () => {
    const file = join(mkdtempSync(join(tmpdir(), "resume-candidates-")), "resume-candidates.json");
    let digest = "d1";
    const deps = { now: () => 1, boot: () => "b", started: (pid: number) => pid * 10, title: () => null, print: (path: string | null) => path === null ? null : { path, size: 1, mtimeMs: 1, ino: 1, digest } };
    new ResumeCandidates(file, deps).observe([yolo], [{ terminal: yolo, launch: launch() }]);
    digest = "d2";
    const again = new ResumeCandidates(file, deps);
    again.observe([yolo], [{ terminal: yolo, launch: launch() }]);
    expect(again.list()[0]!.executablePrint!.digest).toBe("d1");
    const next = terminal("t1", 10, { pid: 12, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
    again.observe([next], [{ terminal: next, launch: launch() }]);
    expect(again.list()[0]!.executablePrint!.digest).toBe("d2");
  });

  it("reads an end only from the exit lines the agent prints last, right above the prompt", () => {
    const codex = { agent: "codex" as const, conversation: THREAD };
    const agy = { agent: "agy" as const, conversation: AGY };
    expect(endedByPerson(codex, `rise% codex\nToken usage: total=10\nTo continue this session, run:\n  codex resume ${THREAD}\nrise%`)).toBe(true);
    expect(endedByPerson(codex, `rise% codex\nDisconnected. No turn is running.\nTo reconnect, run:\n  codex resume ${THREAD}\nrise% `)).toBe(true);
    expect(endedByPerson(agy, `rise% agy\nResume with -c (or command below):\nagy --conversation=${AGY}\nrise%`)).toBe(true);
    // a command line typed, a kill, an error exit and an earlier exit followed by more are none
    expect(endedByPerson(codex, `rise% codex resume ${THREAD} --yolo\nzsh: killed     codex resume ${THREAD} --yolo\nrise%`)).toBe(false);
    expect(endedByPerson(codex, `rise% codex resume ${THREAD}\nrise%`)).toBe(false);
    expect(endedByPerson(codex, `Disconnected from this task. Work may still be running.\nTo reconnect, run:\n  codex resume ${THREAD}\nrise%`)).toBe(false);
    expect(endedByPerson(codex, `To continue this session, run:\n  codex resume ${THREAD}\nrise% codex resume ${THREAD} --yolo\nzsh: killed     codex resume ${THREAD} --yolo\nrise%`)).toBe(false);
    expect(endedByPerson(agy, `rise% agy --conversation=${AGY} --dangerously-skip-permissions\nzsh: killed     agy --conversation=${AGY}\nrise%`)).toBe(false);
  });

  it("auto-resumes a team Codex only in a home listed for it, its safety proven", async () => {
    const team = terminal("t1", 10, { pid: 11, argv: [CODEX] }) as FrontedTerminal;
    const read = { claude: async () => null, codex: async () => THREAD, agy: async () => null, codexHome: async () => "/x/.codex-other" };
    // not listed or not proven: Ovis may not report it, and takes back only a report of its own (ResumeReports)
    expect(await agentResume(team, null, read)).toBe("withdraw");
    expect(await agentResume(team, null, { ...read, codexAutoResume: async () => false })).toBe("withdraw");
    expect(await agentResume(team, null, { ...read, codexAutoResume: async () => true })).toMatchObject({ argv: ["/usr/bin/env", "CODEX_HOME=/x/.codex-other", CODEX, "resume", THREAD] });
  });
});

describe("teamAutoResumeRefusal", () => {
  function setup(config: string) {
    const root = mkdtempSync(join(tmpdir(), "team-home-"));
    const home = join(root, ".codex-team");
    const work = join(root, "work");
    const bin = join(root, "bin");
    for (const dir of [home, work, bin]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(home, "config.toml"), config);
    writeFileSync(join(bin, "codex"), "");
    writeFileSync(join(work, "codex"), "");
    return { home, work, exe: join(bin, "codex") };
  }
  const env = ["HOME=/home/me", "PATH=/usr/bin"];

  it("lets Ovis resume only a listed home whose Codex would report itself in the default one", () => {
    const { home, work, exe } = setup('model = "gpt"\nweb_search = "live"\n[features]\nx = true\n');
    expect(teamAutoResumeRefusal(home, exe, work, env, [home])).toBeNull();
    expect(teamAutoResumeRefusal(home, exe, work, env, [])).toBe("home_not_listed");
    expect(teamAutoResumeRefusal(home, exe, work, null, [home])).toBe("environment_unreadable");
    expect(teamAutoResumeRefusal(home, exe, work, [...env, "CODEX_EXEC_SERVER_URL=ws://x"], [home])).toBe("exec_server");
    expect(teamAutoResumeRefusal(home, join(work, "codex"), work, env, [home])).toBe("executable_writable");
  });

  it("refuses what its config sets that a plain resume may not rebuild or that writes everywhere", () => {
    for (const [config, why] of [
      ['profile = "x"\n', "config_profile"], ['sandbox_mode = "danger-full-access"\n', "full_disk_access"],
      ['model_provider = "p"\n[model_providers.p]\nenv_key = "KEY"\n', "provider_env_key"], ["not toml = = =", "config_unreadable"],
    ] as const) {
      const { home, work, exe } = setup(config);
      expect(teamAutoResumeRefusal(home, exe, work, env, [home]), why).toBe(why);
    }
    const { home, work, exe } = setup(`[sandbox_workspace_write]\nwritable_roots = ["${tmpdir()}"]\n`);
    expect(teamAutoResumeRefusal(home, exe, work, env, [home])).toBe("executable_writable");
  });
});

describe("26R2 regressions", () => {
  const team = terminal("t1", 10, { pid: 11, argv: [CODEX] });
  function reports(allowed: { on: boolean }, ledger?: ResumeLedger) {
    const writes: string[] = [];
    const read = { claude: async () => null, codex: async () => THREAD, agy: async () => null, codexHome: async () => TEAM, codexAutoResume: async () => allowed.on };
    const processes: ResumeProcesses = {
      environ: async () => [`OSC7577_TOKEN=${TOKEN}`], tty: async () => "/dev/pts/4",
      write: (_tty, text) => { writes.push(text.includes("clear=1") ? "clear" : "arm"); return true; },
    };
    const made = new ResumeReports({
      hc: { call: (async (method: string) => method === "terminal.get" ? team : { terminals: [team] }) as never },
      resumeOf: (front, env) => agentResume(front, env, read), processes, now: () => 1796217040_000, started: () => ({ ticks: 110, ms: 1 }),
      ...(ledger ? { own: { read: async () => [], ovisWrote: () => null, ledger } as never } : {}),
    });
    return { made, writes };
  }

  it("takes back the report Ovis wrote for a team Codex once it may no longer resume it, and arms it again when it may", async () => {
    const allowed = { on: true };
    const { made, writes } = reports(allowed);
    await made.sweep();
    allowed.on = false;
    await made.sweep();
    await made.sweep();
    allowed.on = true;
    await made.sweep();
    expect(writes).toEqual(["arm", "clear", "arm"]);
  });

  it("after a restart takes back only a report its ledger says Ovis wrote, never one it did not", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "resume-ledger-")), "resume-reports.json");
    const allowed = { on: true };
    await reports(allowed, new ResumeLedger(file)).made.sweep();
    allowed.on = false;
    const restarted = reports(allowed, new ResumeLedger(file));
    await restarted.made.sweep();
    expect(restarted.writes).toEqual(["clear"]);
    const never = reports(allowed, new ResumeLedger(join(mkdtempSync(join(tmpdir(), "resume-ledger-")), "resume-reports.json")));
    await never.made.sweep();
    expect(never.writes).toEqual([]);
  });

  it("drops the person's candidate of a terminal whose Codex a report brings back now", () => {
    const front = terminal("t1", 10, { pid: 11, argv: [CODEX] }) as FrontedTerminal;
    const candidates = new ResumeCandidates(null, { now: () => 1, boot: () => "b", started: (pid) => pid * 10, title: () => null, print });
    candidates.observe([front], [{ terminal: front, launch: launch({ permission: "default", args: ["resume", THREAD] }) }]);
    candidates.observe([front], [], new Map(), new Set(["t1"]));
    expect(candidates.list()).toEqual([]);
  });

  it("keeps the first home and prints of a process when it moves to another conversation (/new, /resume)", () => {
    let digest = "d1";
    const front = terminal("t1", 10, { pid: 11, argv: [CODEX, "--yolo"] }) as FrontedTerminal;
    const candidates = new ResumeCandidates(null, { now: () => 1, boot: () => "b", started: (pid) => pid * 10, title: () => null,
      print: (path) => path === null ? null : { path, size: 1, mtimeMs: 1, ino: 1, digest } });
    candidates.observe([front], [{ terminal: front, launch: launch() }]);
    digest = "d2";
    const next = "019a7c2e-1b2c-7d3e-8f40-000000000002";
    candidates.observe([front], [{ terminal: front, launch: launch({ conversation: next, args: ["resume", next, "--yolo"], home: null, config: "/u/.codex/config.toml" }) }]);
    expect(candidates.list()).toMatchObject([{ conversation: next, home: TEAM, team: true, executablePrint: { digest: "d1" }, configPrint: { digest: "d1" } }]);
  });

  it("reads an end only above a line that is the shell's own prompt, never above a kill or other output", () => {
    const codex = { agent: "codex" as const, conversation: THREAD };
    const agy = { agent: "agy" as const, conversation: AGY };
    const block = `To continue this session, run:\n  codex resume ${THREAD}`;
    expect(endedByPerson(codex, `rise% codex --yolo\n${block}\nrise%`)).toBe(true);
    expect(endedByPerson(codex, `rise% codex --yolo\n${block}\nzsh: killed     codex --yolo`)).toBe(false);
    expect(endedByPerson(codex, `rise% codex --yolo\n${block}\nSegmentation fault`)).toBe(false);
    expect(endedByPerson(agy, `rise% agy --conversation=${AGY}\nResume with -c (or command below):\nagy --conversation=${AGY}\nzsh: killed     agy`)).toBe(false);
    expect(endedByPerson(agy, `rise% agy --conversation=${AGY}\nResume with -c (or command below):\nagy --conversation=${AGY}\nrise%`)).toBe(true);
  });
});

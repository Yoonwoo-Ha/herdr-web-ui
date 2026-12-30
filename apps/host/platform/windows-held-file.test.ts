import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as herdr from "../herdr/client.ts";
import { ompTranscriptPath } from "../panes/transcript-paths.ts";
import { ompHeldOpen, ompPaneRoute, ompRouteTranscript, windowsOmpHeld, type OmpRoute } from "../agents/omp/omp.ts";
import { forgetWindowsHeldFile, windowsHeldFile } from "./windows-held-file.ts";
import type { ProcessRow } from "./windows-processes.ts";

type Holders = NonNullable<Parameters<typeof windowsOmpHeld>[1]>;

describe("Windows omp ownership", () => {
  let root: string, dir: string, route: OmpRoute & { paneId: string };
  const owner = { pid: process.pid + 1, started: 1n };
  const peer = { pid: process.pid + 2, started: 2n };
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "omp-rm-")));
    dir = join(root, "store");
    mkdirSync(dir);
    route = { paneId: root, pids: [owner.pid, peer.pid], askedAt: Date.now(), environOf: () => undefined, launchDir: null,
      layout: { sessions: dir, terminalSessions: root, depth: 1 } };
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  function transcript(name: string, cwd = root): string {
    const path = join(dir, `${name}.jsonl`);
    writeFileSync(path, JSON.stringify({ type: "session", cwd }));
    return path;
  }
  async function bound(holders: Holders) {
    return ompRouteTranscript(await windowsOmpHeld({ ...route }, holders), root);
  }
  it.each(["closed", "shared"])("refuses a cached transcript whose handle becomes %s during the rest query", async (state) => {
    const mine = transcript("mine");
    const other = transcript("other");
    const foreign = { pid: process.pid + 3, started: 3n };
    expect(await bound(paths => paths.includes(mine) ? [owner] : [])).toBe(mine);
    let changed = false;
    expect(await bound(paths => {
      if (paths.includes(other)) changed = true;
      if (!paths.includes(mine)) return [];
      if (!changed) return [owner];
      return state === "closed" ? [] : [owner, foreign];
    })).toBeNull();
  });
  it.each(["closed", "shared"])("refuses a transcript found on a cold scan whose handle becomes %s during the rest query", async (state) => {
    const mine = transcript("mine");
    // older than the newest 32 the first pass asks about: the rest is only queried after the positive answer
    utimesSync(mine, 3, 3);
    for (let i = 0; i < 32; i++) utimesSync(transcript(`filler-${i}`), 2, 2);
    const later = transcript("later");
    utimesSync(later, 1, 1);
    const foreign = { pid: process.pid + 3, started: 3n };
    let changed = false;
    expect(await bound(paths => {
      if (paths.includes(later)) changed = true;
      if (!paths.includes(mine)) return [];
      if (!changed) return [owner];
      return state === "closed" ? [] : [owner, foreign];
    })).toBeNull();
  });
  it("does not wait past its 12 s for a query begun shortly before their end", async () => {
    const mine = transcript("mine");
    let passed = 0, queries = 0;
    const now = performance.now.bind(performance);
    using _clock = spyOn(performance, "now").mockImplementation(() => now() + passed);
    const asked = bound(() => {
      if (++queries > 1) return new Promise(() => {});
      passed = 11_950;
      return [owner];
    });
    expect(await Promise.race([asked, Bun.sleep(2000).then(() => "still waiting")])).toBeNull();
    expect(queries).toBe(2);
    passed = 0;
    expect(await bound(async paths => paths.includes(mine) ? [owner] : []), "a look in time finds it").toBe(mine);
  });
  it("scans for the resumed transcript when the cached file query fails", async () => {
    const mine = transcript("mine");
    utimesSync(mine, 1, 1);
    for (let i = 0; i < 33; i++) utimesSync(transcript(`filler-${i}`), 2, 2);
    const resumed = transcript("resumed");
    utimesSync(resumed, 3, 3);
    expect(await bound(paths => paths.includes(mine) ? [owner] : [])).toBe(mine);
    expect(await bound(paths => paths.length === 1 && paths[0] === mine ? null :
      paths.includes(resumed) ? [owner] : [])).toBe(resumed);
  });
  it("proves the newly held transcript after omp resumes in the same process", async () => {
    const mine = transcript("mine");
    expect(await bound(paths => paths.includes(mine) ? [owner] : [])).toBe(mine);
    const resumed = transcript("resumed");
    expect(await bound(paths => paths.includes(resumed) ? [owner] : [])).toBe(resumed);
  });
  it("refuses a second transcript added since the last proof even when it has a foreign holder", async () => {
    const mine = transcript("mine");
    expect(await bound(paths => paths.includes(mine) ? [owner] : [])).toBe(mine);
    const other = transcript("other");
    const foreign = { pid: process.pid + 3, started: 3n };
    expect(await bound(paths => [...(paths.includes(mine) ? [owner] : []), ...(paths.includes(other) ? [peer, foreign] : [])])).toBeNull();
  });
  it("rejects a transcript shared with a foreign holder, but permits the bridge's own handle", async () => {
    const file = transcript("shared");
    const shared = (pid: number) => bound(() => [owner, { pid, started: 3n }]);
    expect(await shared(process.pid)).toBe(file);
    expect(await shared(process.pid + 3)).toBeNull();
  });
  it("rejects two held sessions across pane PIDs even when only one header matches the cwd", async () => {
    const mine = transcript("mine"), other = transcript("other", dir);
    expect(await bound(paths => [...(paths.includes(mine) ? [owner] : []), ...(paths.includes(other) ? [peer] : [])])).toBeNull();
  });
  it("refuses a second file acquired while the first file is being rechecked", async () => {
    const mine = transcript("mine"), other = transcript("other");
    let visits = 0;
    expect(await bound(paths => {
      if (paths.length === 1 && paths[0] === mine) visits++;
      return paths.includes(mine) || (visits >= 2 && paths.includes(other)) ? [owner] : [];
    })).toBeNull();
  });
  it("finds a held recent file in an over-cap store without binding a held file outside the newest 1024", async () => {
    const old = transcript("old");
    utimesSync(old, 1, 1);
    for (let i = 0; i < 1023; i++) transcript(`filler-${i}`);
    const recent = transcript("recent");
    expect(await bound(paths => paths.includes(recent) ? [owner] : [])).toBe(recent);
    // a held file outside the newest 1024 still makes the pane's sessions ambiguous
    expect(await bound(paths => paths.includes(recent) || paths.includes(old) ? [owner] : [])).toBeNull();
    expect(await bound(paths => paths.includes(old) ? [owner] : [])).toBeNull();
  });
});

describe("Windows omp pane route", () => {
  let root: string, own: string, other: string;
  const paneId = "omp-win-test";
  const pid = 7431;
  let argv: string[];
  let restore: () => void;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "omp-win-")));
    const dir = join(root, "sessions");
    own = join(dir, "a.jsonl");
    other = join(dir, "b.jsonl");
    mkdirSync(dir);
    for (const file of [own, other]) writeFileSync(file, JSON.stringify({ type: "session", version: 3, cwd: root }) + "\n");
    argv = ["omp.exe", "--session-dir", dir];
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    if (!platform) throw new Error("expected a process platform");
    const sample = spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: paneId, shell_pid: 7430, foreground_process_group_id: pid,
      foreground_processes: [{ name: "omp.exe", pid, argv, argv0: "omp.exe", cwd: root, cmdline: null }],
    });
    Object.defineProperty(process, "platform", { value: "win32" });
    restore = () => {
      Object.defineProperty(process, "platform", platform);
      sample.mockRestore();
    };
  });
  afterEach(() => {
    restore();
    forgetWindowsHeldFile(paneId);
    rmSync(root, { recursive: true, force: true });
  });
  async function resolve(holders: Holders) {
    const route = await ompPaneRoute(paneId);
    if (!route || route === "unproved") throw new Error("expected a Windows candidate layout");
    return ompRouteTranscript(await ompHeldOpen(route, true, holders), root);
  }
  it("rechecks an unchanged Windows pane's transcript with only three Restart Manager queries", async () => {
    let queries = 0;
    const holders: Holders = paths => {
      queries++;
      return paths.includes(own) ? [{ pid, started: 1n }] : [];
    };
    expect(await resolve(holders)).toBe(own);
    queries = 0;
    expect(await resolve(holders)).toBe(own);
    expect(queries).toBe(3);
  });
  it("rediscovers the transcript when the same PID and path have a new creation FILETIME", async () => {
    expect(await resolve(paths => paths.includes(own) ? [{ pid, started: 1n }] : [])).toBe(own);
    let rediscovered = false;
    expect(await resolve(paths => {
      if (paths.includes(own) && paths.includes(other)) rediscovered = true;
      return paths.includes(own) ? [{ pid, started: 2n }] : [];
    })).toBe(own);
    expect(rediscovered).toBe(true);
  });
  it("binds a supervised child even when the launcher's cwd differs, and rejects other process generations", async () => {
    const exe = join(root, "omp.exe");
    argv[0] = exe;
    const cwd = join(root, "project");
    mkdirSync(cwd);
    writeFileSync(own, JSON.stringify({ type: "session", version: 3, cwd }) + "\n");
    const born = Date.now() - 10_000;
    const child = pid + 1;
    const launcher = { pid, parent: 7430, path: exe, commandLine: `"${exe}"`, started: born - 100 };
    const worker = { pid: child, parent: pid, path: exe, commandLine: `"${exe}" --session-dir "${join(root, "sessions")}" __omp_supervised "${exe}"`, started: born };
    const bind = async (rows: ProcessRow[], birth = born) => {
      const route = await ompPaneRoute(paneId, undefined, async () => rows);
      if (!route || route === "unproved") throw new Error("expected a Windows candidate layout");
      const held = await ompHeldOpen(route, true, paths => paths.includes(own) ? [{ pid: child, started: (BigInt(birth) + 11_644_473_600_000n) * 10_000n }] : []);
      return ompRouteTranscript(held, root);
    };
    expect(await bind([launcher, worker])).toBe(own);
    expect(await bind([launcher, worker], born + 1)).toBeNull();
    expect(await bind([{ ...launcher, started: born + 1 }, worker])).toBeNull();
    expect(await bind([launcher, { ...worker, parent: 123 }])).toBeNull();
    expect(await bind([launcher, { ...worker, commandLine: `"${exe}"` }])).toBeNull();
    expect(await bind([launcher, { ...worker, path: join(root, "other", "omp.exe") }])).toBeNull();
  });
  it("binds only the JSONL held by the Windows pane's own omp, never its newer same-cwd sibling", async () => {
    const heldByPane = (held: string[], started: bigint) => resolve(paths => [
      ...(paths.some(path => held.includes(path)) ? [{ pid, started }] : []),
      ...(paths.includes(other) ? [{ pid: pid + 1, started }] : []),
    ]);
    const before = BigInt(Date.now() - 60_000 + 11_644_473_600_000) * 10_000n;
    expect(await heldByPane([own], before)).toBe(own);
    expect(await heldByPane([], before)).toBeNull();
    expect(await heldByPane([own, other], before)).toBeNull();
    expect(await heldByPane([own], before + 1_200_000_000n)).toBeNull();
    expect(await resolve(paths =>
      paths.includes(own) ? [{ pid, started: paths.length === 1 ? before + 1n : before }] : [])).toBeNull();
    expect(await resolve(paths => paths[0] === other ? null : [{ pid, started: before }])).toBeNull();
    expect(await resolve(paths => {
      if (paths.length === 1 && paths[0] === own) {
        renameSync(own, `${own}.previous`);
        writeFileSync(own, JSON.stringify({ type: "session", cwd: root }));
      }
      return paths.includes(own) ? [{ pid, started: before }] : [];
    })).toBeNull();
  });
});

it("keeps a herdr-reported Windows profile transcript when the process supplies no argv", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "omp-win-report-")));
  const dir = join(home, ".omp", "profiles", "work", "agent", "sessions", "project");
  const path = join(dir, "reported.jsonl");
  const profile = process.env["USERPROFILE"];
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const sample = spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: "t1", foreground_processes: [{ pid: 7431, name: "omp.exe" }] });
  const agent = spyOn(herdr, "agentGet").mockResolvedValue({
    agent_status: "idle", focused: true, pane_id: "t1", revision: 1, tab_id: "t1", terminal_id: "t1", workspace_id: "w1",
    agent_session: { agent: "omp", kind: "path", value: path, source: "integration" },
  });
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, JSON.stringify({ type: "session", cwd: home }));
    process.env["USERPROFILE"] = home;
    Object.defineProperty(process, "platform", { value: "win32" });
    expect((await ompTranscriptPath("t1", home)).path).toBe(path);
  } finally {
    Object.defineProperty(process, "platform", platform);
    if (profile === undefined) delete process.env["USERPROFILE"]; else process.env["USERPROFILE"] = profile;
    agent.mockRestore();
    sample.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});

describe("one pane holding several related files", () => {
  it("rechecks the root and the workers, including after a cached single-file hit", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "related-rollouts-")));
    try {
      const parent = join(root, "parent.jsonl"), child = join(root, "child.jsonl");
      for (const file of [parent, child]) writeFileSync(file, "{}");
      const owner = { pid: process.pid + 1, started: 1n }, other = { pid: process.pid + 2, started: 2n };
      const read = (holders: Holders, choose = (_paths: readonly string[]) => parent) =>
        windowsHeldFile({ sessions: root, depth: 1 }, [owner.pid, other.pid], Date.now(), root, holders, undefined, choose);
      expect((await read(files => files.includes(parent) ? [owner] : []))?.name).toBe(parent);
      expect((await read(() => [owner]))?.name).toBe(parent);
      for (const lost of [child, parent]) {
        let checks = 0;
        expect(await read(files => files.length === 1 && files[0] === lost && ++checks > 1 ? [] : [owner])).toBeNull();
      }
      expect(await read(files => files.length > 1 ? [owner, other] : [files[0] === parent ? owner : other])).toBeNull();
      let calls = 0;
      expect(await read(() => [owner], () => ++calls === 1 ? parent : child)).toBeNull();
      expect(calls).toBe(2);
    } finally { forgetWindowsHeldFile(root); rmSync(root, { recursive: true, force: true }); }
  });
});

it("rechecks a Windows group without bisecting the store again and discovers changed workers", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "related-refresh-")));
  try {
    const names = Array.from({ length: 100 }, (_, i) => join(root, i + ".jsonl"));
    for (const path of names) writeFileSync(path, "{}");
    const parent = names[0]!, child = names[1]!, next = names[2]!;
    const owner = { pid: process.pid + 1, started: 1n };
    const read = async (held: string[]) => {
      const probes: (readonly string[])[] = [];
      const file = await windowsHeldFile({ sessions: root, depth: 1 }, [owner.pid], Date.now(), root, paths => {
        probes.push(paths);
        return paths.some(path => held.includes(path)) ? [owner] : [];
      }, undefined, paths => paths.length === held.length && paths.every(path => held.includes(path)) ? parent : null);
      expect(file?.name).toBe(parent);
      for (const path of held) expect(probes.filter(paths => paths.length === 1 && paths[0] === path).length).toBeGreaterThanOrEqual(2);
      return probes.length;
    };
    const cold = await read([parent, child]);
    const warm = await read([parent, child]);
    expect(warm).toBeLessThan(cold);
    expect(warm).toBe(5);
    await read([parent, next]);
    await read([parent, next, child]);
    renameSync(next, next + ".old");
    writeFileSync(next, "{}");
    await read([parent, next, child]);
    await read([parent]);
  } finally { forgetWindowsHeldFile(root); rmSync(root, { recursive: true, force: true }); }
});

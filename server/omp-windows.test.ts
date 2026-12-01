import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as herdr from "./herdr/client.ts";
import { ompTranscriptPath } from "./conversation.ts";
import { ompHeldOpen, ompPaneRoute, ompRouteTranscript, type OmpRoute } from "./omp.ts";
import { windowsOmpHeld } from "./omp-windows.ts";

describe("Windows omp ownership", () => {
  let root: string, dir: string, route: OmpRoute;
  const owner = { pid: process.pid + 1, started: 1n };
  const peer = { pid: process.pid + 2, started: 2n };
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "omp-rm-")));
    dir = join(root, "store");
    mkdirSync(dir);
    route = { pids: [owner.pid, peer.pid], askedAt: Date.now(), environOf: () => undefined, launchDir: null,
      layout: { sessions: dir, terminalSessions: root, depth: 1 } };
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  function transcript(name: string, cwd = root): string {
    const path = join(dir, `${name}.jsonl`);
    writeFileSync(path, JSON.stringify({ type: "session", cwd }));
    return path;
  }
  async function bound(holders: NonNullable<Parameters<typeof windowsOmpHeld>[1]>) {
    return ompRouteTranscript(await windowsOmpHeld(route, holders), root);
  }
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
    expect(await bound(paths => paths.includes(old) ? [owner] : [])).toBeNull();
    // a held file outside the newest 1024 still makes the pane's sessions ambiguous
    expect(await bound(paths => paths.includes(recent) || paths.includes(old) ? [owner] : [])).toBeNull();
  });
});

it("binds only the JSONL held by the Windows pane's own omp, never its newer same-cwd sibling", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omp-win-")));
  const dir = join(root, "sessions");
  const own = join(dir, "a.jsonl"), other = join(dir, "b.jsonl");
  const pid = 7431;
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const sample = spyOn(herdr, "paneProcessInfo").mockResolvedValue({
    pane_id: "t1", shell_pid: 7430, foreground_process_group_id: pid,
    foreground_processes: [{ name: "omp.exe", pid, argv: ["omp.exe", "--session-dir", dir], argv0: "omp.exe", cwd: root, cmdline: null }],
  });
  try {
    mkdirSync(dir);
    for (const file of [own, other]) writeFileSync(file, JSON.stringify({ type: "session", version: 3, cwd: root }) + "\n");
    Object.defineProperty(process, "platform", { value: "win32" });
    const route = await ompPaneRoute("t1");
    const resolve = async (held: string[], started: bigint) => {
      if (!route || route === "unproved") return null;
      const listed = await ompHeldOpen(route, true, (paths) => [
        ...(paths.some(path => held.includes(path)) ? [{ pid, started }] : []),
        ...(paths.includes(other) ? [{ pid: pid + 1, started }] : []),
      ]);
      return ompRouteTranscript(listed, root);
    };
    const before = BigInt(Date.now() - 60_000 + 11_644_473_600_000) * 10_000n;
    expect(await resolve([own], before)).toBe(own);
    expect(await resolve([], before)).toBeNull();
    expect(await resolve([own, other], before)).toBeNull();
    expect(await resolve([own], before + 1_200_000_000n)).toBeNull();
    if (!route || route === "unproved") throw new Error("expected a Windows candidate layout");
    const replaced = await ompHeldOpen(route, true, paths =>
      paths.includes(own) ? [{ pid, started: paths.length === 1 ? before + 1n : before }] : []);
    expect(ompRouteTranscript(replaced, root)).toBeNull();
    const failed = await ompHeldOpen(route, true, paths => paths[0] === other ? null : [{ pid, started: before }]);
    expect(ompRouteTranscript(failed, root)).toBeNull();
    const swapped = await ompHeldOpen(route, true, paths => {
      if (paths.length === 1 && paths[0] === own) {
        renameSync(own, join(dir, "previous"));
        writeFileSync(own, JSON.stringify({ type: "session", cwd: root }));
      }
      return paths.includes(own) ? [{ pid, started: before }] : [];
    });
    expect(ompRouteTranscript(swapped, root)).toBeNull();
  } finally {
    Object.defineProperty(process, "platform", platform);
    sample.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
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

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CoreResumeWords, parseResumeWords } from "./resume-words.ts";
import { coreStateFolder } from "../../../packages/hc/core-socket.ts";

const CODEX = "/opt/codex/bin/codex";
const THREAD = "01a27054-aeb0-7bb3-82aa-edc3fe413c7c";
// as hc 0.1.23 keeps them (captured 2026-12-14, Codex 0.177.4): a command naming its process, and a clear
const state = (words: Record<string, unknown>, address = "t1n") => JSON.stringify({ next_id: 9, terminals: { [address]: { address, pid: 100, resume: { token: "x", words } } } });
const report = (pid: number, start: number, time: number, thread = THREAD) => ({ [pid]: { time, offset: 1, record: { owner: { pid, start }, ancestors: [], argv: [CODEX, "resume", thread], reported_cwd: "/w", owner_cwd: null, gone_since: null } } });
const clear = (pid: number, time: number) => ({ [pid]: { time, offset: 2, record: null } });

describe("local patch 15: hc's resume words", () => {
  it("reads a command with the process it names, and a clear", () => {
    const words = parseResumeWords(state({ ...report(41, 253764450, 1797180947), ...clear(42, 1797181012) }))!;
    expect(words.get("t1n")).toEqual([
      { pid: 41, time: 1797180947, record: { ownerPid: 41, ownerStart: 253764450, argv: [CODEX, "resume", THREAD], cwd: "/w" } },
      { pid: 42, time: 1797181012, record: null },
    ]);
  });

  it("reads none where a terminal keeps no report, and nothing it does not know the shape of", () => {
    expect(parseResumeWords(JSON.stringify({ terminals: { t1: { address: "t1", resume: null } } }))!.get("t1")).toEqual([]);
    // a terminal whose words are not as hc writes them is unknown, not empty
    expect(parseResumeWords(state({ 41: { time: "soon", record: null } }))!.get("t1n")).toBeNull();
    expect(parseResumeWords(state({ 41: { time: 1, record: { argv: [CODEX] } } }))!.get("t1n")).toBeNull();
    expect(parseResumeWords("{ cut")).toBeNull();
    expect(parseResumeWords(JSON.stringify({ terminals: 3 }))).toBeNull();
  });

  it("reads a resume that is no object as unknown, and one with no words as no report", () => {
    const of = (resume: unknown) => parseResumeWords(JSON.stringify({ terminals: { t1: { address: "t1", resume } } }))!.get("t1");
    for (const resume of ["kept", 3, [], [{ words: {} }], true]) expect([resume, of(resume)]).toEqual([resume, null]);
    expect(of(null)).toEqual([]);
    expect(of({})).toEqual([]);
    expect(of({ token: "x", words: null })).toEqual([]);
    expect(of({ token: "x", words: {} })).toEqual([]);
  });

  it("finds hc's state folder as hc does, never on Windows", () => {
    expect(coreStateFolder({ env: { XDG_STATE_HOME: "/s" }, platform: "linux", home: "/h" })).toBe("/s/herdr-core/default");
    expect(coreStateFolder({ env: { HC_SESSION: "lab" }, platform: "linux", home: "/h" })).toBe("/h/.local/state/herdr-core/lab");
    expect(coreStateFolder({ env: {}, platform: "win32", home: "C:\\h" })).toBeNull();
  });
});

describe("local patch 15: CoreResumeWords", () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "ovis-resume-words-"));
    writeFileSync(join(folder, "core.json"), JSON.stringify({ id: "core-a", name: "pc" }));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const file = () => join(folder, "terminals.json");
  const settle = (seconds = 10) => { const past = Date.now() / 1000 - seconds; utimesSync(file(), past, past); };

  it("reads the words of the core it reached only", async () => {
    writeFileSync(file(), state(report(41, 7, 1000)));
    expect(await new CoreResumeWords(folder, async () => "core-a").read()).toMatchObject({ kind: "read" });
    // another core's state, a core that named none, no file, no folder: unknown, never a terminal without words
    expect(await new CoreResumeWords(folder, async () => "core-b").read()).toEqual({ kind: "unknown", why: "another core's state" });
    expect((await new CoreResumeWords(folder, async () => null).read()).kind).toBe("unknown");
    expect((await new CoreResumeWords(folder, async () => { throw new Error("gone"); }).read()).kind).toBe("unknown");
    expect((await new CoreResumeWords(null, async () => "core-a").read()).kind).toBe("unknown");
    rmSync(file());
    expect(await new CoreResumeWords(folder, async () => "core-a").read()).toEqual({ kind: "unknown", why: "no terminals.json" });
    writeFileSync(file(), "{ cut");
    expect(await new CoreResumeWords(folder, async () => "core-a").read()).toEqual({ kind: "unknown", why: "not in hc's shape" });
  });

  it("keeps a terminal in no shape read here, and one hc keeps no state of, apart from one with no report", async () => {
    writeFileSync(file(), JSON.stringify({ terminals: { t1n: { address: "t1n", resume: { words: { 41: { time: "soon", record: null } } } }, t2: { address: "t2", resume: null } } }));
    const read = await new CoreResumeWords(folder, async () => "core-a").read();
    if (read.kind !== "read") throw new Error(read.why);
    expect(read.words("t1n")).toBeNull();
    expect(read.words("t9")).toBeNull();
    expect(read.words("t2")).toEqual([]);
  });

  it("uses no kept read once the folder names another core", async () => {
    writeFileSync(file(), state(report(41, 7, 1000)));
    settle();
    let core = "core-a";
    const words = new CoreResumeWords(folder, async () => core);
    expect((await words.read()).kind).toBe("read");
    // the core restarted as another with the same terminals file left: neither the kept read nor the file is its
    writeFileSync(join(folder, "core.json"), JSON.stringify({ id: "core-b", name: "pc" }));
    expect(await words.read()).toEqual({ kind: "unknown", why: "another core's state" });
    core = "core-b";
    expect((await words.read()).kind).toBe("read");
    writeFileSync(join(folder, "core.json"), JSON.stringify({ id: "core-a", name: "pc" }));
    expect(await words.read()).toEqual({ kind: "unknown", why: "another core's state" });
  });

  it("reads a file replaced by one of the same size again, and keeps no read of a file still being written", async () => {
    const words = new CoreResumeWords(folder, async () => "core-a");
    const pidOf = async () => { const read = await words.read(); return read.kind === "read" ? read.words("t1n")?.[0]?.pid : read.why; };
    writeFileSync(file(), state(report(41, 7, 1000)));
    settle();
    expect(await pidOf()).toBe(41);
    // replaced (a new inode) with the same length and an old time: read again
    const next = join(folder, "next.json");
    writeFileSync(next, state(report(42, 7, 1000)));
    renameSync(next, file());
    settle();
    expect(await pidOf()).toBe(42);
    // a settled file written over in place with the same length, as hc writes it: its new time tells it
    writeFileSync(file(), state(report(43, 7, 1000)));
    expect(await pidOf()).toBe(43);
    // two writes within the clock's tick may leave size and times alone: a read of a file this fresh is not kept
    writeFileSync(file(), state(report(44, 7, 1000)));
    const fresh = new CoreResumeWords(folder, async () => "core-a");
    const read = await fresh.read();
    expect(read.kind === "read" ? read.words("t1n")?.[0]?.pid : null).toBe(44);
    writeFileSync(file(), state(report(45, 7, 1000)));
    const again = await fresh.read();
    expect(again.kind === "read" ? again.words("t1n")?.[0]?.pid : null).toBe(45);
  });
});

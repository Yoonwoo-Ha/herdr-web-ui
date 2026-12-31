import { Database } from "bun:sqlite";
import { expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { itself } from "../../../packages/agents/homes.fixture.ts";
import { records } from "../../../packages/agents/opencode/records.ts";
import { heldBy } from "./next-held.ts";

/** The two stores belong only to the child. No terminal or server of the developer is used. */
const linux = it.skipIf(process.platform !== "linux");
linux("an OpenCode report selects its row in the private TUI or service database, never a missing or duplicate row", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-foreground-")), host = join(dir, "service.db"), data = join(dir, "data"), own = join(data, "opencode", "opencode.db");
  const before = process.env["OPENCODE_DB"];
  mkdirSync(join(data, "opencode"), { recursive: true });
  const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 15000)"], { env: { HOME: dir, XDG_DATA_HOME: data } });
  try {
    itself(child);
    process.env["OPENCODE_DB"] = host;
    const running = { folder: "/shop", processes: [{ pid: child.pid, argv: ["opencode"] }], session: null };
    const read = (id: string) => heldBy("opencode", "p", { ...running, report: { agent: "opencode", source: "herdr:opencode", kind: "id", value: id } }, "herdr", true);
    expect(await read("ses_a")).toBeNull();
    for (const [path, id] of [[own, "ses_a"], [host, "ses_b"]] as const) {
      using db = new Database(path);
      db.run("CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, parent_id TEXT, time_updated INTEGER, revert TEXT)");
      db.run("INSERT INTO session_v2 (id, directory) VALUES (?, '/shop'), ('ses_copy', '/shop')", [id]);
      db.run("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT)");
      db.run("INSERT INTO session_message VALUES ('msg_a', ?, 'user', 1, ?)", [id, JSON.stringify({ text: id })]);
    }
    expect(await read("ses_a")).toBe(`${own}#ses_a`);
    expect(await read("ses_b")).toBe(`${host}#ses_b`);
    expect(await read("ses_copy")).toBeNull();
    expect(await read("ses_missing")).toBeNull();
    expect(await records.of(running)).toContain(`${own}#ses_a`);
    expect((await records.read(await read("ses_a") as string))!.entries).toMatchObject([{ type: "user", text: "ses_a" }]);
  } finally {
    if (before === undefined) delete process.env["OPENCODE_DB"]; else process.env["OPENCODE_DB"] = before;
    child.kill(); await child.exited; rmSync(dir, { recursive: true, force: true });
  }
});

linux("the live Claude session overrides a stale hook and follows the process across a resume", async () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-foreground-"));
  const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 15000)"], { env: { HOME: dir, CLAUDE_CONFIG_DIR: dir } });
  try {
    const { pid } = itself(child), a = crypto.randomUUID(), b = crypto.randomUUID();
    const procStart = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
    const note = (sessionId: string, start = procStart): void => writeFileSync(join(dir, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId, procStart: start, kind: "interactive", cwd: "/shop" }));
    const path = (id: string): string => join(dir, "projects", "-shop", `${id}.jsonl`);
    mkdirSync(join(dir, "sessions"));
    mkdirSync(join(dir, "projects", "-shop"), { recursive: true });
    for (const sessionId of [a, b]) writeFileSync(path(sessionId), JSON.stringify({ type: "user", sessionId, cwd: "/shop", message: { content: "An identical prompt" } }) + "\n");
    const read = () => heldBy("claude", "p", { folder: "/shop", processes: [{ pid, argv: ["claude"] }], session: b }, "herdr-core", true);
    note(a);
    expect(await read()).toBe(path(a));
    note(b);
    expect(await read()).toBe(path(b));
    note(a, "1");
    expect(await read()).toBeUndefined();
  } finally { child.kill(); await child.exited; rmSync(dir, { recursive: true, force: true }); }
});

it("takes a Pi of which nothing is told for one without a proof, and one whose report does not hold for a conflict", async () => {
  const running = { folder: "/shop", processes: [], session: null }, report = { agent: "pi", source: "herdr:pi", kind: "path", value: "/nowhere/a.jsonl" };
  const read = (more: object) => heldBy("pi", "p", { ...running, ...more }, "herdr", true);
  expect([await read({}), await read({ report })]).toEqual([undefined, null]);
});

linux("a file that the foreground Codex closes while its open ones are read leaves its rollout proven, and one whose files are never all read proves none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codex-closes-")), sessions = join(dir, "sessions"), id = crypto.randomUUID(), path = join(sessions, `rollout-2026-12-20T10-20-30-${id}.jsonl`);
  mkdirSync(sessions);
  writeFileSync(path, JSON.stringify({ type: "session_meta", payload: { id, source: "cli" } }) + "\n");
  const child = Bun.spawn([process.execPath, "-e", 'require("node:fs").openSync(process.env.FILE,"r"); console.log("ready");setTimeout(() => {}, 15000)'], { env: { HOME: dir, CODEX_HOME: dir, FILE: path }, stdout: "pipe" });
  try {
    await child.stdout.getReader().read();
    const real = fs.readdirSync, folder = `/proc/${child.pid}/fd`;
    // a number that stands in the listing, and is no file any more as its name is asked for
    for (const [times, claim] of [[1, path], [Infinity, null]] as const) {
      let looks = 0;
      using _listed = spyOn(fs, "readdirSync").mockImplementation(((at: string, ...more: []) => { const all = real(at, ...more); return at === folder && looks++ < times ? [...all, "99999"] : all; }) as typeof fs.readdirSync);
      expect([times, await heldBy("codex", "p", { folder: "/shop", processes: [{ pid: child.pid, argv: ["codex"] }], session: null }, "herdr-core", true)]).toEqual([times, claim]);
      expect(looks).toBeGreaterThan(1);
    }
  } finally { child.kill(); await child.exited; rmSync(dir, { recursive: true, force: true }); }
});

linux("an open rollout belongs to the foreground Codex, never to another viewer of its daemon", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codex-foreground-")), sessions = join(dir, "sessions");
  mkdirSync(sessions);
  const make = (): string => {
    const id = crypto.randomUUID(), path = join(sessions, `rollout-2026-12-20T10-20-30-${id}.jsonl`);
    writeFileSync(path, JSON.stringify({ type: "session_meta", payload: { id, source: "cli" } }) + "\n");
    return path;
  };
  const a = make(), b = make();
  for (const paths of [[a], [a, b]]) {
    const child = Bun.spawn([process.execPath, "-e", 'import {openSync} from "node:fs"; for (const name of JSON.parse(process.env.FILES)) openSync(name,"r"); console.log("ready");setTimeout(() => {}, 15000)'], {
      env: { HOME: dir, CODEX_HOME: dir, FILES: JSON.stringify(paths) }, stdout: "pipe",
    });
    try {
      await child.stdout.getReader().read();
      const read = (argv: string[]) => heldBy("codex", "p", { folder: "/shop", processes: [{ pid: child.pid, argv }], session: null }, "herdr-core", true);
      expect(await read(["codex"])).toEqual(paths.length === 1 ? a : { among: paths });
      expect(await read(["codex", "app-server"])).toBeUndefined();
    } finally { child.kill(); await child.exited; }
  }
  rmSync(dir, { recursive: true, force: true });
});

linux("the foreground DeepSeek Harness is in the session whose lock it holds, and once it has let go of that the screen tells whether it still is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dsh-foreground-")), shim = ["node", "/usr/lib/node_modules/@deepseek-harness-tui/dsh-tui/lib/host-entry.js"];
  const make = (version: number): { lock: string; log: string } => {
    const id = crypto.randomUUID(), folder = join(dir, "sessions", "shop", id), log = join(folder, "session.v4.jsonl.zstd"), lock = join(folder, "session.lock");
    mkdirSync(folder, { recursive: true });
    writeFileSync(log, Bun.zstdCompressSync(JSON.stringify({ type: "session", version, id, cwd: "/shop", delegationDepth: 0 }) + "\n"));
    writeFileSync(lock, "");
    return { lock, log };
  };
  const own = make(4), next = make(5);
  // it takes the lock that it is told of in place of the one before, or none
  const child = Bun.spawn([process.execPath, "-e", `
    const { openSync, closeSync } = require("node:fs"); let held;
    require("node:readline").createInterface({ input: process.stdin }).on("line", (lock) => { if (held !== undefined) closeSync(held); held = lock ? openSync(lock, "r") : undefined; console.log("done"); });
  `], { env: { HOME: dir, DSH_HOME: dir }, stdin: "pipe", stdout: "pipe" }), said = child.stdout.getReader();
  const takes = async (lock: string): Promise<void> => { void child.stdin.write(`${lock}\n`); await child.stdin.flush(); await said.read(); };
  try {
    const read = (argv = shim) => heldBy("dsh-tui", "p", { folder: "/shop", processes: [{ pid: child.pid, argv }], session: null }, "herdr", true);
    await takes("");
    expect(await read()).toBeUndefined();
    await takes(own.lock);
    expect([await read(), await read(["node", "server.js"])]).toEqual([own.log, undefined]);
    await takes("");
    expect(await read()).toEqual({ among: [own.log] });
    // that one is written in another way: none before it may stand in its place
    await takes(next.lock);
    expect(await read()).toBeNull();
  } finally { child.kill(); await child.exited; rmSync(dir, { recursive: true, force: true }); }
});

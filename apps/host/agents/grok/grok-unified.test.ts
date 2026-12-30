import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import capture from "../../fixtures/grok/unified-2.0.13.json";
import * as herdr from "../../herdr/client.ts";
import { ConversationUnavailable, HistoryChanged, paneConversation } from "../../panes/conversation.ts";
import { heldBy } from "../../panes/next-held.ts";
import { forgetTranscriptState } from "../../panes/transcript-state.ts";
import { resolveGrokStore } from "./grok-store.ts";
import { grokUnifiedPage } from "./grok-unified.ts";

const session = capture.manifest.sessionId;
const pane: HerdrPane = {
  pane_id: "grok-unified", agent: "grok", agent_status: "ready", cwd: "/tmp/sample", focused: true,
  revision: 1, tab_id: "tab", terminal_id: "terminal", workspace_id: "workspace",
};

test.skipIf(process.platform !== "linux")("Chat follows only the foreground Grok Build 2.0 lease and its active SQLite root", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "grok-unified-")));
  const host = join(home, "agent-host");
  const path = join(host, "sessions", session, "session.sqlite");
  const lock = join(host, "session-leases", session + ".lock");
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(dirname(lock));
  const db = new Database(path);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);
    CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);`);
  const manifest = (root: string, sessionId = session) => db.run("INSERT INTO ItemTable VALUES (?, ?)",
    ["agentHost:sessionManifest", JSON.stringify({ ...capture.manifest, sessionId, latestRootBlobIdHex: root })]);
  manifest(capture.manifest.latestRootBlobIdHex);
  db.run("INSERT INTO ItemTable VALUES (?, ?)", ["agentHost:turnModel", JSON.stringify(capture.model)]);
  for (const [hash, value] of Object.entries(capture.blobs)) {
    db.run("INSERT INTO cursorDiskKV VALUES (?, ?)", ["agentKv:blob:" + hash, Buffer.from(value, "base64")]);
  }
  const exe = join(home, "agent-host-2.0.13-linux-x86_64");
  copyFileSync(process.execPath, exe);
  const grok = join(home, "grok");
  symlinkSync(exe, grok);
  const child = spawn(grok, ["-e", `
    import { holdForLife } from ${JSON.stringify(new URL("../../platform/owner-guard.ts", import.meta.url).pathname)};
    holdForLife(process.env.LEASE, "exclusive");
    process.stdout.write("ready");
    process.stdin.on("data", () => {
      holdForLife(process.env.LEASE + ".second.lock", "exclusive");
      process.stdout.write("second");
    });
  `], { env: { ...process.env, GROK_HOME: home, LEASE: lock }, stdio: ["pipe", "pipe", "inherit"] });
  const info = spyOn(herdr, "paneProcessInfo").mockResolvedValue({
    pane_id: pane.pane_id, foreground_processes: [{ pid: child.pid!, name: "grok", argv: [grok] }],
  });
  const current = { agents: [], panes: [pane], tabs: [], layouts: [], protocol: 22, version: "fixture", workspaces: [] };
  const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue(current);
  try {
    await once(child.stdout!, "data", { signal: AbortSignal.timeout(5000) });
    const stat = readFileSync(`/proc/${child.pid!}/stat`, "utf8");
    const start = Number(stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19]);
    const report = (session_id: string, pid_start = start) => writeFileSync(join(home, "active_sessions.json"), JSON.stringify([
      { session_id, pid: child.pid, pid_start, cwd: pane.cwd, opened_at: "2026-12-06T11:20:17.123Z" },
    ]));
    const held = () => heldBy("grok", pane.pane_id, { folder: "/tmp/sample", processes: [], session: null }, "herdr-core", true);
    expect(await held()).toBeUndefined();
    report(session);
    expect(await held()).toBe(path);
    const latest = await paneConversation(pane.pane_id, undefined, { prompts: 1 });
    expect(latest.source).toBe("grok-transcript");
    expect(latest.metadata.model).toBe("local");
    expect(latest.turns.map((t) => [t.role, t.parts])).toEqual([
      ["user", [{ kind: "text", text: "second question" }]],
      ["assistant", [{ kind: "text", text: "sample response", phase: "final_answer" }]],
    ]);
    expect(latest.cursor).not.toBeNull();
    const prior = await paneConversation(pane.pane_id, undefined, { before: latest.cursor! });
    expect(prior.history_id).toBe(latest.history_id);
    expect(prior.cursor).toBeNull();
    expect(prior.turns[0]?.parts).toEqual([{ kind: "text", text: "sample prompt" }]);
    expect(prior.turns[1]?.parts).toMatchObject([
      { kind: "text", text: "I will read it." }, { kind: "tool", name: "Read", output: "local sample file" },
      { kind: "text", text: "sample response", phase: "final_answer" },
    ]);

    manifest(capture.previousRoot);
    const rewound = await paneConversation(pane.pane_id);
    expect(rewound.turns).toEqual(prior.turns);
    expect(rewound.version).not.toBe(latest.version);
    expect(await paneConversation(pane.pane_id, undefined, { before: latest.cursor + "x" }).catch((error: unknown) => error)).toBeInstanceOf(HistoryChanged);
    snapshot.mockResolvedValueOnce(current).mockResolvedValueOnce({ ...current, panes: [] });
    expect(await paneConversation(pane.pane_id).catch((error: unknown) => error)).toBeInstanceOf(ConversationUnavailable);
    manifest(capture.previousRoot, "another-session");
    expect(await paneConversation(pane.pane_id).catch((error: unknown) => error)).toBeInstanceOf(ConversationUnavailable);
    manifest("a".repeat(64));
    expect(await paneConversation(pane.pane_id).catch((error: unknown) => error)).toBeInstanceOf(ConversationUnavailable);
    // it is this conversation, and cannot be read: no other one may stand in its place
    expect(await held()).toBeNull();
    report(session, start + 1);
    expect(await resolveGrokStore(pane)).toBeNull();
    report("another-session");
    expect(await resolveGrokStore(pane)).toBeNull();
    report(session);
    renameSync(lock, lock + ".old");
    writeFileSync(lock, "");
    expect(await resolveGrokStore(pane)).toBeNull();
    renameSync(lock + ".old", lock);
    expect(await resolveGrokStore(pane)).toBe(path);
    const second = once(child.stdout!, "data", { signal: AbortSignal.timeout(5000) });
    child.stdin!.write("open");
    await second;
    expect(await resolveGrokStore(pane)).toBeNull();
  } finally {
    info.mockRestore();
    snapshot.mockRestore();
    db.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit", { signal: AbortSignal.timeout(2000) });
      child.kill();
      await exit;
    }
    forgetTranscriptState();
    rmSync(home, { recursive: true, force: true });
  }
});

/** A protobuf message of length-delimited fields, as Grok writes its blobs. */
function message(...parts: [number, string | Uint8Array][]): Buffer {
  const varint = (value: number): number[] => value < 128 ? [value] : [(value & 127) | 128, ...varint(value >>> 7)];
  return Buffer.concat(parts.flatMap(([number, value]) => {
    const bytes = Buffer.from(value);
    return [Buffer.from([...varint(number << 3 | 2), ...varint(bytes.length)]), bytes];
  }));
}

/** A session.sqlite whose turns answer "ask <n>" with `sizes[n]` bytes each. */
function longStore(sizes: number[]) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "grok-long-")));
  const path = join(home, session, "session.sqlite");
  mkdirSync(dirname(path));
  const db = new Database(path);
  db.exec(`CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);
    CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);`);
  const put = (bytes: Buffer): Buffer => {
    const id = createHash("sha256").update(bytes).digest();
    db.run("INSERT INTO cursorDiskKV VALUES (?, ?)", ["agentKv:blob:" + id.toString("hex"), bytes]);
    return id;
  };
  const ids: Buffer[] = [];
  const root = () => db.run("INSERT INTO ItemTable VALUES (?, ?)", ["agentHost:sessionManifest",
    JSON.stringify({ ...capture.manifest, latestRootBlobIdHex: put(message(...ids.map((id): [number, Buffer] => [8, id]))).toString("hex") })]);
  const add = (size: number) => {
    const prompt = put(message([1, `ask ${ids.length}`]));
    const reply = put(message([1, message([1, `reply ${ids.length} `.padEnd(size, "x")])]));
    ids.push(put(message([1, message([1, prompt], [2, reply])])));
  };
  sizes.forEach(add);
  root();
  const asks = (turns: { role: string; parts: unknown[] }[]) => turns.filter((turn) => turn.role === "user").map((turn) => (turn.parts[0] as { text: string }).text);
  return { path, db, ids, add, root, asks, [Symbol.dispose]() { db.close(); rmSync(home, { recursive: true, force: true }); } };
}
const MIB = 1024 * 1024;
const numbered = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => `ask ${from + index}`);

test("a conversation larger than the read limit pages from its newest turn to its first (#6617)", async () => {
  using store = longStore(Array.from({ length: 40 }, () => MIB));
  const seen: string[] = [];
  const small = await grokUnifiedPage(store.path, { prompts: 1 });
  expect(store.asks(small.turns)).toEqual(["ask 39"]);
  let before: string | undefined;
  for (let page = 0; page < 10; page++) {
    const answer = await grokUnifiedPage(store.path, { before });
    const words = answer.turns.reduce((sum, turn) => sum + JSON.stringify(turn.parts).length, 0);
    expect(words).toBeLessThanOrEqual(16 * MIB);
    expect(answer.turns.length).toBeGreaterThanOrEqual(20);
    seen.unshift(...store.asks(answer.turns));
    if (answer.cursor === null) break;
    before = answer.cursor;
  }
  expect(seen).toEqual(numbered(0, 40));
});

test("a poll that holds more than the limit is answered with the newest turns that fit, and `since` ends an older page (#6617)", async () => {
  using store = longStore(Array.from({ length: 40 }, () => MIB));
  const newest = await grokUnifiedPage(store.path, {});
  const older = await grokUnifiedPage(store.path, { before: newest.cursor! });
  const held = await grokUnifiedPage(store.path, { from: older.cursor! });
  expect(held.cursor).toBe(newest.cursor);
  expect(store.asks(held.turns)).toEqual(store.asks(newest.turns));
  store.add(10);
  store.root();
  const grown = await grokUnifiedPage(store.path, { from: newest.cursor! });
  expect(store.asks(grown.turns).at(-1)).toBe("ask 40");
  expect(grown.version).not.toBe(newest.version);
  const last = await grokUnifiedPage(store.path, { prompts: 1 });
  const gap = await grokUnifiedPage(store.path, { before: last.cursor!, since: newest.cursor! });
  expect(store.asks(gap.turns)).toEqual(store.asks(newest.turns));
  expect(gap.cursor).toBe(newest.cursor);
});

test("one turn larger than the limit leaves the newer ones readable, and a changed turn ends its cursors (#6617)", async () => {
  using store = longStore([10, 17 * MIB, 10, 10]);
  const newest = await grokUnifiedPage(store.path, {});
  expect(store.asks(newest.turns)).toEqual(["ask 2", "ask 3"]);
  expect(await grokUnifiedPage(store.path, { before: newest.cursor! }).catch((error: unknown) => error)).toBeInstanceOf(ConversationUnavailable);
  store.ids.splice(1, 1);
  store.root();
  expect(await grokUnifiedPage(store.path, { before: newest.cursor! }).catch((error: unknown) => error)).toBeInstanceOf(HistoryChanged);
  expect(store.asks((await grokUnifiedPage(store.path, {})).turns)).toEqual(["ask 0", "ask 2", "ask 3"]);
  // a turn that is named and not there is no limit reached: nothing is shown as if it were whole
  store.ids[0] = Buffer.alloc(32, 1);
  store.root();
  expect(await grokUnifiedPage(store.path, {}).catch((error: unknown) => error)).toBeInstanceOf(ConversationUnavailable);
});

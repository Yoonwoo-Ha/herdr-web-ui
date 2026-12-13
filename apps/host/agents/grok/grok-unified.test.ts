import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import capture from "../../fixtures/grok/unified-2.0.13.json";
import * as herdr from "../../herdr/client.ts";
import { ConversationUnavailable, HistoryChanged, paneConversation } from "../../panes/conversation.ts";
import { forgetTranscriptState } from "../../panes/transcript-state.ts";
import { resolveGrokStore } from "./grok-store.ts";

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
    report(session);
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

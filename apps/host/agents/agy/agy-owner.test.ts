import { expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { closeSync, mkdirSync, openSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import * as herdr from "../../herdr/client.ts";
import { paneConversation } from "../../panes/conversation.ts";
import { forgetTranscriptState } from "../../panes/transcript-state.ts";
import { holdForLife } from "../../platform/owner-guard.ts";
import * as presence from "./agy-presence.ts";
import { agyOwnsPane, agyShown, agyStoreFromLocks, agyVisit, resolveAgyStore } from "./agy-store.ts";
import { agyBinding, agyFirstTask, agyLedger, agySameConversation, agySelection } from "../../panes/agy-selection.ts";

const pane = {
  pane_id: "left", terminal_id: "left", tab_id: "tab", workspace_id: "ws",
  agent: "agy", agent_status: "idle", focused: true, revision: 1,
} as const;

function conversation(dir: string, n: number) {
  const root = realpathSync(dir);
  const session = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const lock = join(root, "presence", `${session}.lock`);
  const path = join(root, "brain", session, ".system_generated", "logs", "transcript_full.jsonl");
  mkdirSync(dirname(lock), { recursive: true });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(lock, "");
  return { session, lock, path };
}

it("distinguishes Agy transcript inodes that round to the same number", () =>
  withTempDir("agy-inodes-", async (dir) => {
    const { lock, path } = conversation(dir, 1);
    writeFileSync(path, "{}\n");
    const { lstatSync } = fs;
    let inode = 2n ** 53n;
    const sample = spyOn(fs, "lstatSync").mockImplementation(((file: fs.PathLike, options?: fs.StatSyncOptions) => {
      const stat = lstatSync(file, options);
      if (file !== path || !stat) return stat;
      return Object.assign(stat, { ino: options?.bigint ? inode : Number(inode) });
    }) as typeof lstatSync);
    try {
      const first = agyStoreFromLocks([lock]);
      inode++;
      const second = agyStoreFromLocks([lock]);
      expect(first?.ledgerIdentity).toBeString();
      expect(second?.ledgerIdentity).toBeString();
      expect(first?.ledgerIdentity).not.toBe(second?.ledgerIdentity);
    } finally { sample.mockRestore(); }
  }));

it.skipIf(process.platform === "win32")("restarting one agy in the same directory leaves the other pane's chat alone", () =>
  withTempDir("agy-restart-", async (dir) => {
    const panes = ["left", "right"].map(id => ({ ...pane, pane_id: id, terminal_id: id, cwd: dir }));
    const owners = new Map<string, Bun.Subprocess>();
    const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({
      panes, agents: [], layouts: [], tabs: [], workspaces: [], protocol: 1, version: "test",
    });
    const screen = spyOn(herdr, "herdrRpc").mockRejectedValue(new Error("no screen in fixture"));
    const front = spyOn(herdr, "paneProcessInfo").mockImplementation(async id => {
      const child = owners.get(id);
      return { pane_id: id, foreground_processes: child ? [{ pid: child.pid, name: "agy", argv: ["agy"] }] : [] };
    });
    async function start(id: string, n: number) {
      const { session, lock, path } = conversation(dir, n);
      mkdirSync(join(dir, "conversations"), { recursive: true });
      const db = new Database(join(dir, "conversations", `${session}.db`));
      try {
        db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER); INSERT INTO steps VALUES (0, 3)");
      } finally { db.close(); }
      writeFileSync(path, JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: `prompt ${n}` }) + "\n");
      const child = Bun.spawn([process.execPath, "-e", `
        const { holdForLife } = require("./apps/host/platform/owner-guard.ts");
        holdForLife(process.argv[1], "exclusive");
        console.log("ready");
        setTimeout(() => {}, 60000);
      `, lock], {
        env: process.env, stdin: "ignore", stdout: "pipe", stderr: "inherit",
      });
      owners.set(id, child);
      expect(new TextDecoder().decode((await child.stdout.getReader().read()).value)).toBe("ready\n");
      return child;
    }
    const chat = async (id: string) => (await paneConversation(id)).turns[0]?.parts[0];
    try {
      const left = await start("left", 1);
      await start("right", 2);
      const original = await agySelection("left");
      const other = await agySelection("right");
      expect(original).toBeString();
      expect(other).toBeString();
      expect(await chat("left")).toEqual({ kind: "text", text: "prompt 1" });
      expect(await chat("right")).toEqual({ kind: "text", text: "prompt 2" });
      const visit = agyVisit("left");
      const unavailable = spyOn(presence, "processIdentity").mockReturnValue(null);
      try {
        expect(() => agyOwnsPane("left")).toThrow();
        expect(agyVisit("left")).toBe(visit);
        left.kill();
        await left.exited;
        expect(agyOwnsPane("left")).toBe(false);
        expect(agyVisit("left")).not.toBe(visit);
      } finally { unavailable.mockRestore(); }
      expect(await chat("right")).toEqual({ kind: "text", text: "prompt 2" });
      await start("left", 3);
      const replacement = await agySelection("left");
      expect(replacement).toBeString();
      expect(replacement).not.toBe(original);
      expect(await agySelection("right")).toBe(other);
      expect(await chat("left")).toEqual({ kind: "text", text: "prompt 3" });
      expect(await chat("right")).toEqual({ kind: "text", text: "prompt 2" });
    } finally {
      snapshot.mockRestore();
      screen.mockRestore();
      front.mockRestore();
      forgetTranscriptState();
      for (const child of owners.values()) { child.kill(); await child.exited; }
    }
  }));

it.skipIf(process.platform === "win32")("pins the empty catalog before agy's first transcript and refuses a missing written ledger", () =>
  withTempDir("agy-unwritten-", async dir => {
    const { session, lock, path } = conversation(dir, 1);
    mkdirSync(join(dir, "conversations"));
    const database = join(dir, "conversations", `${session}.db`);
    const create = () => {
      const db = new Database(database);
      try { db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER)"); } finally { db.close(); }
    };
    const front = spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: pane.pane_id, foreground_processes: [{ pid: process.pid, name: "agy", argv: ["agy"] }],
    });
    const release = holdForLife(lock, "exclusive");
    try {
      expect(await agySelection("left")).toBeNull();
      create();
      const first = await agySelection("left");
      expect(first).toBeString();
      expect(await agySelection("left")).toBe(first);
      renameSync(database, `${database}.old`);
      create();
      const next = await agySelection("left");
      expect(next).toBeString();
      expect(next).not.toBe(first);
      const db = new Database(database);
      try { db.exec("INSERT INTO steps VALUES (0, 3)"); } finally { db.close(); }
      expect(await agySelection("left")).toBeNull();
      writeFileSync(path, JSON.stringify({ type: "USER_INPUT", step_index: 0, source: "USER_EXPLICIT", status: "DONE", content: "review" }) + "\n");
      const empty = agyBinding(pane, next, "runtime")!;
      expect(agyLedger("left", empty)).toBe(path);
      const written = await agySelection("left");
      expect(written).not.toBe(next);
      const now = agyBinding(pane, written, "runtime")!;
      expect(agyLedger("left", now)).toBe(path);
      expect(await agyFirstTask(pane, "runtime", now)).toBe("review");
      expect(await agyFirstTask(pane, "runtime", empty)).toBeNull();
    } finally { release(); front.mockRestore(); }
  }));

it.skipIf(process.platform === "win32")("names no conversation for an unused Agy, then the ledger it made, the same in each visit, and its first request", () =>
  withTempDir("agy-empty-task-", async dir => {
    const { lock, path } = conversation(dir, 1);
    const here = { ...pane, pane_id: "empty-worker" };
    const front = spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: here.pane_id, foreground_processes: [{ pid: process.pid, name: "agy", argv: ["agy"] }],
    });
    const screen = spyOn(herdr, "paneRead").mockResolvedValue({ text: [
      "       ▄▀▀▄         Antigravity CLI 1.4.4",
      " ────────────────────────────────────────", " >", " ────────────────────────────────────────",
      " ? for shortcuts   Gemini 3.8 Flash · high",
    ].join("\n") } as never);
    let release: (() => void) | undefined;
    try {
      const empty = agyBinding(here, await agySelection(here.pane_id), "r1");
      expect(empty).toContain("unwritten:agy:");
      release = holdForLife(lock, "exclusive");
      writeFileSync(path, ["review", "unrelated"].map((content, step_index) =>
        JSON.stringify({ type: "USER_INPUT", step_index, source: "USER_EXPLICIT", status: "DONE", content }) + "\n").join(""));
      const written = agyBinding(here, await agySelection(here.pane_id), "r1")!;
      expect(await agyFirstTask(here, "r1", written)).toBe("review");
      expect(await agyFirstTask(here, "r2", written)).toBeNull();
      expect([agyLedger(here.pane_id, empty!), agyLedger(here.pane_id, written)]).toEqual([null, path]);
      release();
      release = undefined;
      await resolveAgyStore(here);
      release = holdForLife(lock, "exclusive");
      const next = agyBinding(here, await agySelection(here.pane_id), "r1")!;
      expect(next).not.toBe(written);
      expect([agyLedger(here.pane_id, written), agyLedger(here.pane_id, next)]).toEqual([null, path]);
    } finally { release?.(); screen.mockRestore(); front.mockRestore(); }
  }));

it.skipIf(process.platform === "win32")("knows an unused Agy's own conversation by its empty catalog and first turn, and no other", () =>
  withTempDir("agy-same-", async dir => {
    const own = conversation(dir, 1), other = conversation(dir, 2);
    mkdirSync(join(dir, "conversations"));
    const catalog = (session: string) => {
      const db = new Database(join(dir, "conversations", `${session}.db`));
      try { db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER)"); } finally { db.close(); }
    };
    const turn = (path: string) => { writeFileSync(path, JSON.stringify({ type: "USER_INPUT", step_index: 0, source: "USER_EXPLICIT", status: "DONE", content: "hello" }) + "\n"); };
    const front = spyOn(herdr, "paneProcessInfo").mockImplementation(async id => ({
      pane_id: id, foreground_processes: [{ pid: process.pid, name: "agy", argv: ["agy"] }],
    }));
    const screen = spyOn(herdr, "paneRead").mockResolvedValue({ text: [
      "       ▄▀▀▄         Antigravity CLI 1.4.4",
      " ────────────────────────────────────────", " >", " ────────────────────────────────────────",
      " ? for shortcuts   Gemini 3.8 Flash · high",
    ].join("\n") } as never);
    let release: (() => void) | undefined;
    const show = (lock: string) => { release?.(); release = holdForLife(lock, "exclusive"); };
    const at = (id: string) => ({ ...pane, pane_id: id });
    const bound = async (id: string) => agyBinding(at(id), await agySelection(id), "r1")!;
    try {
      const unused = await bound("new"), resumed = await bound("resumed");
      expect([unused, resumed]).toEqual([expect.stringContaining("unwritten:agy:"), expect.stringContaining("unwritten:agy:")]);
      catalog(own.session);
      show(own.lock);
      const empty = await bound("new");
      expect(empty).not.toBe(unused);
      expect(await agySameConversation(at("new"), "r1", unused, empty)).toBe(true);
      expect(await agySameConversation(at("new"), "r2", unused, empty)).toBe(false);
      expect(await agySameConversation(at("new"), "r1", resumed, empty)).toBe(false);
      turn(own.path);
      const written = await bound("new");
      expect(written).not.toBe(empty);
      expect(await agySameConversation(at("new"), "r1", empty, written)).toBe(true);
      // an unused Agy that shows a conversation with turns can have resumed any
      expect(await agySameConversation(at("resumed"), "r1", resumed, await bound("resumed"))).toBe(false);
      catalog(other.session);
      show(other.lock);
      const next = await bound("new");
      expect(await agySameConversation(at("new"), "r1", written, next)).toBe(false);
      expect(await agySameConversation(at("new"), "r1", empty, next)).toBe(false);
      expect(await agySameConversation(at("new"), "r1", unused, next)).toBe(false);
    } finally { release?.(); screen.mockRestore(); front.mockRestore(); }
  }));

for (const scenario of ["left behind", "open only", "shared", "two locks", "redirected transcript"] as const) {
  it.skipIf(process.platform === "win32")(`withholds the agy store: ${scenario}`, () => withTempDir("agy-owner-", async (dir) => {
    const a = conversation(dir, 1), b = conversation(dir, 2);
    writeFileSync(b.path, "{}\n");
    if (scenario === "redirected transcript") symlinkSync(b.path, a.path);
    else writeFileSync(a.path, "{}\n");
    const front = spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      pane_id: pane.pane_id, foreground_processes: [{ pid: process.pid, name: "agy", argv: ["agy"] }],
    });
    const releases: (() => void)[] = [];
    try {
      switch (scenario) {
        case "left behind": break;
        case "open only": {
          const fd = openSync(a.lock, "r");
          releases.push(() => closeSync(fd));
          break;
        }
        case "shared": releases.push(holdForLife(a.lock, "shared")); break;
        case "two locks": releases.push(holdForLife(a.lock, "exclusive")); releases.push(holdForLife(b.lock, "exclusive")); break;
        case "redirected transcript": releases.push(holdForLife(a.lock, "exclusive")); break;
      }
      expect(await resolveAgyStore(pane)).toBeNull();
    } finally {
      front.mockRestore();
      for (const release of releases) release();
    }
  }));
}

it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("names the conversation of the one lock the Agy in front holds, none where it holds none, and nothing where that cannot be told", () =>
  withTempDir("agy-shown-", async (dir) => {
    const first = conversation(dir, 1), second = conversation(dir, 2);
    let owners = [{ pid: process.pid, name: "agy", argv: ["agy"] }];
    const front = spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: pane.pane_id, foreground_processes: owners }));
    const started = presence.processIdentity(process.pid)!.started;
    const held: (() => void)[] = [];
    try {
      expect(await agyShown(pane)).toEqual({ pid: process.pid, started, session: null });
      held.push(holdForLife(first.lock, "exclusive"));
      expect(await agyShown(pane)).toEqual({ pid: process.pid, started, session: first.session });
      // a second lock, a second Agy in front, no Agy in front, another agent: none of them names one conversation
      held.push(holdForLife(second.lock, "exclusive"));
      expect(await agyShown(pane)).toBeUndefined();
      held.pop()!();
      owners = [...owners, { pid: process.ppid, name: "agy", argv: ["agy"] }];
      expect(await agyShown(pane)).toBeUndefined();
      owners = [];
      expect(await agyShown(pane)).toBeUndefined();
      expect(await agyShown({ ...pane, agent: "claude" })).toBeUndefined();
    } finally {
      front.mockRestore();
      for (const release of held) release();
    }
  }));

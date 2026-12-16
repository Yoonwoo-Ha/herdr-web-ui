import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { observeCodexReply } from "./codex-live.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const threadId = "01980000-0000-7000-8000-000000000000";
const turnId = "01980000-0000-7000-8000-000000000001";
const active = { type: "active", activeFlags: [] };
const item = (id: string, text: string) => ({ id, type: "agentMessage", text, completedAtMs: null });
type Frame = { id?: number; method: string; params?: Record<string, unknown> };

function home() {
  const root = realpathSync(mkdtempSync("/tmp/ovis-live-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const sessions = join(root, "sessions");
  mkdirSync(sessions);
  mkdirSync(join(root, "app-server-control"));
  const path = join(sessions, "rollout.jsonl");
  writeFileSync(path, "");
  return { home: root, path, threadId, turnId };
}

function daemon(options: {
  loaded?: readonly string[];
  version?: string;
  read?: (path: string) => unknown;
  resume?: (path: string) => unknown;
  holdResume?: boolean;
  foreignSocket?: boolean;
} = {}) {
  const target = home();
  const socketPath = join(target.home, "app-server-control", "app-server-control.sock");
  expect(Buffer.byteLength(socketPath)).toBeLessThan(104);
  const bind = options.foreignSocket ? join(target.home, "other.sock") : socketPath;
  if (options.foreignSocket) symlinkSync(bind, socketPath);
  const messages: Frame[] = [];
  const peers = new Set<Bun.ServerWebSocket<undefined>>();
  let resumeReply: (() => void) | undefined;
  let opened = 0;
  const server = Bun.serve({
    unix: bind,
    fetch(request, server) { return server.upgrade(request) ? undefined : new Response(null, { status: 400 }); },
    websocket: {
      open(peer) { peers.add(peer); opened++; },
      close(peer) { peers.delete(peer); },
      message(peer, data) {
        const incoming = JSON.parse(String(data)) as Frame;
        messages.push(incoming);
        const response = (result: unknown) => peer.send(JSON.stringify({ id: incoming.id, result }));
        const thread = { id: threadId, path: target.path, status: active };
        switch (incoming.method) {
          case "initialize":
            response({ userAgent: `ovis/${options.version ?? "0.178.0"} (Linux) unknown (ovis; 0)` });
            break;
          case "thread/loaded/list":
            response({ data: options.loaded ?? ["unrelated", threadId], nextCursor: null });
            break;
          case "thread/read":
            response({ thread: options.read?.(target.path) ?? thread });
            break;
          case "thread/resume":
            resumeReply = () => response({ thread: options.resume?.(target.path) ?? thread });
            if (!options.holdResume) resumeReply();
            break;
        }
      },
    },
  });
  cleanups.push(() => void server.stop(true));
  const push = (value: unknown) => { for (const peer of peers) peer.send(JSON.stringify(value)); };
  const notice = (method: string, params: Record<string, unknown> = {}) => push({ method, params: { threadId, turnId, ...params } });
  return {
    target, messages, push, notice, peers,
    opened: () => opened,
    resumed: () => resumeReply !== undefined,
    release: () => resumeReply?.(),
    drop: () => { for (const peer of peers) peer.close(); },
    start: (id: string, text: string) => notice("item/started", { item: item(id, text) }),
    delta: (id: string, delta: string) => notice("item/agentMessage/delta", { itemId: id, delta }),
  };
}

const wait = async (ready: () => boolean): Promise<void> => {
  const deadline = performance.now() + 2000;
  while (!ready()) {
    if (performance.now() >= deadline) throw new Error("Codex observer did not change");
    await Bun.sleep(5);
  }
};

function observe(target: ReturnType<typeof home>) {
  const snapshots: (string | null)[] = [];
  const dispose = observeCodexReply(target, (text) => snapshots.push(text));
  cleanups.push(dispose);
  return { snapshots, dispose };
}

describe.skipIf(process.platform === "win32")("native Codex reply observer", () => {
  it("subscribes to the exact loaded thread and snapshots a replayed prefix before continuing its text", async () => {
    const fake = daemon({ holdResume: true });
    const { snapshots } = observe(fake.target);
    await wait(fake.resumed);
    expect(fake.messages.slice(1)).toEqual([
      { method: "initialized" },
      { id: 2, method: "thread/loaded/list", params: {} },
      { id: 3, method: "thread/read", params: { threadId, includeTurns: false } },
      { id: 4, method: "thread/resume", params: { threadId, excludeTurns: true } },
    ]);

    fake.push({ id: 4, method: "item/commandExecution/requestApproval", params: { threadId, turnId, itemId: "tool" } });
    fake.delta("reply", "unverified prefix");
    fake.release();
    fake.start("reply", "**A late");
    fake.notice("item/agentMessage/delta", { threadId: "another", itemId: "reply", delta: " unrelated" });
    fake.notice("item/agentMessage/delta", { turnId: "old", itemId: "reply", delta: " old" });
    fake.notice("item/reasoning/textDelta", { itemId: "reply", delta: " reasoning" });
    fake.notice("item/commandExecution/outputDelta", { itemId: "reply", delta: " tool output" });
    fake.delta("unknown", " a suffix without a start");
    fake.delta("reply", " join**");
    fake.notice("item/completed", { item: item("reply", "**A late join**.") });
    await wait(() => snapshots.length === 3);
    expect(snapshots).toEqual(["**A late", "**A late join**", "**A late join**."]);
    expect(fake.messages).toHaveLength(5);

    fake.notice("item/started", { item: { id: "command", type: "commandExecution" } });
    fake.start("next", "");
    fake.start("reply", "prior block");
    fake.delta("reply", " delayed");
    fake.delta("next", "Second message");
    fake.notice("turn/completed", { turn: { id: turnId, status: "completed" } });
    await wait(() => fake.peers.size === 0);
    expect(snapshots).toEqual(["**A late", "**A late join**", "**A late join**.", null, "Second message", null]);
  });

  it("does not present a late 0.177 suffix as the entire answer", async () => {
    const fake = daemon({ version: "0.177.4", holdResume: true });
    const { snapshots } = observe(fake.target);
    await wait(fake.resumed);
    expect(fake.messages.at(-1)?.params).toEqual({ threadId, excludeTurns: true });
    fake.release();
    fake.delta("earlier", "orphaned suffix");
    fake.start("next", "New message");
    await wait(() => snapshots.length > 0);
    expect(snapshots).toEqual(["New message"]);
  });

  it.each([
    { label: "unloaded", options: { loaded: ["unrelated"] } },
    { label: "a different thread", options: { read: (path: string) => ({ id: "other", path, status: active }) } },
    { label: "an inactive thread", options: { read: (path: string) => ({ id: threadId, path, status: { type: "idle" } }) } },
    { label: "a different rollout", options: { read: (path: string) => ({ id: threadId, path: join(path, "other"), status: active }) } },
  ])("falls back without resuming for $label", async ({ options }) => {
    const fake = daemon(options);
    const { snapshots } = observe(fake.target);
    await wait(() => snapshots.length === 1 && fake.peers.size === 0);
    expect(snapshots).toEqual([null]);
    expect(fake.resumed()).toBe(false);
  });

  it("does not publish buffered text when the resume response names another path", async () => {
    const fake = daemon({ holdResume: true, resume: (path) => ({ id: threadId, path: join(path, "moved"), status: active }) });
    const { snapshots } = observe(fake.target);
    await wait(fake.resumed);
    fake.release();
    fake.start("reply", "Unverified");
    await wait(() => snapshots.length === 1 && fake.peers.size === 0);
    expect(snapshots).toEqual([null]);
  });

  it("does not subscribe when the active page was replaced during the daemon lookup", async () => {
    const fake = daemon();
    const updates: (string | null)[] = [];
    cleanups.push(observeCodexReply(fake.target, text => updates.push(text), () => false));
    await wait(() => updates.length > 0);
    expect(fake.messages.at(-1)?.method).toBe("thread/read");
    expect(fake.resumed()).toBe(false);
    expect(updates).toEqual([null]);
  });

  it("ignores an untrusted socket symlink and falls back when the daemon is absent", async () => {
    const fake = daemon({ foreignSocket: true });
    const linked = observe(fake.target);
    const absent = observe(home());
    await wait(() => linked.snapshots.length === 1 && absent.snapshots.length === 1);
    expect(fake.opened()).toBe(0);
    expect(linked.snapshots).toEqual([null]);
    expect(absent.snapshots).toEqual([null]);
  });

  it("disposes silently when the caller moves during subscription", async () => {
    const fake = daemon({ holdResume: true });
    const { snapshots, dispose } = observe(fake.target);
    await wait(fake.resumed);
    dispose();
    fake.release();
    fake.start("reply", "Old target");
    await wait(() => fake.peers.size === 0);
    expect(snapshots).toEqual([]);
  });

  it("clears the preview if the thread switches turns or the socket disconnects", async () => {
    for (const end of [(fake: ReturnType<typeof daemon>) => fake.notice("turn/started", { turn: { id: "new" } }),
      (fake: ReturnType<typeof daemon>) => fake.drop()]) {
      const fake = daemon({ holdResume: true });
      const { snapshots } = observe(fake.target);
      await wait(fake.resumed);
      fake.release();
      fake.start("reply", "Now typing");
      await wait(() => snapshots.length === 1);
      end(fake);
      await wait(() => fake.peers.size === 0 && snapshots.length === 2);
      expect(snapshots).toEqual(["Now typing", null]);
    }
  });

  it("holds a UTF-8 prefix of an oversized reply without accepting a detached suffix", async () => {
    const fake = daemon({ holdResume: true });
    const { snapshots } = observe(fake.target);
    await wait(fake.resumed);
    fake.release();
    const prefix = "가".repeat(5461);
    fake.start("reply", prefix + "🌿");
    await wait(() => snapshots.length === 1);
    fake.delta("reply", "B".repeat(64 * 1024));
    fake.delta("reply", "!");
    fake.start("another", "New message");
    await wait(() => snapshots.at(-1) === "New message");
    expect(snapshots).toEqual([prefix, "New message"]);
  });
});

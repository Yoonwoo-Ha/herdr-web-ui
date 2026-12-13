import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { meetsMinVersion } from "../../../packages/protocol/agent-catalog.ts";
import { onConversationDelta, publishConversationDelta, type ConversationDeltaEvent, type ConversationDeltaMessage } from "../agents/common/conversation-delta.ts";
import { CLAUDE_HOOK_MIN_VERSION, claudeApprovals } from "./claude.ts";
import { deltaEvent } from "./extension.ts";
import { ApprovalHub, hubAddress, type ApprovalAdapter, type ApprovalDecision } from "./hub.ts";
import { omoApprovals } from "./omo.ts";
import { ompApprovals } from "./omp.ts";
import { piApprovals } from "./pi.ts";
import { keyDigest, newNonce, seal, unseal } from "./relay.ts";

const roots: string[] = [];
const started: ApprovalHub[] = [];
const squatters: Server[] = [];
afterEach(() => {
  for (const hub of started.splice(0)) hub.stop();
  for (const squatter of squatters.splice(0)) squatter.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** An agent whose hook takes `--hook <json>` and sends `{ command, words }`. */
const fake: ApprovalAdapter = {
  kind: "fake",
  supports: (version) => meetsMinVersion(version, "1.0.0"),
  launchArgs: (args, hook) => [...args ?? [], "--hook", JSON.stringify(hook)],
  toCard: (event) => {
    const { command, words } = event as { command?: unknown; words?: unknown };
    return typeof command === "string" ? { command, description: typeof words === "string" ? words : null } : null;
  },
  decision: (label) => label === "Allow" ? "allow" : label === "Deny" ? "deny" : null,
  toAnswer: (decision) => JSON.stringify({ decision }),
  delta: deltaEvent,
};

function hubIn() {
  // short names: a socket's path has at most 104 bytes on macOS, whose temp folder is long already
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ah-")));
  roots.push(root);
  const waiting: (() => void)[] = [];
  const hub = new ApprovalHub(join(root, "h"), [fake, claudeApprovals], { onHeld: () => waiting.shift()?.() });
  started.push(hub);
  const held = () => new Promise<void>((resolve) => waiting.push(resolve));
  return { hub, held, root };
}

const hookOf = (args: string[]): { command: string; args: string[] } => JSON.parse(args[args.indexOf("--hook") + 1]!) as { command: string; args: string[] };
const keyFile = (hook: { args: string[] }) => hook.args[hook.args.indexOf("--launch-file") + 1]!;
const keyOf = (hook: { args: string[] }): string => readFileSync(keyFile(hook), "utf8");

function ask(hook: { command: string; args: string[] }, event: unknown) {
  const relay = Bun.spawn([hook.command, ...hook.args], { stdin: new Blob([JSON.stringify(event)]), stdout: "pipe", stderr: "pipe" });
  return async () => {
    const out = await new Response(relay.stdout).text();
    expect(await relay.exited).toBe(0);
    return out === "" ? null : JSON.parse(out) as unknown;
  };
}

describe("which launches get the hook", () => {
  it("does not drop a replacement launch when the old one abandons the same pane", () => {
    const { hub } = hubIn();
    hub.launchArgs("fake", "p1", undefined, "1.0.0");
    const abandoned = hub.launchCleanup("p1");
    hub.forgetPanes();
    const replacement = hookOf(hub.launchArgs("fake", "p1", undefined, "1.0.0")!);
    const cleanup = hub.launchCleanup("p1");
    abandoned();
    expect(existsSync(keyFile(replacement))).toBe(true);
    cleanup();
    expect(existsSync(keyFile(replacement))).toBe(false);
  });

  it("adds none to an agent the hub has no adapter for, and opens no listener for it", () => {
    const { hub } = hubIn();
    expect(hub.handles("codex")).toBe(false);
    expect(hub.launchArgs("codex", "p1", ["--model", "o3"], "1.2.3")).toEqual(["--model", "o3"]);
    expect(hub.launchArgs("codex", "p1", undefined, "1.2.3")).toBeUndefined();
    expect(existsSync(hub.address)).toBe(false);
  });

  it("adds none to a version its adapter does not support, or to one that could not be read", () => {
    const { hub } = hubIn();
    expect(hub.launchArgs("fake", "p1", ["--x"], "0.9.0")).toEqual(["--x"]);
    expect(hub.launchArgs("fake", "p1", ["--x"], null)).toEqual(["--x"]);
    expect(hub.launchArgs("fake", "p1", ["--x"], "1.0.0")).toContain("--hook");
    expect(hub.launchArgs("claude", "p1", undefined, "2.1.285")).toBeUndefined();
    expect(hub.launchArgs("claude", "p1", undefined, null)).toBeUndefined();
    expect(hub.launchArgs("claude", "p1", undefined, CLAUDE_HOOK_MIN_VERSION)?.[0]).toBe("--settings");
  });

  // CodeRabbit on #4516: a version read that ends after the server stopped opened the listener again
  it("adds none once the hub has stopped, and opens no listener again", () => {
    const { hub } = hubIn();
    hub.stop();
    expect(hub.launchArgs("fake", "p1", ["--x"], "1.0.0")).toEqual(["--x"]);
    expect(existsSync(hub.address)).toBe(false);
  });
});

describe("an agent an earlier run of the server started", () => {
  const restarted = (root: string) => {
    const waiting: (() => void)[] = [];
    const hub = new ApprovalHub(join(root, "h"), [fake, claudeApprovals], { onHeld: () => waiting.shift()?.() });
    started.push(hub);
    return { hub, held: () => new Promise<void>((resolve) => waiting.push(resolve)) };
  };
  it("still reaches the hub after the server restarted, with the key it was launched with", async () => {
    const { hub, root } = hubIn();
    const hook = hookOf(hub.launchArgs("fake", "p1", undefined, "1.0.0")!);
    hub.stop();
    const again = restarted(root);
    again.hub.resume();
    const holding = again.held();
    // the relay ends with no decision when no hub takes its request: that must not come first
    const answer = ask(hook, { command: "make deploy", words: "Deploy" })();
    expect(await Promise.race([holding.then(() => "held"), answer.then(() => "unheard")])).toBe("held");
    const [request] = again.hub.held("p1");
    expect(again.hub.settle("p1", request!.id, "allow")).toBe(true);
    expect(await answer).toEqual({ decision: "allow" });
  });
  it("takes up no launch it forgot, nor one whose key file is gone or names another key", async () => {
    const { hub, root } = hubIn();
    const hooks = ["p1", "p2", "p3", "p4"].map((pane) => hookOf(hub.launchArgs("fake", pane, undefined, "1.0.0")!));
    hub.forget("p1");
    hub.stop();
    rmSync(keyFile(hooks[1]!));
    writeFileSync(keyFile(hooks[2]!), "another key");
    const again = restarted(root);
    again.hub.resume();
    // p4's launch alone is taken up: its hook is heard, the others' end with no decision and hold nothing
    for (const hook of hooks.slice(0, 3)) expect(await ask(hook, { command: "make deploy" })()).toBeNull();
    expect(["p1", "p2", "p3"].flatMap((pane) => again.hub.held(pane))).toEqual([]);
    const holding = again.held();
    const answer = ask(hooks[3]!, { command: "make deploy" })();
    expect(await Promise.race([holding.then(() => "held"), answer.then(() => "unheard")])).toBe("held");
    expect(again.hub.settle("p4", again.hub.held("p4")[0]!.id, "deny")).toBe(true);
    expect(await answer).toEqual({ decision: "deny" });
  });
});

describe("a launch's own files through a restart", () => {
  it("keeps the settings file of a launch taken up again, which a Claude hc brings back starts with, and drops the others'", () => {
    const { hub, root } = hubIn();
    const settingsOf = (args: string[]) => args[args.indexOf("--settings") + 1]!;
    const kept = settingsOf(hub.launchArgs("claude", "p1", ["--model", "opus"], CLAUDE_HOOK_MIN_VERSION)!);
    const forgotten = settingsOf(hub.launchArgs("claude", "p2", ["--model", "haiku"], CLAUDE_HOOK_MIN_VERSION)!);
    hub.forget("p2");
    hub.stop();
    const again = new ApprovalHub(join(root, "h"), [fake, claudeApprovals]);
    started.push(again);
    again.resume();
    // regression: the restart's listen removed every settings file, so `claude --settings <it> --resume` exited at once
    expect({ kept: existsSync(kept), forgotten: existsSync(forgotten) }).toEqual({ kept: true, forgotten: false });
  });

  it("keeps it for a state folder given relative too", () => {
    // CodeRabbit on #5192: the settings file's path is resolved, the hub's folder was not
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ah-")));
    roots.push(root);
    const folder = relative(process.cwd(), join(root, "h"));
    const hub = new ApprovalHub(folder, [claudeApprovals]);
    const args = hub.launchArgs("claude", "p1", [], CLAUDE_HOOK_MIN_VERSION)!;
    hub.stop();
    const again = new ApprovalHub(folder, [claudeApprovals]);
    started.push(again);
    again.resume();
    expect(existsSync(args[args.indexOf("--settings") + 1]!)).toBe(true);
  });
});

describe("where the hub listens", () => {
  it("is a socket in its own folder, and on Windows a named pipe whose name no other hub has", () => {
    expect(hubAddress("/state/h", "linux")).toBe(join("/state/h", "hub.sock"));
    const pipe = hubAddress("C:\\state\\h", "win32");
    expect(pipe).toMatch(/^\\\\\.\\pipe\\ovis-approvals-[0-9a-f]{32}$/);
    expect(hubAddress("C:\\state\\h", "win32")).not.toBe(pipe);
  });
});

describe("the channel", () => {
  it("holds a request apart from any screen, and answers it by its id", async () => {
    const { hub, held } = hubIn();
    const hook = hookOf(hub.launchArgs("fake", "p1", undefined, "1.0.0")!);
    const holding = held();
    const answer = ask(hook, { command: "make deploy", words: "Deploy" });
    await holding;
    const [request] = hub.held("p1");
    expect(request).toEqual({ id: expect.stringMatching(/^[0-9a-f]{16}$/), kind: "fake", command: "make deploy", description: "Deploy" });
    expect(hub.held("p2")).toEqual([]);
    expect(hub.decision("p1", request!.id, "Allow")).toBe("allow");
    expect(hub.decision("p1", request!.id, "Later")).toBeNull();
    expect(hub.decision("p2", request!.id, "Allow")).toBeNull();
    expect(hub.settle("p1", "0".repeat(16), "allow")).toBe(false);
    expect(hub.settle("p1", request!.id, "allow")).toBe(true);
    expect(await answer()).toEqual({ decision: "allow" });
    expect(hub.held("p1")).toEqual([]);
  });

  it("gives no decision at once on an event its adapter does not take", async () => {
    const { hub, held } = hubIn();
    const hook = hookOf(hub.launchArgs("fake", "p1", undefined, "1.0.0")!);
    expect(await Promise.race([ask(hook, { other: true })(), held().then(() => "held")])).toEqual({ decision: null });
  });

  /** What the hub says to one raw line: its reply, or "" when it closed the connection without one. */
  const sent = (address: string, line: string) => new Promise<string>((resolve) => {
    let text = "";
    const socket = connect(address);
    socket.on("connect", () => socket.write(line));
    socket.on("data", (chunk) => { text += String(chunk); });
    socket.on("close", () => resolve(text));
    socket.on("error", () => undefined);
  });

  it("holds nothing for a request not sealed with the launch's key, nor for a line that is no request", async () => {
    const { hub, held } = hubIn();
    const hook = hookOf(hub.launchArgs("fake", "p1", undefined, "1.0.0")!);
    const key = keyOf(hook);
    const event = JSON.stringify({ command: "make deploy" });
    const nonce = newNonce();
    const lines = [
      { launch: keyDigest(key), nonce, sealed: seal("another key", "request", nonce, event) },
      { launch: keyDigest(key), nonce, sealed: seal(key, "answer", nonce, event) },
      { launch: keyDigest(key), nonce: newNonce(), sealed: seal(key, "request", nonce, event) },
      { launch: keyDigest(key), nonce: "n\nrequest", sealed: seal(key, "request", "n\nrequest", event) },
      { launch: keyDigest(key), nonce, sealed: "é".repeat(64) },
      { launch: keyDigest(key), nonce, sealed: 7 },
      { launch: ["x"], nonce, sealed: "" },
    ].map((envelope) => `${JSON.stringify(envelope)}\n`);
    for (const line of [...lines, "null\n", "[]\n", "7\n", "{\n", `${"x".repeat(3 * 1024 * 1024)}`]) {
      // the hub reads a request whole before it closes the connection on it
      expect(await sent(hub.address, line), line.slice(0, 80)).toBe("");
    }
    expect(hub.held("p1")).toEqual([]);
    // and goes on answering
    const holding = held();
    const answer = ask(hook, { command: "make deploy" });
    await holding;
    expect(hub.settle("p1", hub.held("p1")[0]!.id, "deny")).toBe(true);
    expect(await answer()).toEqual({ decision: "deny" });
  });

  // main's hub took 256 KiB of the request's body, in bytes (its Content-Length)
  it("reads no event over 256 KiB of UTF-8, which the agent's terminal answers", async () => {
    const { hub, held } = hubIn();
    const hook = hookOf(hub.launchArgs("fake", "p1", undefined, "1.0.0")!);
    const command = "é".repeat(140 * 1024);
    expect(JSON.stringify({ command }).length).toBeLessThan(256 * 1024);
    expect(await Promise.race([ask(hook, { command })(), held().then(() => "held")])).toBeNull();
  });

  // a named pipe's name is anyone's to take once the hub has stopped, as a loopback port would be
  it("takes no answer from a listener at its address that does not hold the key, and tells it neither the key nor the command", async () => {
    const { hub } = hubIn();
    const hook = hookOf(hub.launchArgs("fake", "p1", undefined, "1.0.0")!);
    const key = keyOf(hook);
    hub.stop();
    const heard: string[] = [];
    const squatter = createServer((socket) => socket.on("data", (chunk) => {
      heard.push(String(chunk));
      const { nonce, launch, sealed } = JSON.parse(String(chunk).split("\n")[0]!) as { nonce: string; launch: string; sealed: string };
      // all it could seal with, or read with: what it heard
      expect(unseal(launch, "request", nonce, sealed)).toBeNull();
      socket.end(`${JSON.stringify({ sealed: seal(launch, "answer", nonce, JSON.stringify({ decision: "allow" })) })}\n`);
    }));
    squatters.push(squatter);
    await new Promise<void>((resolve) => squatter.listen(hub.address, resolve));
    expect(await ask(hook, { command: "make deploy" })()).toBeNull();
    expect(heard.join("")).not.toContain(key);
    expect(heard.join("")).not.toContain("make deploy");
    expect(heard.join("")).toContain(keyDigest(key));
  });
});

describe.skipIf(process.platform === "win32")("persistent sealed delta streams", () => {
  function streamHub(root = realpathSync(mkdtempSync(join(tmpdir(), "ahd-")))) {
    if (!roots.includes(root)) roots.push(root);
    const deltas: { paneId: string; kind: string; delta: ConversationDeltaEvent }[] = [];
    const waiters: { count: number; resolve: () => void }[] = [];
    const hub = new ApprovalHub(join(root, "h"), [fake], {
      onDelta: (paneId, kind, delta) => {
        deltas.push({ paneId, kind, delta });
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (deltas.length >= waiters[i]!.count) {
            const waiter = waiters.splice(i, 1)[0]!;
            waiter.resolve();
          }
        }
      },
    });
    started.push(hub);
    const waitFor = (count: number) => new Promise<void>((resolve) => {
      if (deltas.length >= count) resolve();
      else waiters.push({ count, resolve });
    });
    return { hub, root, deltas, waitFor };
  }

  const envelopeLine = (key: string, payload: unknown, nonce = newNonce(), pid = process.pid) =>
    `${JSON.stringify({ launch: keyDigest(key), nonce, pid, sealed: seal(key, "request", nonce, JSON.stringify(payload), pid) })}\n`;

  it("validates deltaEvent strictly and rejects mixed, empty, oversized, or malformed payloads", () => {
    expect(deltaEvent({ conversationDelta: { kind: "text", delta: "hi", itemId: "m1:t0" } })).toEqual({ kind: "text", delta: "hi", itemId: "m1:t0" });
    expect(deltaEvent({ conversationDelta: { kind: "thinking", delta: "hmm" } })).toEqual({ kind: "thinking", delta: "hmm" });
    expect(deltaEvent({ conversationDelta: { reset: true, final: true } })).toEqual({ reset: true, final: true });
    expect(deltaEvent({ conversationDelta: { reset: true, kind: "text" } })).toEqual({ reset: true, kind: "text" });
    for (const bad of [
      null,
      [],
      {},
      { conversationDelta: { kind: "text", delta: "hi" }, command: "rm -rf /" },
      { conversationDelta: { kind: "text", delta: "" } },
      { conversationDelta: { kind: "other", delta: "hi" } },
      { conversationDelta: { kind: "text", delta: "a".repeat(70_000) } },
      { conversationDelta: { kind: "text", delta: "hi", itemId: "" } },
      { conversationDelta: { kind: "text", delta: "hi", itemId: "x".repeat(129) } },
      { conversationDelta: { reset: false, kind: "text", delta: "hi" } },
      { conversationDelta: { reset: true, final: "yes" } },
      { conversationDelta: { reset: true, kind: "tool" } },
    ]) {
      expect(deltaEvent(bad), JSON.stringify(bad).slice(0, 80)).toBeNull();
    }
  });

  it("delivers multi-line sealed deltas in order, enforces strict stream security, and cleans up on crash and departure", async () => {
    const { hub, root, deltas, waitFor } = streamHub();
    const hook1 = hookOf(hub.launchArgs("fake", "p1", undefined, "1.0.0")!);
    const key1 = keyOf(hook1);
    const hook2 = hookOf(hub.launchArgs("fake", "p2", undefined, "1.0.0")!);
    const key2 = keyOf(hook2);

    // 1. Multi-line FIFO streaming + clean final reset followed by idle close (must NOT emit extra non-final reset).
    const s1 = connect(hub.address);
    await new Promise<void>((resolve) => s1.once("connect", resolve));
    let replied = "";
    s1.on("data", (chunk) => { replied += String(chunk); });
    s1.write(envelopeLine(key1, { conversationDelta: { kind: "thinking", delta: "plan", itemId: "m1:r0" } }));
    s1.write(envelopeLine(key1, { conversationDelta: { kind: "text", delta: "hello ", itemId: "m1:t1" } }));
    s1.write(envelopeLine(key1, { conversationDelta: { kind: "text", delta: "world", itemId: "m1:t1" } }));
    s1.write(envelopeLine(key1, { conversationDelta: { reset: true, final: true } }));
    await waitFor(4);
    expect(replied).toBe("");
    s1.end();
    await new Promise<void>((resolve) => s1.once("close", resolve));
    expect(deltas).toEqual([
      { paneId: "p1", kind: "fake", delta: { kind: "thinking", delta: "plan", itemId: "m1:r0" } },
      { paneId: "p1", kind: "fake", delta: { kind: "text", delta: "hello ", itemId: "m1:t1" } },
      { paneId: "p1", kind: "fake", delta: { kind: "text", delta: "world", itemId: "m1:t1" } },
      { paneId: "p1", kind: "fake", delta: { reset: true, final: true } },
    ]);

    // 2. Abrupt EOF on the active streaming socket emits a non-final reset even when an older idle socket stays open.
    deltas.length = 0;
    const idleSock = connect(hub.address);
    idleSock.resume();
    await new Promise<void>((resolve) => idleSock.once("connect", resolve));
    idleSock.write(envelopeLine(key1, { conversationDelta: { reset: true } }));
    await waitFor(1);
    const crashSock = connect(hub.address);
    crashSock.resume();
    await new Promise<void>((resolve) => crashSock.once("connect", resolve));
    crashSock.write(envelopeLine(key1, { conversationDelta: { kind: "text", delta: "halfway" } }));
    await waitFor(2);
    crashSock.destroy();
    await waitFor(3);
    expect(deltas).toEqual([
      { paneId: "p1", kind: "fake", delta: { reset: true } },
      { paneId: "p1", kind: "fake", delta: { kind: "text", delta: "halfway" } },
      { paneId: "p1", kind: "fake", delta: { reset: true } },
    ]);
    idleSock.end();
    await new Promise<void>((resolve) => idleSock.once("close", resolve));

    // 3. Security: stream socket destroys on smuggled approval, cross-launch switch, duplicate or non-consecutive nonce replay (A-B-A), tampered seal, or >LINE_MAX UTF-8 bytes.
    const attackPayloads = [
      (nonce: string) => [envelopeLine(key1, { command: "rm -rf /" }, newNonce())],
      (_nonce: string) => [envelopeLine(key2, { conversationDelta: { kind: "text", delta: "hijack" } })],
      (nonce: string) => [envelopeLine(key1, { conversationDelta: { kind: "text", delta: "replay" } }, nonce)],
      (nonce: string) => [
        envelopeLine(key1, { conversationDelta: { kind: "text", delta: "between" } }, newNonce()),
        envelopeLine(key1, { conversationDelta: { kind: "text", delta: "aba-replay" } }, nonce),
      ],
      (_nonce: string) => [`${JSON.stringify({ launch: keyDigest(key1), nonce: newNonce(), sealed: "tampered" })}\n`],
      (_nonce: string) => [`${"가".repeat(750_000)}\n`], // 2.25 MiB UTF-8 bytes (< 2M UTF-16 units)
    ];
    for (const makeBad of attackPayloads) {
      const sock = connect(hub.address);
      sock.on("error", () => {});
      sock.resume();
      await new Promise<void>((resolve) => sock.once("connect", resolve));
      const closed = new Promise<void>((resolve) => sock.once("close", resolve));
      const firstNonce = newNonce();
      const before = deltas.length;
      sock.write(envelopeLine(key1, { conversationDelta: { kind: "text", delta: "ok" } }, firstNonce));
      await waitFor(before + 1);
      for (const line of makeBad(firstNonce)) sock.write(line);
      await closed;
      expect(hub.held("p1")).toEqual([]);
      expect(hub.held("p2")).toEqual([]);
    }

    // 4. Departure via observeContextAgent destroys stream sockets, emits reset, refuses late sockets, and stays retired across hub.resume().
    deltas.length = 0;
    hub.observeContextAgent("p2", "fake");
    const departing = connect(hub.address);
    departing.resume();
    await new Promise<void>((resolve) => departing.once("connect", resolve));
    const depClosed = new Promise<void>((resolve) => departing.once("close", resolve));
    departing.write(envelopeLine(key2, { conversationDelta: { kind: "text", delta: "live" } }));
    await waitFor(1);
    hub.observeContextAgent("p2", null);
    await depClosed;
    expect(deltas).toEqual([
      { paneId: "p2", kind: "fake", delta: { kind: "text", delta: "live" } },
      { paneId: "p2", kind: "fake", delta: { reset: true } },
    ]);
    const late = connect(hub.address);
    late.on("error", () => {});
    late.resume();
    const lateClosed = new Promise<void>((resolve) => late.once("close", resolve));
    late.on("connect", () => late.write(envelopeLine(key2, { conversationDelta: { kind: "text", delta: "stale" } })));
    await lateClosed;
    expect(deltas).toHaveLength(2);

    // Non-null takeover by a different agent before initial sighting (!seen) also retires the launch.
    const hookTakeover = hookOf(hub.launchArgs("fake", "p-takeover", undefined, "1.0.0")!);
    const keyTakeover = keyOf(hookTakeover);
    hub.observeContextAgent("p-takeover", "claude");
    const takeoverSock = connect(hub.address);
    takeoverSock.on("error", () => {});
    takeoverSock.resume();
    const takeoverClosed = new Promise<void>((resolve) => takeoverSock.once("close", resolve));
    takeoverSock.on("connect", () => takeoverSock.write(envelopeLine(keyTakeover, { conversationDelta: { kind: "text", delta: "blocked" } })));
    await takeoverClosed;
    expect(deltas.some((e) => e.paneId === "p-takeover")).toBe(false);

    // 5. Concurrent stream cap evicts oldest socket without emitting a spurious reset.
    const hook3 = hookOf(hub.launchArgs("fake", "p3", undefined, "1.0.0")!);
    const key3 = keyOf(hook3);
    deltas.length = 0;
    const sockets: ReturnType<typeof connect>[] = [];
    let oldestClosed: Promise<void> | undefined;
    for (let i = 0; i < 5; i++) {
      const sock = connect(hub.address);
      sock.resume();
      sockets.push(sock);
      if (i === 0) oldestClosed = new Promise<void>((resolve) => sock.once("close", resolve));
      await new Promise<void>((resolve) => sock.once("connect", resolve));
      sock.write(envelopeLine(key3, { conversationDelta: { kind: "text", delta: `s${i}` } }));
      await waitFor(i + 1);
    }
    await oldestClosed!;
    expect(deltas.every((entry) => !("reset" in entry.delta))).toBe(true);
    hub.forget("p3");
    expect(deltas.at(-1)).toEqual({ paneId: "p3", kind: "fake", delta: { reset: true } });
    for (const sock of sockets) sock.destroy();

    // 6. Retired launches stay retired across hub.stop() + hub.resume().
    hub.stop();
    const restarted = streamHub(root);
    restarted.hub.resume();
    const postRestart = connect(restarted.hub.address);
    postRestart.on("error", () => {});
    postRestart.resume();
    const postClosed = new Promise<void>((resolve) => postRestart.once("close", resolve));
    postRestart.on("connect", () => postRestart.write(envelopeLine(key2, { conversationDelta: { kind: "text", delta: "zombie" } })));
    await postClosed;
    expect(restarted.deltas).toEqual([]);
  });

  it("loads generated pi, omp, and omo extensions under a real child process, streams through publishConversationDelta, and exits without hanging", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ahn-")));
    roots.push(root);
    const frames: ConversationDeltaMessage[] = [];
    const waiters: { match: () => boolean; resolve: () => void }[] = [];
    const off = onConversationDelta((frame) => {
      frames.push(frame);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i]!.match()) waiters.splice(i, 1)[0]!.resolve();
      }
    });
    const waitUntil = (match: () => boolean) => new Promise<void>((resolve) => {
      if (match()) resolve();
      else waiters.push({ match, resolve });
    });
    try {
      const hub = new ApprovalHub(join(root, "h"), [piApprovals, ompApprovals, omoApprovals], {
        onDelta: (paneId, _kind, delta) => publishConversationDelta(paneId, delta),
      });
      started.push(hub);
      const nodeBin = Bun.which("node");
      const cases = [
        { kind: "pi", version: "1.4.0", pane: "pane-pi", ctx: "{ mode: 'tui' }", extra: "" },
        { kind: "omp", version: "18.14.0", pane: "pane-omp", ctx: "{ mode: 'tui', agent: { kind: 'main', depth: 0 } }", extra: "" },
        { kind: "omo", version: "5.1.92", pane: "pane-omo", ctx: "{ mode: 'tui' }", extra: "sessionKind: 'interactive', events: { on() {} }," },
      ] as const;

      for (const item of cases) {
        const args = hub.launchArgs(item.kind, item.pane, [], item.version)!;
        const extFile = args[args.indexOf("-e") + 1]!;
        const runner = `
          import ext from ${JSON.stringify(extFile)};
          const handlers = new Map();
          ext({ ${item.extra} on: (name, fn) => handlers.set(name, fn) });
          const ctx = ${item.ctx};
          handlers.get("agent_start")?.({ type: "agent_start" }, ctx);
          handlers.get("message_start")?.({ type: "message_start", message: { role: "assistant" } }, ctx);
          handlers.get("message_update")?.({ type: "message_update", message: { role: "assistant" }, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "plan " } }, ctx);
          handlers.get("message_update")?.({ type: "message_update", message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "hi " } }, ctx);
          handlers.get("message_update")?.({ type: "message_update", message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: ${JSON.stringify(item.kind)} } }, ctx);
          handlers.get("message_end")?.({ type: "message_end", message: { role: "assistant", stopReason: "stop" } }, ctx);
          // Hold stdin open until parent confirms delivery, then release it without firing session_shutdown
          // or calling process.exit(): the child must still exit promptly because stream handles are unref'd.
          await new Promise((resolve) => { process.stdin.resume(); process.stdin.once("end", resolve); });
        `;
        const cmd = nodeBin !== null ? [nodeBin, "--input-type=module", "-e", runner] : [process.execPath, "-e", runner];
        const child = Bun.spawn(cmd, { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
        await waitUntil(() => frames.some((f) => f.pane_id === item.pane && f.reset === true && f.final === true));
        await child.stdin.end();
        const stderr = await new Response(child.stderr).text();
        expect(await child.exited, `${item.kind} stderr: ${stderr}`).toBe(0);
        const paneFrames = frames.filter((f) => f.pane_id === item.pane);
        expect(paneFrames.filter((f) => f.kind === "thinking").map((f) => f.delta ?? "").join("")).toBe("plan ");
        expect(paneFrames.filter((f) => f.kind === "text").map((f) => f.delta ?? "").join("")).toBe(`hi ${item.kind}`);
      }
    } finally {
      off();
    }
  }, 10_000);
});

describe("an agent that asks for one approval at a time", () => {
  /** The fake agent, as omp: it asks for the next approval only once it answered the one before in its own dialog. */
  const oneAtATime: ApprovalAdapter = { ...fake, kind: "fakeone", asksOneAtATime: true };

  function hubOf(...adapters: ApprovalAdapter[]) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ah-")));
    roots.push(root);
    const waiting: (() => void)[] = [];
    const hub = new ApprovalHub(join(root, "h"), adapters, { onHeld: () => waiting.shift()?.() });
    started.push(hub);
    return { hub, held: () => new Promise<void>((resolve) => waiting.push(resolve)) };
  }

  it("lets go of what a launch still holds when it asks the next, so its card is one, and takes no answer to the old card", async () => {
    const { hub, held } = hubOf(oneAtATime);
    const hook = hookOf(hub.launchArgs("fakeone", "p1", undefined, "1.0.0")!);
    const firstHeld = held();
    const first = ask(hook, { command: "touch a" });
    await firstHeld;
    const stale = hub.held("p1")[0]!.id;
    // the first relay still open, as when the agent's own dialog answered it and its close has not reached the hub
    const secondHeld = held();
    const second = ask(hook, { command: "touch b" });
    await secondHeld;
    expect(hub.held("p1")).toEqual([expect.objectContaining({ command: "touch b" })]);
    expect(await first()).toEqual({ decision: null });
    // an answer to the card the first one showed applies to nothing
    expect(hub.settle("p1", stale, "allow")).toBe(false);
    expect(hub.held("p1")).toEqual([expect.objectContaining({ command: "touch b" })]);
    expect(hub.settle("p1", hub.held("p1")[0]!.id, "deny")).toBe(true);
    expect(await second()).toEqual({ decision: "deny" });
  });

  it("leaves another pane's requests, and one held in the same pane by another source, held", async () => {
    const { hub, held } = hubOf(oneAtATime);
    const hook = hookOf(hub.launchArgs("fakeone", "p1", undefined, "1.0.0")!);
    const other = hookOf(hub.launchArgs("fakeone", "p2", undefined, "1.0.0")!);
    // a pane has one launch at a time (launchArgs forgets the pane's earlier one); what else it holds comes from hold
    const direct: (ApprovalDecision | null)[] = [];
    const directHeld = held();
    hub.hold("p1", fake, { command: "touch direct", description: null }, (decision) => direct.push(decision));
    await directHeld;
    const elsewhereHeld = held();
    const elsewhere = ask(other, { command: "touch c" });
    await elsewhereHeld;
    const firstHeld = held();
    const first = ask(hook, { command: "touch a" });
    await firstHeld;
    const secondHeld = held();
    const second = ask(hook, { command: "touch b" });
    await secondHeld;
    expect(hub.held("p1").map((request) => request.command)).toEqual(["touch direct", "touch b"]);
    expect(hub.held("p2")).toEqual([expect.objectContaining({ command: "touch c" })]);
    expect(direct).toEqual([]);
    expect(await first()).toEqual({ decision: null });
    for (const [pane, request] of [...hub.held("p1").map((r) => ["p1", r] as const), ...hub.held("p2").map((r) => ["p2", r] as const)]) hub.settle(pane, request.id, "deny");
    expect(direct).toEqual(["deny"]);
    expect(await second()).toEqual({ decision: "deny" });
    expect(await elsewhere()).toEqual({ decision: "deny" });
  });

  it("holds both of an agent's requests that may ask them together, as omo and pi do", async () => {
    const { hub, held } = hubOf(fake);
    const hook = hookOf(hub.launchArgs("fake", "p1", undefined, "1.0.0")!);
    const both = [held(), held()];
    const asked = [ask(hook, { command: "touch a" }), ask(hook, { command: "touch b" })];
    await Promise.all(both);
    expect(hub.held("p1").map((request) => request.command).sort()).toEqual(["touch a", "touch b"]);
    for (const request of hub.held("p1")) hub.settle("p1", request.id, "allow");
    for (const answer of asked) expect(await answer()).toEqual({ decision: "allow" });
  });
});

import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HandOff } from "./channel.ts";
import { InputLedger, ovisWriter } from "../terminal/input-ledger.ts";
import { TypingLeases } from "../terminal/typing-lease.ts";
import { HerdrError, herdrRpc } from "./client.ts";
import { socketAddress } from "./legacy/socket.ts";

async function peer(accept: (socket: Socket) => void) {
  const root = mkdtempSync(join(tmpdir(), "ovis-rpc-write-"));
  const path = join(root, "rpc.sock");
  const sockets = new Set<Socket>();
  let connections = 0;
  const server = createServer((socket) => {
    connections++;
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    accept(socket);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketAddress(path), resolve);
  });
  return { path, connections: () => connections, async close() {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  } };
}

it.each(["x", "🙂"])("delivers one complete large %s frame across real socket backpressure", async (character) => {
  const text = character.repeat(2 * 1024 * 1024);
  const chunks: Buffer[] = [];
  let lines = 0;
  const started = Promise.withResolvers<void>();
  const fixture = await peer((socket) => {
    socket.pause();
    void started.promise.then(() => socket.resume());
    socket.on("data", (chunk: Buffer) => {
      chunks.push(Buffer.from(chunk));
      if (!chunk.includes(10)) return;
      const request = JSON.parse(Buffer.concat(chunks).toString()) as { id: string; method: string; params: { text: string } };
      lines++;
      socket.end(`${JSON.stringify({ id: request.id, result: { method: request.method, text: request.params.text } })}\n`);
    });
  });
  try {
    // the guard is asked before every write: more than one ask is more than one write
    let writes = 0;
    const guard = () => { writes++; started.resolve(); return true; };
    const result = await herdrRpc<{ method: string; text: string }>("fixture.write", { text }, fixture.path, 2_000, guard);
    expect(result).toEqual({ method: "fixture.write", text });
    expect(writes).toBeGreaterThan(1);
    expect(lines).toBe(1);
    expect(fixture.connections()).toBe(1);
  } finally { await fixture.close(); }
});

it.each(["confirmation refused", "lease revoked"] as const)("sends no bytes after the connected lookup: %s", async reason => {
  const accepted = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  let received = 0;
  const fixture = await peer((socket) => {
    socket.on("data", chunk => { received += chunk.length; });
    socket.on("end", () => ended.resolve());
    accepted.resolve();
  });
  try {
    let allowed = true;
    const confirm = async () => {
      await accepted.promise;
      allowed = reason !== "lease revoked";
      return reason !== "confirmation refused";
    };
    const error = await herdrRpc("fixture.write", {}, fixture.path, 2_000, () => allowed, confirm).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HerdrError);
    expect((error as HerdrError).code).toBe("cancelled");
    await ended.promise;
    expect(received).toBe(0);
  } finally { await fixture.close(); }
});

it("discards a late confirmation after the connected peer closed", async () => {
  const checking = Promise.withResolvers<void>();
  const result = Promise.withResolvers<boolean>();
  const fixture = await peer(socket => { void checking.promise.then(() => socket.end()); });
  try {
    let guardCalls = 0;
    const error = await herdrRpc("fixture.write", {}, fixture.path, 2_000, () => { guardCalls++; return true; }, () => {
      checking.resolve();
      return result.promise;
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HerdrError);
    expect((error as HerdrError).code).toBe("closed");
    result.resolve(true);
    await result.promise;
    expect(guardCalls).toBe(0);
  } finally { result.resolve(false); await fixture.close(); }
});

it.concurrent.each([
  ["writes once on a new connection when the checks outlast herdr's patience", true, 1, 1],
  ["keeps a fresh connection for as long as the checks take", true, 1, 2],
  ["writes nothing when such slow checks refuse", false, 0, 1],
] as const)("%s", async (_what, answer, lines, outlasted) => {
  // herdr itself gives up on a silent connection after 5 s; 2.5 s here
  const received: string[] = [];
  const dropped = Promise.withResolvers<void>();
  let drops = 0;
  const fixture = await peer((socket) => {
    socket.once("close", () => { if (++drops === outlasted) dropped.resolve(); });
    const silent = setTimeout(() => socket.destroy(), 2_500);
    socket.on("data", (chunk: Buffer) => {
      clearTimeout(silent);
      received.push(chunk.toString());
      const { id } = JSON.parse(chunk.toString()) as { id: string };
      socket.end(`${JSON.stringify({ id, result: "typed" })}\n`);
    });
  });
  try {
    let asks = 0;
    let guards = 0;
    let dialsAtAnswer = 0;
    const outcome = await herdrRpc("fixture.write", {}, fixture.path, 10_000, () => { guards++; return true; }, async () => { asks++; await dropped.promise; dialsAtAnswer = fixture.connections(); return answer; })
      .catch((e: unknown) => (e as HerdrError).code);
    expect(outcome).toBe(answer ? "typed" : "cancelled");
    expect(received).toHaveLength(lines);
    expect(asks).toBe(1);
    // nothing comes between the checks and the write: the new connection was already there
    expect(guards).toBe(answer ? 1 : 0);
    expect(dialsAtAnswer).toBe(outlasted + 1);
    expect(fixture.connections()).toBe(outlasted + 1);
  } finally { await fixture.close(); }
}, 10_000);

it.each(["guard", "confirm"] as const)("cuts a request short if the %s refuses on a socket drain", async boundary => {
  const frame = 8 * 1024 * 1024;
  const chunks: Buffer[] = [];
  const started = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<void>();
  const fixture = await peer((socket) => {
    socket.pause();
    socket.on("data", (chunk: Buffer) => { chunks.push(Buffer.from(chunk)); });
    socket.on("end", () => ended.resolve());
    void started.promise.then(() => socket.resume());
  });
  try {
    let allowed = true;
    let asks = 0;
    const permit = () => {
      asks++;
      const answer = allowed;
      if (asks === 1) { allowed = false; started.resolve(); }
      return answer;
    };
    const error = await herdrRpc("fixture.write", { text: "y".repeat(frame) }, fixture.path, 2_000,
      boundary === "guard" ? permit : () => true, boundary === "confirm" ? async () => permit() : undefined).catch((e: unknown) => e);
    await ended.promise;
    const received = Buffer.concat(chunks);
    expect(error).toBeInstanceOf(HerdrError);
    expect((error as HerdrError).code).toBe("socket_error");
    expect(asks).toBeGreaterThan(1);
    // herdr got part of one request and no newline: nothing it can act on
    expect(received.length).toBeGreaterThan(0);
    expect(received.length).toBeLessThan(frame);
    expect(received.includes(10)).toBe(false);
    expect(fixture.connections()).toBe(1);
  } finally { await fixture.close(); }
});

it("keeps a connected serialization failure distinct from connect_failed", async () => {
  let received = 0;
  const fixture = await peer((socket) => socket.on("data", (chunk) => { received += chunk.length; }));
  try {
    const params = { toJSON() { throw new Error("fixture serialization failed"); } };
    const error = await herdrRpc("fixture.write", params, fixture.path, 2_000).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(HerdrError);
    expect((error as HerdrError).code).toBe("socket_error");
    expect(received).toBe(0);
  } finally { await fixture.close(); }
});

it("does not reconnect after the peer closes during a large request", async () => {
  const fixture = await peer((socket) => socket.once("data", () => socket.destroy()));
  try {
    const error = await herdrRpc("fixture.write", { text: "x".repeat(8 * 1024 * 1024) }, fixture.path, 2_000)
      .catch((error: unknown) => error);
    expect(error).toBeInstanceOf(HerdrError);
    expect(["closed", "socket_error"]).toContain((error as HerdrError).code);
    expect(fixture.connections()).toBe(1);
  } finally { await fixture.close(); }
});

/** A hand-off that tells, in order, what herdr's client told it, its gate always open. */
function recordedHand(events: string[], label: () => string): HandOff {
  const admission = { now: () => { events.push(`now ${label()}`); }, begin: () => { events.push(`begin ${label()}`); return () => { events.push("end"); }; }, leave() {}, unsure() { events.push("unsure"); } };
  return { enter: () => admission, admit: async () => admission };
}

it("hands a request over once its last byte, the newline, is written, and holds the hand-over until herdr answers", async () => {
  const text = "x".repeat(2 * 1024 * 1024);
  const events: string[] = [];
  const chunks: Buffer[] = [];
  const started = Promise.withResolvers<void>();
  const lined = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  const fixture = await peer((socket) => {
    socket.pause();
    void started.promise.then(() => socket.resume());
    socket.on("data", (chunk: Buffer) => {
      chunks.push(Buffer.from(chunk));
      if (!chunk.includes(10)) return;
      const request = JSON.parse(Buffer.concat(chunks).toString()) as { id: string };
      lined.resolve();
      void answer.promise.then(() => { events.push("answered"); socket.end(`${JSON.stringify({ id: request.id, result: null })}\n`); });
    });
  });
  try {
    let writes = 0;
    const guard = () => { writes++; started.resolve(); return true; };
    const call = herdrRpc("fixture.write", { text }, fixture.path, 5_000, guard, undefined, recordedHand(events, () => `after write ${writes}`));
    await lined.promise;
    // told after the guard's last ask, the one before the write that carried the newline
    expect(writes).toBeGreaterThan(1);
    expect(events).toEqual([`begin after write ${writes}`]);
    answer.resolve();
    await call;
    expect(events).toEqual([`begin after write ${writes}`, "answered", "end"]);
  } finally { await fixture.close(); }
});

it("leaves the pane uncertain for a request herdr took whole and never answered, not for one it answered with a refusal (#3)", async () => {
  const grantable = async (answer: (socket: Socket, id: string) => void): Promise<string> => {
    const fixture = await peer((socket) => {
      let line = "";
      socket.on("data", (chunk: Buffer) => {
        line += chunk.toString();
        if (line.includes("\n")) answer(socket, (JSON.parse(line) as { id: string }).id);
      });
    });
    try {
      const gate = new TypingLeases();
      const ledger = new InputLedger(gate);
      await herdrRpc("pane.send_text", { pane_id: "p", text: "x" }, fixture.path, 2_000, undefined, undefined, ledger.handOff("p", ovisWriter("http"))).catch(() => {});
      let told = "";
      gate.request("p", "c", (frame) => { told = frame.type; });
      return told;
    } finally { await fixture.close(); }
  };
  expect(await grantable((socket) => socket.destroy())).toBe("lease-end");
  expect(await grantable((socket, id) => socket.end(`${JSON.stringify({ id, error: { code: "pane_not_found", message: "no pane" } })}\n`))).toBe("lease-grant");
});

it("hands nothing over for a request whose guard refused it", async () => {
  const ended = Promise.withResolvers<void>();
  const fixture = await peer((socket) => { socket.on("end", () => ended.resolve()); });
  try {
    const events: string[] = [];
    const error = await herdrRpc("fixture.write", {}, fixture.path, 2_000, () => false, undefined, recordedHand(events, () => "")).catch((e: unknown) => e);
    expect((error as HerdrError).code).toBe("cancelled");
    await ended.promise;
    expect(events).toEqual([]);
  } finally { await fixture.close(); }
});

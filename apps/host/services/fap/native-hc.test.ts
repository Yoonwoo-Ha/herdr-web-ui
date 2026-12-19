import { expect, it } from "bun:test";
import { FakeHcCore } from "../../../../packages/hc/core.fake.ts";
import { NativeHcConnection } from "./native-hc.ts";

it("refuses an old core before opening a native SDK connection", async () => {
  const original = new FakeHcCore({ version: "0.1.22" });
  let dialed = false;
  const client = new NativeHcConnection(() => original.transport(), "/test/socket", () => false, async () => {
    dialed = true;
    throw new Error("Unexpected SDK connection");
  });
  try {
    await expect(client.call("terminal.run", {})).rejects.toMatchObject({ kind: "bad_hello" });
    expect(dialed).toBe(false);
  } finally { client.close(); }
});

it("does not send a command to a different core or replay it when the SDK loses the reply", async () => {
  const original = new FakeHcCore();
  let core = "different";
  let calls = 0;
  let retired = 0;
  const client = new NativeHcConnection(() => original.transport(), "/test/socket", () => false, async endpoint => {
    expect(endpoint).toBe("/test/socket");
    return {
      hello: { core: { id: core }, features: [] },
      async call() { calls++; throw new Error("Lost reply"); },
      async subscribe() { throw new Error("Unexpected subscription"); },
      async attach() { throw new Error("Unexpected attach"); },
      close() { retired++; },
    };
  });
  try {
    await expect(client.call("terminal.run", { argv: ["shell"] })).rejects.toThrow("verify");
    expect(calls).toBe(0);
    core = "fake0000";
    await expect(client.call("terminal.run", { argv: ["shell"] })).rejects.toThrow("lost");
    expect(calls).toBe(1);
    expect(retired).toBe(2);
    expect(original.log.some(entry => entry.what === "call" && entry.method === "terminal.run")).toBe(false);
  } finally { client.close(); }
});

it("keeps terminal views connected when one SDK call times out and never replays the request", async () => {
  const original = new FakeHcCore();
  let retired = 0;
  let opened = 0;
  const calls: string[] = [];
  const client = new NativeHcConnection(() => original.transport(), "/test/socket", () => false, async () => {
    opened++;
    return {
      hello: { core: { id: "fake0000" }, features: [] },
      async call(method) {
        calls.push(method);
        throw new Error(`hc ${method} timed out`);
      },
      async subscribe() { throw new Error("Unexpected subscription"); },
      async attach() { throw new Error("Unexpected attach"); },
      close() { retired++; },
    };
  });
  try {
    await expect(client.call("terminal.read", { terminal: "t1" })).rejects.toMatchObject({ kind: "timeout" });
    await expect(client.call("terminal.run", { argv: ["shell"] })).rejects.toMatchObject({ kind: "timeout" });
    expect(calls).toEqual(["terminal.read", "terminal.run"]);
    expect(opened).toBe(1);
    expect(retired).toBe(0);
  } finally { client.close(); }
});

it("keeps the original final write check and the cancellation path even with the SDK installed", async () => {
  const original = new FakeHcCore();
  let opened = false;
  const client = new NativeHcConnection(() => original.transport(), "/test/socket", () => false, async () => {
    opened = true;
    throw new Error("Unexpected SDK call");
  });
  try {
    const refuse = () => { throw new Error("no longer selected"); };
    await expect(client.call("terminal.run", {}, 5000, undefined, refuse)).rejects.toThrow("no longer selected");
    await expect(client.call("terminal.list", {}, 5000, AbortSignal.abort())).rejects.toThrow("cancelled");
    expect(opened).toBe(false);
  } finally { client.close(); }
});

it("expires a waiting caller before dispatch without cancelling a shared SDK dial", async () => {
  const original = new FakeHcCore();
  const ready = Promise.withResolvers<void>();
  const dialing = Promise.withResolvers<void>();
  const calls: string[] = [];
  const client = new NativeHcConnection(() => original.transport(), "/test/socket", () => false, async () => {
    dialing.resolve();
    await ready.promise;
    return {
      hello: { core: { id: "fake0000" }, features: [] },
      async call(method) { calls.push(method); throw new Error("hc " + method + " timed out"); },
      async subscribe() { throw new Error("Unexpected subscription"); },
      async attach() { throw new Error("Unexpected attach"); },
      close() {},
    };
  });
  try {
    const other = client.call("terminal.list", {});
    await dialing.promise;
    await expect(client.call("terminal.run", {}, 5)).rejects.toMatchObject({ kind: "timeout" });
    ready.resolve();
    await expect(other).rejects.toMatchObject({ kind: "timeout" });
    expect(calls).toEqual(["terminal.list"]);
  } finally { ready.resolve(); client.close(); }
});

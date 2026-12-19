import { expect, it } from "bun:test";
import { nativeBridge, nativeEnabled, type LocalSdk } from "./native-sdk.ts";
import { runBorrowedTask, type BorrowSelection } from "./borrowed-worker.ts";

const hello = {
  kind: "ok", link: 1, host_id: "local-a", access: "operate", preset_ceiling: "full-access",
  ops: ["thread_send", "thread_read", "thread_create", "hello"],
} as const;
function client(overrides: Partial<LocalSdk> = {}): LocalSdk {
  return {
    call: async op => op === "hello" ? hello : { kind: "ok" },
    async *subscribe() { yield { kind: "cursor", seq: 0 }; },
    close: async () => {},
    ...overrides,
  };
}

it("requires explicit native SDK access and respects an existing command", () => {
  expect(nativeEnabled({})).toBe(false);
  expect(nativeEnabled({ OVIS_FAP_NATIVE: "1" })).toBe(true);
  expect(nativeEnabled({ OVIS_FAP_NATIVE: "1", OVIS_FAP_LINK_COMMAND: "[]" })).toBe(false);
});

it("checks the current agent host and caller just before dispatch and never retries a lost write", async () => {
  const writes: string[] = [];
  const sdk = client({ call: async op => {
    if (op === "hello") return hello;
    writes.push(op);
    throw new Error("private");
  } });
  const bridge = nativeBridge(async () => sdk);
  const send = (id: string, allowed: boolean) => bridge.callOnHost(id, "thread_send", { message: "one" }, { allowed: () => allowed });
  expect(await send("changed", true)).toMatchObject({ kind: "error", error: { details: { reason: "host_changed" } } });
  expect(await send("local-a", false)).toMatchObject({ kind: "error" });
  expect(await bridge.call("hello", {})).toMatchObject({ kind: "error" });
  expect(writes).toEqual([]);
  const result = await send("local-a", true);
  expect(result).toMatchObject({ kind: "error", error: { details: { reason: "delivery_unknown", prior_effect: true } } });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(writes).toEqual(["thread_send"]);
  await bridge.close();
  expect(await send("local-a", true)).toMatchObject({ kind: "error" });
});

it("drops a revoked pending call and closes a subscription still waiting on its first event", async () => {
  const ready = Promise.withResolvers<LocalSdk>();
  const stop = new AbortController();
  const bridge = nativeBridge(() => ready.promise);
  const actions: string[] = [];
  const result = bridge.call("thread_create", {}, { signal: stop.signal });
  stop.abort();
  expect(await result).toMatchObject({ kind: "error", error: { details: { reason: "aborted" } } });
  ready.resolve(client({ call: async op => { actions.push(op); return hello; } }));
  expect(await bridge.hello()).toMatchObject({ host_id: "local-a" });
  expect(actions).not.toContain("thread_create");
  const iterator = bridge.subscribe({ thread: "t", signal: stop.signal })[Symbol.asyncIterator]();
  expect((await iterator.next()).done).toBe(true);
  await bridge.close();
});

it("borrows exactly one confirmed assignment, refuses a second dispatch and drains on release", async () => {
  const thread = crypto.randomUUID();
  const selection: BorrowSelection = { core_id: "core", conversation: "current", harness: "agy",
    terminal: { address: "t1", cwd: "/work" } as BorrowSelection["terminal"] };
  const order: string[] = [];
  let send = async () => "";
  const sdk = client({
    async call(op) {
      if (op === "thread_send") {
        expect(await send()).toBe("report");
        await expect(send()).rejects.toThrow("changed");
        return { kind: "ok", thread, turn_id: "t0001" };
      }
      return { kind: "ok", turn: { turn_id: "t0001", status: "success" } };
    },
    async close() { order.push("close"); },
  });
  await runBorrowedTask("task", "review", {
    async inspect() { return selection; },
    async dispatch() { order.push("submit"); return "report"; },
  }, {
    open: async cwd => { expect(cwd).toBe("/work"); return sdk; },
    borrow: async (_client, options) => {
      expect(options).toMatchObject({ permission_preset: "full-access", requests: "wait", selected: selection });
      send = () => options.owner.dispatch({ thread, turn_id: "t0001", message: "review", signal: new AbortController().signal,
        terminal: selection.terminal, conversation: selection.conversation });
      return { thread, release: async () => { order.push("release"); return { kind: "ok", closed: true }; } };
    },
  });
  expect(order).toEqual(["submit", "release", "close"]);
});

it("reports grant and SDK cleanup failures even when the original send failed", async () => {
  for (const failed of ["release", "close"]) {
    const selection: BorrowSelection = { core_id: "core", conversation: "test", harness: "agy",
      terminal: { address: "t1", cwd: "/work" } as BorrowSelection["terminal"] };
    let closed = false;
    const sdk = client({ close: async () => { closed = true; if (failed === "close") throw new Error("close"); } });
    await expect(runBorrowedTask("task", "review", {
      async inspect() { return selection; }, async dispatch() { throw new Error("unexpected send"); },
    }, {
      open: async () => sdk,
      borrow: async () => ({ thread: crypto.randomUUID(), release: async () => ({ kind: "ok", closed: failed !== "release" }) }),
    })).rejects.toThrow("release unconfirmed");
    expect(closed).toBe(true);
  }
});

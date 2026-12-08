import { expect, it } from "bun:test";
import { enrollPc } from "./join.ts";
import { memoryAccountStore } from "./store.ts";

const plan = { account: "account", done: [], introduce: {
  keys: ["key-already-admitted"],
  pc: { server_id: "source", server_public_key: "server-key", relay: "wss://relay.invalid", name: "Desk" },
  to: ["peer"],
} };

it("completes a legacy introduction-only plan without repeating the enrollment or contacting peers", async () => {
  const store = memoryAccountStore();
  await store.set("enrolls", { source: plan, other: { account: "account", done: [] } });
  const unexpected = async (path: string): Promise<Response> => { throw new TypeError(`Unexpected request: ${path}`); };
  expect(await enrollPc({ store, account: "account", serverId: "source", fetch: unexpected,
    others: [{ serverId: "peer", fetch: unexpected }] })).toMatchObject({ finished: true, admitted: ["key-already-admitted"] });
  expect(await store.get("enrolls")).toEqual({ other: { account: "account", done: [] } });
});

it("preserves a legacy plan if ownership is lost before acknowledging it", async () => {
  const store = memoryAccountStore();
  await store.set("enrolls", { source: plan });
  const cancellation = new DOMException("Source pairing was forgotten", "AbortError");
  await expect(enrollPc({ store, account: "account", serverId: "source",
    fetch: async () => { throw new TypeError("The legacy plan has already enrolled"); },
    assertOwned: async () => { throw cancellation; },
  })).rejects.toBe(cancellation);
  expect(await store.get("enrolls")).toEqual({ source: plan });
});

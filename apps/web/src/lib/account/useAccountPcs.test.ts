import { afterEach, beforeEach, expect, it } from "bun:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { AccountService } from "../../../../../packages/account/service.ts";
import { type DirectoryPc } from "../../../../../packages/account/service-wire.ts";
import { memoryAccountStore, type AccountSession } from "../../../../../packages/account/store.ts";
import { signedInAccount } from "./useAccountPcs.ts";

const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator");
beforeEach(() => { Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Mozilla/5.0 (X11; Linux x86_64)", maxTouchPoints: 0 } }); });
afterEach(() => { if (saved) Object.defineProperty(globalThis, "navigator", saved); else Reflect.deleteProperty(globalThis, "navigator"); });

const session = (account: string, no: number): AccountSession => ({ service: "https://account.test", account, provider: "github", access_token: `a-${no}`, refresh_token: `r-${no}`, expires_at: Date.now() + 3_600_000 });

function service(first: AccountSession, pcs: readonly DirectoryPc[] = []) {
  const made = {
    session: async () => first,
    forSignIn: () => ({
      listPcs: async () => pcs,
    }),
  } as unknown as AccountService;
  return { made };
}

it("offers only PCs whose account join completed or whose mailbox has checked in", async () => {
  const dir = (name: string, completed: boolean, seen: boolean): DirectoryPc => {
    const key = generateKeyPair().publicKey;
    const at = new Date().toISOString();
    return {
      server_id: deriveServerId(key), public_key: bytesToHex(key), relay: "wss://relay.ovis.sh",
      label: name, added_at: at, last_seen_at: seen ? at : null, completed_at: completed ? at : null,
      admitted_at: at,
    };
  };
  const pcs = [dir("Only listed", false, false), dir("Completed", true, false), dir("Checked in", false, true)];
  const source = signedInAccount(service(session("acct", 1), pcs).made);

  expect((await source.list())?.pcs.map((pc) => pc.name).sort()).toEqual(["Checked in", "Completed"]);
});

it("does not offer a directory PC with malformed check-in timestamps", async () => {
  const store = memoryAccountStore();
  await store.set("session", session("acct", 1));
  const pcs = ["", "not a date", "0", "2026-02-30T00:00:00.000Z"].map((timestamp) => {
    const key = generateKeyPair().publicKey;
    return {
      server_id: deriveServerId(key), public_key: bytesToHex(key), relay: "wss://relay.ovis.sh",
      label: `PC (${timestamp})`, added_at: new Date().toISOString(), last_seen_at: timestamp,
      completed_at: null,
    };
  });
  const account = new AccountService({ store, fetch: async () => Response.json({ pcs }) });

  expect(await signedInAccount(account).list()).toEqual({ account: "acct", pcs: [] });
});

it("offers the sidebar a verified pairing route even when the old service sends an unreadable window", async () => {
  const key = generateKeyPair().publicKey;
  const at = new Date().toISOString();
  const store = memoryAccountStore();
  await store.set("session", session("acct", 1));
  const account = new AccountService({ store, fetch: async () => Response.json({ pcs: [{ server_id: deriveServerId(key), public_key: bytesToHex(key),
    label: "Desk", relay: "wss://relay.ovis.sh", added_at: at, last_seen_at: at, completed_at: at, new_until: "unreadable" }] }) });
  const listed = (await signedInAccount(account).list())?.pcs;
  expect(listed).toMatchObject([{ server_id: deriveServerId(key), join: { relay: "wss://relay.ovis.sh" } }]);
  expect(listed?.[0]).not.toHaveProperty("new_until_unreadable");
});

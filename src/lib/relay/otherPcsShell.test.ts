import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { MyPc } from "../account/myPcs.ts";
import type { SignInKey } from "../account/store.ts";
import { fakeIndexedDB } from "../indexedDB.fake.ts";
import { openPage } from "../page.fixture.ts";
import { shellOtherPcs, type ShellAccount } from "./otherPcsShell.ts";

describe("the account's PCs the sidebar lists (shellOtherPcs, pcOpenability)", () => {
  const indexed = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  let page: ReturnType<typeof openPage>;
  beforeEach(() => { page = openPage(); Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDB().factory }); });
  afterEach(async () => {
    if (indexed) Object.defineProperty(globalThis, "indexedDB", indexed); else Reflect.deleteProperty(globalThis, "indexedDB");
    await page.close();
  });

  // an account PC the account's key opens: trusted, confirmed, past its new window, nothing saved on this device
  const row: MyPc = { server_id: "a".repeat(32), name: "Desk", offline: false, outdated: false, last_seen_at: new Date().toISOString(), added_at: new Date(Date.now() - 864e5).toISOString(),
    new_until: null, listed: true, joined: true, paired: false, linked: false, join: { server_public_key: "server-key", relay: "wss://relay.example" }, accountOpen: true };
  const signedIn = (error: string | null): ShellAccount => ({
    state: { kind: "signed-in", provider: "github", pcs: [row], error }, signedInAs: { account: "acct" },
    openKey: { account: "acct", sign_in_id: "s1", no: 1 } as unknown as SignInKey, reread: async () => {},
  });
  const listed = async (error: string | null) => {
    const pcs = shellOtherPcs({ label: "test", account: signedIn(error) });
    await pcs.readAccount();
    return pcs.accountPcs();
  };

  it("opens a row by the account key when the account's read answered", async () => {
    expect(await listed(null)).toEqual([{ server_id: row.server_id, name: "Desk", relay: "wss://relay.example", server_public_key: "server-key", open: true, off: false }]);
  });

  it("opens none by the account key from the rows a failed read kept, and says why", async () => {
    expect(await listed("The account service could not be reached.")).toEqual([{ server_id: row.server_id, name: "Desk", relay: "wss://relay.example", server_public_key: "server-key", open: false, off: false, reason: "stale_read" }]);
  });
});

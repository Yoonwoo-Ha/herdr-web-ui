import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";

import { PagePcs, usePagePcs } from "../../components/PagePcs.tsx";
import { SidebarAccountPcs } from "../../components/SidebarAccountPcs.tsx";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { memoryAccountStore, type AccountSession } from "../../../../../packages/account/store.ts";
import * as Api from "../api.ts";
import { actUntil, openPage, type Page } from "../page.fixture.ts";
import { SettingsProvider } from "../settings.ts";
import { installOtherPcs, OtherPcs, type OtherPcCandidate } from "../relay/otherPcs.ts";
import { pagePcDeps } from "../relay/pagePcDeps.ts";
import type { MyPc } from "../../../../../next/bridge/lib/account/myPcs.ts";
import type { AccountPcsSource } from "./useAccountPcs.ts";

const OWN_ID = "a".repeat(32);
const OTHER_ID = "b".repeat(32);
const LOCAL_MACHINE: Machine = { id: "local", kind: "local", name: "This PC", enabled: true, state: "connected", error: null, snapshot: null, server_id: OWN_ID };
const LOCAL_OFF_RELAY: Machine = { id: "local", kind: "local", name: "This PC", enabled: true, state: "connected", error: null, snapshot: null };

const PEER: MyPc = {
  server_id: OTHER_ID,
  name: "Desk",
  offline: false,
  outdated: false,
  last_seen_at: new Date().toISOString(),
  added_at: new Date().toISOString(),
  listed: true,
  joined: true,
  paired: false,
  linked: false,
  accountOpen: true,
  join: { relay: "wss://relay.ovis.sh", server_public_key: "verified-key" },
};

let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(async () => {
  installOtherPcs(null);
  await page.close();
});

it("lists account PCs directly in the sidebar even when this PC's own relay is off (ownId is null)", async () => {
  const source: AccountPcsSource = {
    store: memoryAccountStore(),
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [PEER], browserSignInId: "signin-1" }),
  };
  await page.render(
    <SettingsProvider>
      <PagePcs shown machines={[LOCAL_OFF_RELAY]} accountSource={source}>
        <SidebarAccountPcs />
      </PagePcs>
    </SettingsProvider>,
  );
  const row = page.one(".account-pc-group");
  expect(row.textContent).toContain("Desk");
});

it("uses local browser mode on the PC's own window and feeds verified candidates to OtherPcs even without local ownId", async () => {
  await page.close();
  page = openPage("http://127.0.0.1:7317/");
  using _health = spyOn(Api, "fetchBridgeHealth").mockResolvedValue({ ok: true, auth: { required: false, authenticated: true }, bridge_protocol: 1, own_window: { port: 7317 } });
  const modes: unknown[] = [];
  const candidates: OtherPcCandidate[][] = [];
  const others = new OtherPcs({
    ...pagePcDeps(),
    open: async () => { throw new Error("not opened while folded"); },
    events: () => () => {},
  });
  const setCandidates = others.setCandidates.bind(others);
  others.setCandidates = (next) => { candidates.push([...next]); setCandidates(next); };
  installOtherPcs(others);

  const source: AccountPcsSource = {
    store: memoryAccountStore(),
    account: async () => "acct",
    list: async (_view, browser) => {
      modes.push(browser);
      return { account: "acct", pcs: [PEER], browserSignInId: "window-signin" };
    },
  };
  await page.render(
    <SettingsProvider>
      <PagePcs shown browserDrive machines={[LOCAL_OFF_RELAY]} accountSource={source}>
        <SidebarAccountPcs />
      </PagePcs>
    </SettingsProvider>,
  );
  await actUntil(() => (candidates.at(-1)?.length ?? 0) > 0, "the account's PC to be handed on");
  expect(modes).toEqual(["local"]);
  expect(candidates.at(-1)?.map((pc) => pc.server_id)).toEqual([OTHER_ID]);
});

it("exposes signInAgain and removedSignIn on PagePcs when a sign-in lacks a registered key or was removed", async () => {
  const session: AccountSession = {
    service: "https://account.test",
    account: "acct",
    provider: "github",
    access_token: "a",
    refresh_token: "r",
    expires_at: Date.now() + 3_600_000,
    sign_in_id: "old-signin",
  };
  let signedIn: string | null = "acct";
  const store = memoryAccountStore();
  const source: AccountPcsSource = {
    store,
    account: async () => signedIn,
    list: async () => ({ account: "acct", pcs: [PEER], browserSignInId: null, signInAgain: session }),
  };

  const seen: { signInAgain: AccountSession | null; removed: string | undefined } = { signInAgain: null, removed: undefined };
  function Probe() {
    const ctx = usePagePcs();
    seen.signInAgain = ctx.signInAgain;
    seen.removed = ctx.removedSignIn?.sign_in_id;
    return null;
  }

  await page.render(
    <SettingsProvider>
      <PagePcs shown machines={[LOCAL_MACHINE]} accountSource={source}>
        <Probe />
      </PagePcs>
    </SettingsProvider>,
  );
  expect(seen.signInAgain?.sign_in_id).toBe("old-signin");
  expect(seen.removed).toBeUndefined();

  await store.set("removed_signin", { account: "acct", sign_in_id: "gone-signin" });
  signedIn = null;
  await act(async () => {
    page.window.dispatchEvent(new page.window.Event("ovis:account-session"));
  });
  expect(seen.signInAgain).toBeNull();
  expect(seen.removed).toBe("gone-signin");
});

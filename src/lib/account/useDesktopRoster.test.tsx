import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";

import { windowPcId, type Machine } from "../../../shared/machines.ts";
import { openPage, type Page } from "../page.fixture.ts";
import { ACCOUNT_SIGN_OUT_EVENT } from "./service.ts";
import { indexedAccountStore, type AccountSession } from "./store.ts";
import { useDesktopRoster } from "./useDesktopRoster.ts";

const local: Machine = { id: "local", name: "This PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: null };
const tree: Machine = { ...local, id: windowPcId("a".repeat(32)), kind: "relay", name: "Account tree", server_id: "a".repeat(32) };
let page: Page;
let shown: { ids: string[]; visible: boolean | undefined } | null = null;
beforeEach(() => { page = openPage("http://localhost:4880/"); shown = null; });
afterEach(async () => { await page.close(); });

function Probe() {
  const { own, desktopAccountVisible } = useDesktopRoster([local, tree], true);
  shown = { ids: own.map((pc) => pc.id), visible: desktopAccountVisible };
  return null;
}

async function withStoredSignIn(read: () => Promise<AccountSession | undefined>, check: () => Promise<void>): Promise<void> {
  const get = spyOn(indexedAccountStore, "get").mockImplementation(read as typeof indexedAccountStore.get);
  try { await check(); } finally { get.mockRestore(); }
}

it("keeps a signed-in desktop's account PCs while its stored sign-in cannot be read", async () => {
  const reply = Promise.withResolvers<AccountSession | undefined>();
  await withStoredSignIn(() => reply.promise, async () => {
    await page.render(<Probe />);
    expect(shown).toEqual({ ids: ["local", tree.id], visible: true });
    await act(async () => { reply.reject(new Error("blocked by another window's upgrade")); await reply.promise.catch(() => undefined); });
    expect(shown).toEqual({ ids: ["local", tree.id], visible: true });
  });
});

it("hides the account's PCs once the read finds no sign-in, and at once on Sign out while a read is still out", async () => {
  let reply = Promise.withResolvers<AccountSession | undefined>();
  await withStoredSignIn(() => reply.promise, async () => {
    await page.render(<Probe />);
    await act(async () => { reply.resolve({} as AccountSession); await reply.promise; });
    expect(shown).toEqual({ ids: ["local", tree.id], visible: true });

    reply = Promise.withResolvers<AccountSession | undefined>();
    await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_SIGN_OUT_EVENT)); });
    expect(shown).toEqual({ ids: ["local"], visible: false });
    await act(async () => { reply.resolve(undefined); await reply.promise; });
    expect(shown).toEqual({ ids: ["local"], visible: false });
  });
});

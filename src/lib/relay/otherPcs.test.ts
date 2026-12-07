import { expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage } from "../page.fixture.ts";
import { ACCOUNT_REREAD_MS, OtherPcs, useAccountOtherPcs } from "./otherPcs.ts";

it("reads the account's PCs again each minute while the list is in sight in a shown window, and stops once it is out of sight", async () => {
  let reads = 0;
  const none: readonly never[] = [];
  const pcs = { subscribe: () => () => {}, accountPcs: () => none, readAccount: async () => { reads += 1; } } as unknown as OtherPcs;
  function Probe({ shown }: { readonly shown: boolean }) {
    useAccountOtherPcs(pcs, shown);
    return null;
  }
  // the minute's timer, run by the test; every other timer runs as it would
  const minute = new Map<number, () => void>();
  const originalSet = globalThis.setInterval, originalClear = globalThis.clearInterval;
  const set = spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== ACCOUNT_REREAD_MS) return originalSet(callback, ms, ...rest);
    minute.set(1e9 + minute.size, callback);
    return 1e9 + minute.size - 1;
  }) as unknown as typeof setInterval);
  const clear = spyOn(globalThis, "clearInterval").mockImplementation(((id?: number) => { if (!minute.delete(id!)) originalClear(id); }) as typeof clearInterval);
  const page = openPage();
  let hidden = false;
  Object.defineProperty(page.window.document, "visibilityState", { get: () => hidden ? "hidden" : "visible" });
  try {
    await page.render(createElement(Probe, { shown: true }));
    expect({ reads, timers: minute.size }).toEqual({ reads: 1, timers: 1 });
    await act(async () => { [...minute.values()][0]!(); });
    expect(reads).toBe(2);
    hidden = true;
    await act(async () => { [...minute.values()][0]!(); });
    expect(reads).toBe(2);
    await page.render(createElement(Probe, { shown: false }));
    expect(minute.size).toBe(0);
  } finally {
    await page.close();
    set.mockRestore();
    clear.mockRestore();
  }
});

it("tells its subscribers once the account's PCs were first read, an empty read and a failed one too, so a list waiting on them goes on", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (const fails of [false, true]) {
      const pcs = new OtherPcs({
        open: async () => { throw new Error("no session in this test"); }, events: () => () => {}, hidden: () => false, onVisibility: () => () => {},
        setTimeout: () => () => {}, storage: null, foldKey: (machineId) => machineId,
        account: { rows: () => [], read: async () => { if (fails) throw new Error("the account service did not answer"); } },
      });
      let told = 0;
      pcs.subscribe(() => { told += 1; });
      expect(pcs.accountSettled()).toBe(false);
      await pcs.readAccount();
      expect({ settled: pcs.accountSettled(), told }).toEqual({ settled: true, told: 1 });
    }
  } finally { warn.mockRestore(); }
});

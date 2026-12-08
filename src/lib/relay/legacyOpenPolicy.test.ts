import { expect, it } from "bun:test";
import { memoryAccountStore, type AccountStore } from "../account/store.ts";
import { importAdmissions, readNewWindows } from "./legacyOpenPolicy.ts";
import { openPage } from "../page.fixture.ts";

it("imports an old hold alongside a current hold written by another tab", async () => {
  const page = openPage(), saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: page.window.localStorage });
  try {
    const old = "a".repeat(32), current = "b".repeat(32), until = Date.now() + 3600000;
    localStorage.setItem(`ovis-new-pc:${old}`, String(until));
    const db = memoryAccountStore();
    const read = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    // Another tab publishes a fresh hold after the migrator's first snapshot, before its write.
    const racing: AccountStore = { ...db, async get(name) {
      const snapshot = await db.get(name);
      read.resolve(); await resume.promise;
      return snapshot;
    }, async updateMany(names, change) {
      read.resolve(); await resume.promise;
      return db.updateMany(names, change);
    } };
    const migration = readNewWindows(racing);
    await read.promise;
    await db.set("new_windows", { [old]: until - 100, [current]: until + 1 });
    resume.resolve();
    expect(await migration).toEqual({ [old]: until, [current]: until + 1 });
    expect(await db.get("new_windows")).toEqual({ [old]: until, [current]: until + 1 });
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved); else Reflect.deleteProperty(globalThis, "localStorage");
    await page.close();
  }
}, 5000);

it("caps merged admissions and does not start another write on the same refusal", async () => {
  const page = openPage(), saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: page.window.localStorage });
  try {
    const endpoint = (n: number) => n.toString(16).padStart(64, "0");
    const kept = Array.from({ length: 256 }, (_, i) => endpoint(i));
    const newer = endpoint(256), seen = { since: 1, last: 2, how: "paired" };
    localStorage.setItem("ovis:seen-pcs:acct", JSON.stringify({ v: 1, account: "acct", pcs: { [kept[0]!]: seen, [newer]: seen } }));
    const db = memoryAccountStore();
    await db.set("admitted_pcs", { acct: kept });
    let writes = 0;
    const store: AccountStore = { ...db, update(name, change) { writes++; return db.update(name, change); } };
    await importAdmissions(store, "acct");
    const merged = (await db.get("admitted_pcs"))?.acct;
    expect(merged).toHaveLength(256);
    expect(merged).toContain(newer);
    expect(merged).toContain(kept[0]!);
    await importAdmissions(store, "acct");
    expect(writes).toBe(1);
    expect((await db.get("admitted_pcs"))?.acct).toEqual(merged);
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved); else Reflect.deleteProperty(globalThis, "localStorage");
    await page.close();
  }
}, 5000);

import { expect, it } from "bun:test";
import { memoryAccountStore, type AccountStore } from "../account/store.ts";
import { importAdmissions } from "./legacyOpenPolicy.ts";
import { openPage } from "../page.fixture.ts";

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

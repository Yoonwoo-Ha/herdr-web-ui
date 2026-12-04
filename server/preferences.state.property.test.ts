import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { handlePreferencesRequest, PreferenceStore } from "./preferences.ts";

function fixture(): string {
  const root = process.env["TMPDIR"];
  if (!root) throw new Error("Set TMPDIR for the isolated preferences fixture");
  const dir = mkdtempSync(join(root, "ovis-property-preferences-"));
  writeFileSync(join(dir, "preferences-id.json"), JSON.stringify({ state_id: "a".repeat(32) }));
  return dir;
}

test("a stale whole-list PUT never replaces the pins already saved at a newer revision (#4858)", async () => {
  const ids = fc.uniqueArray(fc.nat(), { minLength: 1, maxLength: 8 });
  await fc.assert(fc.asyncProperty(ids, ids, async (earlier, newer) => {
    const dir = fixture();
    try {
      const store = new PreferenceStore(dir);
      const stale = earlier.map((id) => `local:earlier-${id}`);
      const fresh = newer.map((id) => `local:newer-${id}`);
      const first = store.set({ settings: {}, pins: stale });
      const second = store.set({ settings: {}, pins: fresh });
      const reply = await handlePreferencesRequest(new Request("http://fixture/api/preferences", {
        method: "PUT",
        body: JSON.stringify({ settings: {}, pins: stale, expected_revision: first.revision }),
      }), store);
      expect(reply.status).toBe(409);
      expect(new PreferenceStore(dir).get()).toMatchObject({ revision: second.revision, pins: fresh });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }));
});

test("replacing a damaged preferences document saves its original bytes before replacement (#1564)", () => {
  const logged = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 255 }), { maxLength: 96 }), (bytes) => {
      const dir = fixture();
      try {
        const path = join(dir, "preferences.json");
        const damage = Buffer.from([0, ...bytes]);
        writeFileSync(path, damage);
        new PreferenceStore(dir).set({ settings: {}, pins: ["local:fixture"] });
        const backup = `${path}.bad`;
        expect(existsSync(backup) ? readFileSync(backup) : null).toEqual(damage);
        expect(new PreferenceStore(dir).get().pins).toEqual(["local:fixture"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }));
  } finally {
    logged.mockRestore();
  }
});

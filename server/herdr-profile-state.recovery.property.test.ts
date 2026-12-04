import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { HerdrProfileState } from "./herdr-profile-state.ts";

test("an interrupted profile document is set aside byte-for-byte and yields no approval (#2045)", () => {
  const root = process.env["TMPDIR"];
  if (!root) throw new Error("Set TMPDIR for the isolated profile fixture");
  const logged = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 255 }), { maxLength: 96 }), fc.nat(), (bytes, id) => {
      const dir = mkdtempSync(join(root, "ovis-property-profile-"));
      try {
        const path = join(dir, "herdr-profile-state.json");
        const damage = Buffer.from([0, ...bytes]);
        writeFileSync(path, damage);
        const state = new HerdrProfileState(dir);
        expect(existsSync(path)).toBe(false);
        expect(state.setAside ? readFileSync(state.setAside) : null).toEqual(damage);
        expect(state.approved(`profile-${id}`, { destination: "Fixture" })).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }));
  } finally {
    logged.mockRestore();
  }
});

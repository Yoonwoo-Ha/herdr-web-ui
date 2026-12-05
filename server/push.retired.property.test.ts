import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { createPushService } from "./push.ts";

test("old retirement marks reject equivalent endpoint spellings but not different resources (#2140)", () => {
  const root = process.env["TMPDIR"];
  if (!root) throw new Error("Set TMPDIR for the isolated push fixture");
  const dir = mkdtempSync(join(root, "ovis-property-retired-"));
  try {
    const day = 24 * 60 * 60 * 1000;
    fc.assert(fc.property(fc.nat(), fc.integer({ min: 31, max: 730 }), (id, age) => {
      const endpoint = `https://push.example/notice/${id}`;
      const hash = createHash("sha256").update(endpoint).digest("base64url");
      writeFileSync(join(dir, "push-retired.json"), JSON.stringify([{ hash, at: day }]));
      const service = createPushService({ stateDir: dir, now: () => (1 + age) * day });
      expect(service.retired(endpoint)).toBe(true);
      expect(service.retired(`HTTPS://PUSH.EXAMPLE:443/notice/ignored/../${id}#fragment`)).toBe(true);
      expect(service.retired(`${endpoint}/other`)).toBe(false);
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

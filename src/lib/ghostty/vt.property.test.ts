import { expect, test } from "bun:test";
import { fc } from "../../../shared/property.test-helpers.ts";
import { GhosttyVt } from "./vt.ts";

const ascii = fc.string({ unit: fc.constantFrom("a", "b", "c", "0"), maxLength: 8 });

test("following text starts two cells after each emoji cluster, including split writes (#2948)", async () => {
  const cluster = fc.constantFrom(["👨", "‍👩‍👧"] as const, ["⚠", "️"] as const, ["👍", "🏽"] as const, ["1", "️⃣"] as const);
  const vt = await GhosttyVt.create(48, 2);
  try {
    fc.assert(fc.property(ascii, fc.array(cluster, { minLength: 1, maxLength: 5 }), (prefix, clusters) => {
      vt.reset();
      vt.write(prefix);
      for (const [base, join] of clusters) {
        vt.write(base);
        vt.write(join);
      }
      vt.write("X");
      vt.frame(() => {});
      expect(vt.cursor().x).toBe(prefix.length + 2 * clusters.length + 1);
    }));
  } finally { vt.dispose(); }
});

test("text presentation gives the second cell back before following text even in a separate write (#2972)", async () => {
  const vt = await GhosttyVt.create(48, 2);
  try {
    fc.assert(fc.property(ascii, fc.constantFrom("⚽", "🈚", "⌚"), ascii, (left, symbol, right) => {
      vt.reset();
      vt.write(left + symbol);
      vt.write("\ufe0e" + right + "X");
      vt.frame(() => {});
      expect(vt.cursor().x).toBe(left.length + 1 + right.length + 1);
    }));
  } finally { vt.dispose(); }
});

import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { followsHerdrFocus } from "./followFocus.ts";

test("device activity vetoes otherwise eligible focus changes even with a split open (#1803)", () => {
  fc.assert(fc.property(fc.nat(), fc.nat(), fc.boolean(), (pc, tab, splitOpen) => {
    const machineId = `pc-${pc}`;
    const paneId = `w${tab}:p2`;
    const splitOther = splitOpen ? { machineId, paneId: `w${tab}:p3` } : null;
    const input = {
      enabled: true, machineId, paneId, selection: { machineId, paneId: `w${tab}:p1` },
      // splitOther is the field the fix commit read; current code reads splitOthers. Both are set so the property runs on either.
      splitOther, splitOthers: splitOther ? [splitOther] : [], linkPending: false, ownMove: false,
    };
    expect(followsHerdrFocus({ ...input, busy: false })).toBe(true);
    expect(followsHerdrFocus({ ...input, busy: true })).toBe(false);
  }));
});

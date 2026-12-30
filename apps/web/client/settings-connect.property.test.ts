import { expect, it } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";

// they belong to a browser: what they read of one while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), window: globalThis });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { damagedText } = await import("./settings-connect.tsx");

/** The name of one, as apps/host/platform/state-document.ts gives it. */
const file = fc.tuple(fc.constantFrom("address-pcs", "ssh-pcs"), fc.date({ min: new Date(0), max: new Date("2099-12-31"), noInvalidDate: true }), fc.constantFrom("", "-1", "-2"))
  .map(([list, at, again]) => `${list}.json.corrupt-${at.toISOString().replaceAll(/[:.]/g, "-")}${again}`);

it("each list of PCs that the PC could not read is told by the name of the file that it is kept in, and nothing is where it read them all (#2045)", () => {
  fc.assert(fc.property(fc.option(fc.uniqueArray(file, { maxLength: 4 }), { nil: undefined }), (files) => {
    const said = damagedText(files ? { set_aside: files } : {}), named = said?.split(/[ ,;]+/) ?? [];
    expect((files ?? []).filter((name) => !named.includes(name))).toEqual([]);
    expect(said !== null).toBe(Boolean(files?.length));
  }), { examples: [[["address-pcs.json.corrupt-2026-10-26T07-06-23-123Z"]]] });
});

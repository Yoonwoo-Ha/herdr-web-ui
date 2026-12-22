import { describe, expect, it } from "bun:test";
import { bunFloor, bunRefusalText, readBunRefusal, type BunRefusal } from "./bun-requirement.ts";

const plain: BunRefusal = { ovis: "0.5.19", floor: "1.5", have: "1.4.2", update: "bun upgrade" };

describe("the oldest Bun an Ovis runs on", () => {
  it("is engines.bun of its package.json, and none where a release names none", () => {
    expect(bunFloor(JSON.stringify({ engines: { bun: ">=1.4.0" }, packageManager: "bun@1.5.0" }))).toBe("1.4.0");
    for (const manifest of ['{"packageManager":"bun@1.5.0"}', '{"engines":{"node":">=22"}}', '{"engines":{"bun":"^1.4.0"}}', '{"engines":null}', "", "not json"]) expect(bunFloor(manifest)).toBeNull();
  });
});

describe("the sentence for a PC whose Bun is too old", () => {
  it("names both versions, the command and the button", () => {
    expect(bunRefusalText(plain)).toBe("Ovis 0.5.19 needs Bun 1.5 or newer; this PC has 1.4.2. Run `bun upgrade` on the PC, then press Update and restart.");
  });

  it("has Ovis restarted for a Homebrew Bun, whose file the upgrade deletes", () => {
    expect(bunRefusalText({ ...plain, update: "brew upgrade bun" })).toBe("Ovis 0.5.19 needs Bun 1.5 or newer; this PC has 1.4.2. Run `brew upgrade bun` on the PC and restart Ovis there, then press Update and restart.");
  });

  it("is read back from an error, also behind the command an older updater ran", () => {
    for (const refusal of [plain, { ...plain, update: "brew upgrade bun" as const, have: "1.3.14" }]) {
      expect(readBunRefusal(bunRefusalText(refusal))).toEqual(refusal);
      expect(readBunRefusal(`/opt/bun --bun run failed: $ bun scripts/typecheck.ts\n${bunRefusalText(refusal)}`)).toEqual(refusal);
    }
    expect(readBunRefusal("bun run build failed: 1")).toBeNull();
    // what is read is said again to every device (updater.ts): a version, never a path
    expect(readBunRefusal("Ovis 0.5.19 needs Bun 1.5 or newer; this PC has /home/somebody/bun. Run `bun upgrade` on the PC")).toBeNull();
  });
});

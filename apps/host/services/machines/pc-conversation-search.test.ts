import { expect, it } from "bun:test";
import { withFakeRoster } from "./pc-browser-panels.test-helpers.ts";
import { expectSearchedByItsReaders, featuresOf, withSearchedPc } from "./pc-conversation-search.test-helpers.ts";

it("searches a chat on another PC on herdr-core as that PC does, for whoever may read it there", () =>
  withFakeRoster("pc-search-", () => withSearchedPc(async (pc) => {
    expect(await featuresOf(pc)).toContain("conversation-search");
    await expectSearchedByItsReaders(pc, "t1", "deploy");
    const own = await pc.ask("pc", "pane/conversation/search", { pane_id: "t1", q: "deploy" });
    const through = await pc.ask("owner", "pane/conversation/search", { pane_id: "t1", q: "deploy" });
    expect([through.status, await through.text()]).toEqual([own.status, await own.text()]);
  })), 60_000);

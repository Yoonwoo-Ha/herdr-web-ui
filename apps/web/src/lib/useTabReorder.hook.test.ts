import { afterEach, beforeEach, expect, it } from "bun:test";
import { act, createElement, createRef } from "react";
import type { HerdrTab, TabMoved } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { useTabReorder } from "./useTabReorder.ts";

type Hook = ReturnType<typeof useTabReorder>;
const row = (...ids: string[]): HerdrTab[] => ids.map((tab_id, index) => ({ tab_id, workspace_id: "w1", label: "", number: index + 1, pane_count: 1, focused: false, agent_status: "idle" }));

let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(async () => { await page.close(); });

it("takes herdr's order as the answer to a move, though a pin redrew the row before that order came", async () => {
  let hook: Hook | null = null;
  let stale = 0;
  let answer: (moved: TabMoved) => void = () => {};
  const moved = new Promise<TabMoved>((resolve) => { answer = resolve; });
  const asked: Array<[string, number]> = [];
  const strip = createRef<HTMLDivElement>();
  function Probe({ tabs, order }: { tabs: HerdrTab[]; order: HerdrTab[] }) {
    hook = useTabReorder({ owner: "local:w1", tabs, order, strip, moveTab: (tabId, boundary) => { asked.push([tabId, boundary]); return moved; }, failed: () => {}, stale: () => { stale += 1; } });
    return null;
  }
  const drawn = (): Hook => { if (hook === null) throw new Error("not rendered"); return hook; };
  const draw = (tabs: HerdrTab[], order: HerdrTab[]) => page.render(createElement(Probe, { tabs, order }));

  await draw(row("a", "b", "c"), row("a", "b", "c"));
  await act(async () => { drawn().moveAdjacent("c", -1); });
  expect(asked).toEqual([["c", 1]]);
  expect(drawn().moving).toBe(true);
  // herdr's answer is in; the roster that draws its order is not
  await act(async () => { answer({ ok: true, tabs: row("a", "c", "b") }); await moved; });
  expect(drawn().moving).toBe(true);
  // b is pinned meanwhile: the row draws it first under herdr's old order and under its new one alike
  await draw(row("b", "a", "c"), row("a", "b", "c"));
  expect(drawn().moving).toBe(true);
  await draw(row("b", "a", "c"), row("a", "c", "b"));
  expect(drawn().moving).toBe(false);
  expect(stale).toBe(0);
});

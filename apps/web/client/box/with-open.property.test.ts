import { expect, test } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Open } from "./open.ts";

// what the settings read of a browser while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), window: globalThis.window ?? globalThis, document: globalThis.document ?? Object.assign(new EventTarget(), { activeElement: null, querySelector: () => null }) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { withBack } = await import("./back.ts"), { canReopen, close, reopen } = await import("./closed.ts"), { change } = await import("./change.ts"), { BROWSER, boxesOf, isPage, KEPT, written } = await import("./open.ts"), { withOpen, withPage } = await import("./with-open.ts");

const PANES = ["p", "q", "r"], PAGES = [BROWSER, "web/http%3A%2F%2Flocalhost%3A5173%2F", "web/http%3A%2F%2Flocalhost%3A3000%2F"];
/** `inIt`: by a link in the page that stands there. `comes`: an agent begins to use one. */
type Step = { pane: string } & ({ opens: string; inIt?: boolean } | { comes: true } | { goes: "back" | "away" });
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ pane: fc.constantFrom(...PANES), opens: fc.constantFrom(...PAGES, "file/a.md", "file/b.md", "changes"), inIt: fc.boolean() }) },
  fc.record({ pane: fc.constantFrom(...PANES), comes: fc.constant(true as const) }), fc.record({ pane: fc.constantFrom(...PANES), goes: fc.constantFrom("back" as const, "away" as const) }),
);
function after(steps: readonly Step[]): readonly Open[] {
  let all: readonly Open[] = [];
  for (const one of steps) {
    const its = all.findLast((box) => isPage(box) && box.pane === one.pane);
    if ("opens" in one) all = withOpen(all, { pane: one.pane, at: one.opens }, { from: one.inIt ? its?.id : undefined });
    else if ("comes" in one) all = withPage(all, one.pane);
    else if (its) all = one.goes === "back" ? withBack(all, its.id) : all.filter((box) => box !== its);
  }
  return all;
}
/** What stands beside a pane, and where one can go back to from there. */
const beside = (all: readonly Open[], of: string) => all.filter((box) => isPage(box) && box.pane === of).map(({ at, was }) => [at, ...was.map(({ pane, at }) => `${pane} ${at}`)]);

test("the web pages beside a pane are those that were opened there, whatever goes on beside the others", () => {
  fc.assert(fc.property(fc.array(step, { maxLength: 14 }), (steps) => {
    const all = after(steps);
    for (const pane of PANES) expect(beside(all, pane)).toEqual(beside(after(steps.filter((one) => one.pane === pane)), pane));
  }), { examples: [
    // a second agent's page took the place of the first one's, which was one step back in it
    [[{ pane: "p", opens: BROWSER }, { pane: "q", opens: BROWSER }]], [[{ pane: "p", opens: BROWSER }, { pane: "q", comes: true }]], [[{ pane: "p", opens: BROWSER }, { pane: "q", opens: BROWSER }, { pane: "q", goes: "back" }]],
  ] });
});

test("what was closed last comes back where it is in sight: the page of another tab waits until somebody is there", () => {
  const box = fc.record({ pane: fc.constantFrom(...PANES), at: fc.constantFrom(...PAGES, "file/a.md", "file/b.md") });
  fc.assert(fc.property(fc.uniqueArray(box, { maxLength: 6, selector: ({ pane, at }) => `${pane} ${at}` }), fc.constantFrom(...PANES), (those, here) => {
    const sees = ({ pane, at }: { pane: string; at: string }): boolean => !isPage({ at }) || pane === here;
    change("|w", () => those.map((place, id) => ({ ...place, id, was: [] })));
    for (const id of those.keys()) close("|w", id);
    const back: string[] = [], name = ({ pane, at }: { pane: string; at: string }): string => `${pane} ${at}`;
    while (canReopen("|w", sees)) { change("|w", () => []); reopen("|w", () => true, [], sees); back.push(...boxesOf("|w").map(name)); }
    expect(back).toEqual(those.filter(sees).map(name).reverse());
    // nothing of the others is lost
    change("|w", () => []);
    while (canReopen("|w")) reopen("|w", () => true);
    expect(new Set(boxesOf("|w").filter(isPage).map(({ pane }) => pane))).toEqual(new Set(those.filter((one) => !sees(one)).map(({ pane }) => pane)));
    change("|w", () => []);
  }));
});

test("one box that the pages of several panes had between them before leads back to its own pane's alone", () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), box = { id: 1, pane: "q", at: BROWSER, was: [{ pane: "q", at: PAGES[1] }, { pane: "p", at: BROWSER }] }, file = { id: 2, pane: "q", at: "file/b.md", was: [{ pane: "p", at: "file/a.md" }] };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => JSON.stringify([["|w", [box, file]]]), setItem() {} } });
  try { expect(written(KEPT).get("|w")).toEqual([{ ...box, was: [{ pane: "q", at: PAGES[1]! }] }, file]); }
  finally { if (had) Object.defineProperty(globalThis, "localStorage", had); else Reflect.deleteProperty(globalThis, "localStorage"); }
});

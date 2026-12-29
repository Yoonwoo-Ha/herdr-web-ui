import { afterEach, expect, it, jest, spyOn } from "bun:test";
import type { Tab } from "../../../packages/wire/v1.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { moved, place, standing } = await import("./placing.ts");

const asked = spyOn(globalThis, "fetch");
afterEach(() => { asked.mockReset(); jest.useRealTimers(); });
const tabs = (ids: string): Tab[] => ids.split(" ").map((id) => ({ kind: "tab", id: id.replace("+", ""), name: null, shape: { pane: id }, alone: null, ...id.endsWith("+") && { fixed: true } }));
const idOf = ({ id }: { id: string }): string => id;
const stand = (where: string, told: string): string => standing(where, tabs(told), idOf).map(({ id }) => id).join(" ");
const answer = (body: unknown, status = 200): (() => Promise<Response>) => async () => Response.json(body, { status });
const heard = (): unknown[] => asked.mock.calls.map(([, init]) => { const { tab, before } = JSON.parse(init!.body as string) as { tab: string; before: string | null }; return `${tab} ${before}`; });

it("puts a tab before another one, with those that stand where it does", () => {
  expect([moved(tabs("a b c"), "a", "c"), moved(tabs("a b c"), "a", null), moved(tabs("a f+ b c"), "a", "c"), moved(tabs("a b f+"), "a", null), moved(tabs("a b f+"), "b", "a")].map((ids) => ids.join(" ")))
    .toEqual(["b a c", "b c a", "b a f c", "b f a", "b f a"]);
});

it("lets the tabs stand as somebody has put them until the PC tells it, and the PC hears of one after the other", async () => {
  const first = Promise.withResolvers<Response>();
  asked.mockReturnValueOnce(first.promise as never).mockImplementation(answer({ pane: null }) as never);
  const one = place("", "w1", tabs("a b c d"), "a", "c"), two = place("", "w1", standing("w1", tabs("a b c d"), idOf), "a", "d");
  expect(stand("w1", "a b c d")).toBe("b c a d");
  // the workspace beside it is another one
  expect(stand("w2", "a b c d")).toBe("a b c d");
  // one that came meanwhile stands behind the same one as on the PC, or before all, and one that is gone nowhere
  expect([stand("w1", "a b n m c d"), stand("w1", "n a b c d"), stand("w1", "a c d")]).toEqual(["b n m c a d", "n b c a d", "c a d"]);
  await Bun.sleep(1);
  expect(heard()).toEqual(["a c"]);
  first.resolve(Response.json({ pane: null }));
  expect([await one, await two]).toEqual([{ pane: null }, { pane: null }]);
  expect(heard()).toEqual(["a c", "a d"]);
  // the PC may tell it a moment later
  expect(stand("w1", "a b c d")).toBe("b c a d");
  // once it has, what somebody else moves shows at once
  expect([stand("w1", "b c a d"), stand("w1", "d c b a")]).toEqual(["b c a d", "d c b a"]);
});

it("lets the PC's order stand after a while, also where that never told the one it was given", async () => {
  jest.useFakeTimers();
  asked.mockImplementation(answer({ pane: null }) as never);
  await place("", "w4", tabs("a b c"), "a", null);
  jest.advanceTimersByTime(4_900);
  expect(stand("w4", "a b c")).toBe("b c a");
  jest.advanceTimersByTime(200);
  expect(stand("w4", "a b c")).toBe("a b c");
});

it("asks for none of those that went on from one that was not done, and says why that was not", async () => {
  asked.mockImplementationOnce(answer({ pane: null }) as never).mockImplementationOnce(answer({ error: { code: "failed", message: "There is no such tab any more" } }, 409) as never).mockImplementation(answer({ pane: null }) as never);
  const step = (tab: string, before: string | null) => place("", "w3", standing("w3", tabs("a b c d"), idOf), tab, before);
  const all = [step("d", "a"), step("b", null), step("c", null)];
  expect(stand("w3", "a b c d")).toBe("d a b c");
  expect(await Promise.all(all)).toEqual([{ pane: null }, { failed: "There is no such tab any more", code: "failed" }, null]);
  expect(heard()).toEqual(["d a", "b null"]);
  // what was done before it stays
  expect(stand("w3", "a b c d")).toBe("d a b c");
  // and the next press is asked for again
  expect(await step("a", null)).toEqual({ pane: null });
  expect(stand("w3", "a b c d")).toBe("d b c a");
});

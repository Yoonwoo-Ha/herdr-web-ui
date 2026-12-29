import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import type { Entity, Pin } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: globalThis.location ?? new URL("http://localhost/next/"), innerWidth: 1280 });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { peersOf, putRow } = await import("./arranged.ts"), { workspacesOf, pinsIn } = await import("./pcs.ts");
await (await import("./words.ts")).learn();

const asked = spyOn(globalThis, "fetch");
beforeEach(() => { asked.mockImplementation((async (url: string) => url.endsWith("/v1/pin") ? Response.json({ placed: true }) : Response.json({ pane: null })) as never); });
afterEach(() => { asked.mockReset(); });
const heard = (): unknown[] => asked.mock.calls.map(([url, init]) => [url, JSON.parse(init!.body as string)]);

/** `shop` and `shop+` are a repository and its worktree, and `other-` has nobody in it. */
function pc(address: string, id: string | null, names: string, { pins, fixed, watch = false }: { pins?: Pin[]; fixed?: true; watch?: boolean } = {}): PcView {
  const all = names.split(" "), entities: Entity[] = [{ kind: "pc", workspaces: all, ...pins && { pins } } as Entity];
  for (const name of all) {
    const pane = `${name}:p`;
    entities.push({ kind: "workspace", id: name, name, panes: name.endsWith("-") ? [] : [pane], tabs: [`${name}:t`], ...name !== "loose" && { repo: { id: name.split("+")[0]!, linked: name.includes("+") } }, ...name === "loose" && { loose: true } } as Entity);
    if (!name.endsWith("-")) entities.push({ kind: "pane", id: pane } as Entity, { kind: "tab", id: `${name}:t`, shape: { pane }, ...fixed && { fixed } } as Entity);
  }
  return { id, address, name: address, connection: "live", brief: false, seen: 1, watch, entities: new Map(entities.map((one) => [one.kind === "pc" ? "pc" : `${one.kind}:${(one as { id: string }).id}`, one])) };
}
const order = (one: PcView): string => workspacesOf(one).map(({ id }) => id).join(" ");

it("lets a workspace go among those that stand as it does in the list, and none where its place is not to be changed", () => {
  const own = pc("", null, "a a+1 b empty- a+2 c loose", { pins: [{ kind: "workspace", id: "c" }, { kind: "pane", id: "b:p" }, { pc: "far", kind: "workspace", id: "y" }, { kind: "workspace", id: "a+2" }] }), far = pc("/pc/far", "far", "x y z"), all = [own, far];
  const peers = (one: PcView, id: string): string => peersOf(all, one, id).join(" ");
  expect(["a", "b", "c", "a+1", "a+2", "loose", "empty-", "gone"].map((id) => peers(own, id))).toEqual(["a b", "a b", "c a+2", "a+1", "c a+2", "", "", ""]);
  expect([peers(far, "x"), peers(far, "y")]).toEqual(["x z", "y"]);
  const app = pc("", null, "a b", { fixed: true }), watched = pc("", null, "a b", { watch: true }), off = { ...pc("", null, "a b"), connection: "lost" as const };
  expect([app, watched, off].map((one) => peersOf([one], one, "a"))).toEqual([[], [], []]);
});

it("takes the worktrees of a workspace along, and tells its PC of all in their new order", async () => {
  const own = pc("/pc/w1", null, "a+1 a b empty- a+2 c");
  expect(await putRow([own], own, "a", null)).toEqual({ pane: null });
  expect(heard()).toEqual([["/pc/w1/v1/layout", { request: expect.any(String), do: "order_workspaces", workspaces: ["b", "empty-", "c", "a", "a+1", "a+2"] }]]);
  // it stands so before the PC tells it, and what is moved next goes on from there
  expect(order(own)).toBe("b empty- c a a+1 a+2");
  await putRow([own], own, "a+2", "a+1");
  await putRow([own], own, "c", "b");
  expect(order(own)).toBe("c b empty- a a+2 a+1");
  // one that is there no more, or is none of these, is moved nowhere
  expect([await putRow([own], own, "c", "a+1"), await putRow([own], own, "gone", null), await putRow([own], own, "c", "c")]).toEqual([null, null, null]);
  expect(asked).toHaveBeenCalledTimes(3);
});

it("gives a pin its place among those of its PC, and leaves the others where they are", async () => {
  const pins: Pin[] = [{ kind: "workspace", id: "a" }, { pc: "far", kind: "workspace", id: "x" }, { kind: "workspace", id: "b" }, { kind: "pane", id: "c:p", locked: true }, { kind: "workspace", id: "c" }, { kind: "pane", id: "a:p" }];
  const own = pc("", null, "a b c", { pins }), far = pc("/pc/far", "far", "x y"), all = [own, far], now = (): string => pinsIn(all).map(({ kind, id }) => `${kind === "pane" ? "*" : ""}${id}`).join(" ");
  await putRow(all, own, "c", "a");
  expect(now()).toBe("c a x b *c:p *a:p");
  await putRow(all, own, "a", null);
  expect(now()).toBe("c x b a *c:p *a:p");
  expect(heard()).toEqual([["/v1/pin", { pin: { kind: "workspace", id: "c" }, on: true, before: { kind: "workspace", id: "a" } }], ["/v1/pin", { pin: { kind: "workspace", id: "a" }, on: true, before: { kind: "pane", id: "c:p" } }]]);
  asked.mockImplementation((async () => Response.json({ error: { code: "failed", message: "This is not pinned any more" } }, { status: 500 })) as never);
  expect(await putRow(all, own, "a", "c")).toEqual({ failed: "This is not pinned any more" });
  expect(now()).toBe("c x b a *c:p *a:p");
  // an Ovis from before takes it for a pin that is there already
  asked.mockImplementation((async () => new Response(null, { status: 204 })) as never);
  expect("failed" in (await putRow(all, own, "a", "c"))!).toBe(true);
  expect(now()).toBe("c x b a *c:p *a:p");
});

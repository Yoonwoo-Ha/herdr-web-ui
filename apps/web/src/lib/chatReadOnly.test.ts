import { describe, expect, it } from "bun:test";
import { ApiError } from "@ovis/sdk/host";
import { ChatReadOnly } from "./chatReadOnly.ts";

const REFUSED = { code: "platform_unsupported", message: "why" };
const roster = (panes: Record<string, string | null>) => ({ panes: Object.entries(panes).map(([pane_id, agent]) => ({ pane_id, agent })) as never });

describe("the PCs whose Antigravity conversations are only read", () => {
  it("are those that refuse the pane as a send target for their platform, and no other", async () => {
    const asked: string[] = [];
    const store = new ChatReadOnly(async (path) => {
      asked.push(path);
      if (path.startsWith("/api/machines/win/")) return { snapshot: roster({ p1: "agy" }), refusals: { p1: REFUSED } };
      if (path.startsWith("/api/machines/other/")) return { snapshot: roster({ p1: "agy" }), refusals: { p1: { ...REFUSED, code: "codex_target_off" } } };
      return { snapshot: roster({ p1: "agy", p2: "codex" }), refusals: { p2: REFUSED } };
    });
    let told = 0;
    store.subscribe(() => { told++; });
    for (const machine of ["local", "win", "other"]) expect(await store.ask(machine, "p1")).toBe(true);
    expect(["local", "win", "other"].map(store.has)).toEqual([false, true, false]);
    expect(told).toBe(1);
    expect(asked).toEqual(["/api/session/passive?targets=1", "/api/machines/win/session/passive?targets=1", "/api/machines/other/session/passive?targets=1"]);
  });

  it("are asked once for all their panes, and again when the answer is old", async () => {
    let now = 0, asked = 0, refusals: Record<string, typeof REFUSED> = {};
    const store = new ChatReadOnly(async () => { asked++; return { snapshot: roster({ p1: "agy", p2: "agy" }), refusals }; }, () => now);
    await Promise.all([store.ask("pc", "p1"), store.ask("pc", "p2")]);
    await store.ask("pc", "p2");
    expect([asked, store.has("pc")]).toEqual([1, false]);
    // its Ovis was updated to one that says so
    refusals = { p1: REFUSED, p2: REFUSED };
    now = 10 * 60_000;
    await store.ask("pc", "p1");
    expect([asked, store.has("pc")]).toEqual([2, true]);
  });

  it("are not told from an answer that never came, or one read before the pane had its agent", async () => {
    let answer = async (): Promise<{ snapshot: { panes: never }; refusals?: Record<string, typeof REFUSED> }> => { throw new Error("offline"); };
    const store = new ChatReadOnly(() => answer());
    expect(await store.ask("pc", "p1")).toBe(false);
    answer = async () => ({ snapshot: roster({ p1: null }), refusals: {} });
    expect(await store.ask("pc", "p1")).toBe(false);
    answer = async () => ({ snapshot: roster({ p1: "agy" }), refusals: { p1: REFUSED } });
    expect(await store.ask("pc", "p1")).toBe(true);
    expect(store.has("pc")).toBe(true);
  });

  it("are none of the PCs whose Ovis does not answer this at all", async () => {
    const store = new ChatReadOnly(async () => { throw new ApiError("/api/session/passive", 404, "no such route", "not_found"); });
    expect(await store.ask("pc", "p1")).toBe(true);
    expect(store.has("pc")).toBe(false);
  });
});

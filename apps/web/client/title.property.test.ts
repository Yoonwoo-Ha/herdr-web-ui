import { expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import type { Pane } from "../../../packages/wire/v1.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: globalThis.location ?? new URL("http://localhost/next/"), innerWidth: 1280 });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { titleOf } = await import("./pcs.ts");

const title = fc.constantFrom("Fix the build", "결제 중복 막기", "(2) retries", "◐", "π ⠋ api", "Ovis");

test("The tab of the browser says of every agent that it is at work, for as long as it is and its PC is there to say so, beside its name and the number of those that need somebody (#2571)", () => {
  fc.assert(fc.property(fc.constantFrom("omp", "claude", "codex", "pi", "agy", "one that nobody knows"), title, fc.constantFrom<Pane["status"]>("working", "idle", "done", "blocked", "unknown"), fc.nat(3), fc.boolean(), (id, title, status, needs, there) => {
    const one = (status: Pane["status"]): Pane => ({ kind: "pane", id: "p", title, folder: "/", status, agent: { id, name: id } });
    const said = titleOf(needs, one(status), there), rests = titleOf(needs, one("idle"), true);
    expect(said.endsWith(`${title} · Ovis`) && said.startsWith(needs > 0 ? `(${needs}) ` : "")).toBe(true);
    expect(said === rests).toBe(status !== "working" || !there);
  }), { examples: [["omp", "Fix the build", "working", 0, true], ["omp", "Fix the build", "working", 0, false]] });
});

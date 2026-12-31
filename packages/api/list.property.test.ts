import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Entity, Pin } from "../wire/v1.ts";
import { ask } from "./ask.ts";
import { createNext, type Host } from "./index.ts";
import type { Reading, Runtime } from "./runtime.ts";

const folder = mkdtempSync(join(tmpdir(), "runtimes-")), at = (name: string): string => process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(folder, name);
/** One that takes what it is asked and says nothing, one that hangs up, and none at all. */
const SOCKETS = { "is late": at("late"), "ends": at("ends"), "is not there": at("none") };
const servers = [Bun.listen({ unix: SOCKETS["is late"], socket: { data() {} } }), Bun.listen({ unix: SOCKETS["ends"], socket: { data: (connection) => void connection.end() } })];
afterAll(() => { for (const server of servers) server.stop(true); rmSync(folder, { recursive: true, force: true }); });

const reading: Reading = {
  version: "1", workspaces: [{ kind: "workspace", id: "w", name: "shop", panes: ["p"], tabs: ["t"] }], tabs: [{ kind: "tab", id: "t", name: null, shape: { pane: "p" }, alone: null }],
  panes: [{ kind: "pane", id: "p", agent: null, status: "unknown", given: null, titled: "Fix", terminal: "1", folder: "/shop" }], marks: new Map(),
};
type Does = "answers" | keyof typeof SOCKETS;
/** What the runtime does as it is asked, for a page that is opened or for somebody who locks an agent or pins a workspace. */
const step = fc.record({ does: fc.constantFrom<Does>("answers", "answers", "is late", "is late", "ends", "is not there"), for: fc.constantFrom("a page" as const, "a page" as const, "a lock" as const, "a pin" as const) });

it("tells at once that the runtime has stopped, and of one that is late only the second time in a row, but locks nothing and drops no pin by a list that is not of now (#2418)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 8 }), async (steps) => {
    let does: Does = "answers", asked = 0, isGone: boolean | undefined;
    const pin: Pin = { kind: "workspace", id: "another" }, pins: Host["pins"] = { all: () => [], pin(_, __, gone) { isGone = gone(pin); } };
    const next = createNext({ kind: "herdr", read: async () => { asked++; if (does !== "answers") await ask(SOCKETS[does], "session.snapshot", {}, does === "is late" ? 1 : undefined); return reading; } } as unknown as Runtime, null, { usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [], pins } as unknown as Host);
    const post = async (path: string, body: object): Promise<number> => (await next.fetch(new Request(`http://pc${path}`, { method: "POST", body: JSON.stringify(body) })))!.status;
    /** Why its list may be old, as a page is told. */
    const problem = async (): Promise<string | null | undefined> => {
      const reader = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader(), first = JSON.parse(new TextDecoder().decode((await reader.read()).value).replace("data: ", "")) as { entities: Entity[] };
      await reader.cancel();
      return first.entities.find((one) => one.kind === "pc")?.problem;
    };
    let isTold = false, before: Does | "nothing yet" = "nothing yet";
    try {
      for (const { does: now, for: whom } of steps) {
        const count = asked, reads = now === "answers";
        does = now;
        isTold = !reads && (isTold || now !== "is late" || before !== "answers");
        if (whom === "a page") expect([now, await problem()]).toEqual([now, isTold ? expect.any(String) : null]);
        if (whom === "a lock") expect([now, await post("/v1/lock", { pane: "p", on: true })]).toEqual([now, reads ? 204 : 500]);
        if (whom === "a pin") expect([now, await post("/v1/pin", { pin: { kind: "workspace", id: "w" }, on: true }), isGone]).toEqual([now, 204, reads]);
        // what was done is told with another reading, which a page that comes then shares
        if (whom === "a pin" || (whom === "a lock" && reads)) {
          while (asked < count + 2) await Promise.resolve();
          isTold = !reads;
          expect([now, await problem()]).toEqual([now, reads ? null : expect.any(String)]);
        }
        before = now;
      }
    } finally { await next.stop(); }
  }), { examples: [
    [[{ does: "answers", for: "a page" }, { does: "is late", for: "a page" }, { does: "answers", for: "a page" }, { does: "is late", for: "a page" }, { does: "is late", for: "a page" }]],
  ] });
});

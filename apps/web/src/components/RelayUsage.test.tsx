import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { RelayUsage } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { stubGlobals } from "../lib/test-helpers.ts";
import { RelayUsageGroup } from "./RelayUsage.tsx";
import { SettingsQuery } from "./SettingsControls.tsx";

const MIB = 1024 ** 2;
const USED: RelayUsage = { session: { seconds: 3 * 3600 + 5 * 60, sent: 1.5 * MIB, received: 300 * 1024 }, today: { sent: 40 * MIB, received: 2 * MIB }, last_7_days: { sent: 3.2 * 1024 * MIB, received: 120 * MIB } };
const OLDER: RelayUsage = { session: { seconds: 60, sent: 0, received: 0 }, today: { sent: 0, received: 0 }, last_7_days: { sent: 700, received: 9 * 1024 } };
const NEVER: RelayUsage = { session: { seconds: 60, sent: 0, received: 0 }, today: { sent: 0, received: 0 }, last_7_days: { sent: 0, received: 0 } };
const pc = (patch: Partial<Machine> = {}): Machine => ({ id: "local", name: "desk", kind: "local", enabled: true, state: "connected", error: null, snapshot: null, ...patch });

/** What the settings and their controls read beside what a page already brings (lib/page.fixture.ts). */
const BROWSER_GLOBALS = ["Event", "CustomEvent", "MutationObserver", "CSS", "localStorage"] as const;
let page: Page;
let undo: (() => void)[];

beforeEach(() => {
  page = openPage("http://localhost:7317/");
  Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
  undo = [stubGlobals(Object.fromEntries(BROWSER_GLOBALS.map((name) => [name, page.window[name]])))];
});

afterEach(async () => {
  try { await page.close(); } finally { for (const put of undo.reverse()) put(); }
});

/** Each PC's answer by the path asked, a status alone for a refusal; anything else is a server without the route. */
function pcsAnswer(byPath: Record<string, RelayUsage | number>) {
  const asked: string[] = [];
  const pending: Promise<void>[] = [];
  const spy = spyOn(globalThis, "fetch").mockImplementation(((input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input), "http://localhost:7317").pathname;
    asked.push(path);
    const answer = byPath[path] ?? 404;
    const response = typeof answer === "number"
      ? new Response(JSON.stringify({ error: { code: "not_found", message: `unknown endpoint ${path}` } }), { status: answer, headers: { "content-type": "application/json" } })
      : new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
    const read = response.json.bind(response);
    const parsed = Promise.withResolvers<void>();
    response.json = () => read().finally(() => parsed.resolve());
    pending.push(parsed.promise);
    return Promise.resolve(response);
  }) as typeof fetch);
  undo.push(() => spy.mockRestore());
  return {
    asked,
    /** The usage reads sent so far, by the path asked. */
    reads: () => asked.filter((path) => path.endsWith("/relay/usage")).sort(),
    /**
     * The PCs drawn once every answer is in: each by its id, its name, and its sums row by row (sent, received).
     * `search`: the words typed in Settings' search, none outside a search.
     */
    async drawn(machines: readonly Machine[], search: readonly string[] = []): Promise<{ pc: string | undefined; name: string | null; sums: (string | null)[][] }[]> {
      await page.render(<SettingsProvider><SettingsQuery.Provider value={search}><RelayUsageGroup machines={machines} /></SettingsQuery.Provider></SettingsProvider>);
      await act(async () => { while (pending.length > 0) await Promise.all(pending.splice(0)); });
      return [...page.container.querySelectorAll<HTMLElement>(".relay-usage-pc")].map((table) => ({
        pc: table.dataset["machine"],
        name: table.querySelector("caption .settings-label")?.textContent ?? null,
        sums: [...table.querySelectorAll("tbody tr")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent)),
      }));
    },
  };
}

const USED_SUMS = [["1.5 MB", "300 KB"], ["40 MB", "2 MB"], ["3.2 GB", "120 MB"]];

it("draws a table for this PC, whatever its herdr does, and each connected PC that has used the relay, and asks neither a PC that is away nor an hc machine", async () => {
  const pcs = pcsAnswer({ "/api/relay/usage": USED, "/api/machines/studio/relay/usage": OLDER, "/api/machines/laptop/relay/usage": NEVER, "/api/machines/older/relay/usage": 405 });
  expect(await pcs.drawn([
    pc({ id: "laptop", name: "laptop", kind: "ssh" }),
    pc({ id: "studio", name: "studio", kind: "relay" }),
    pc({ state: "error", error: "herdr is not running" }),
    pc({ id: "older", name: "older", kind: "ssh" }),
    pc({ id: "away", name: "away", kind: "relay", state: "disconnected" }),
    pc({ id: "core-2", name: "core-2", kind: "hc" }),
  ])).toEqual([
    { pc: "local", name: "desk", sums: USED_SUMS },
    { pc: "studio", name: "studio", sums: [["0 B", "0 B"], ["0 B", "0 B"], ["700 B", "9 KB"]] },
  ]);
  expect(pcs.reads()).toEqual(["/api/machines/laptop/relay/usage", "/api/machines/older/relay/usage", "/api/machines/studio/relay/usage", "/api/relay/usage"]);
});

it("asks no PC under a search that does not name the group, and draws it under one that does", async () => {
  const pcs = pcsAnswer({ "/api/relay/usage": USED });
  expect([await pcs.drawn([pc()], ["terminal"]), pcs.reads()]).toEqual([[], []]);
  expect(await pcs.drawn([pc()], ["relay"])).toEqual([{ pc: "local", name: "desk", sums: USED_SUMS }]);
});

it("draws nothing while no PC has used the relay", async () => {
  const pcs = pcsAnswer({ "/api/relay/usage": NEVER });
  expect(await pcs.drawn([pc(), pc({ id: "older", name: "older", kind: "ssh" })])).toEqual([]);
  expect([page.container.querySelectorAll("table").length, pcs.reads()]).toEqual([0, ["/api/machines/older/relay/usage", "/api/relay/usage"]]);
});

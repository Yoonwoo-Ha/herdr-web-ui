import { afterEach, describe, expect, it, jest } from "bun:test";
import { act } from "react";
import { FAP_TERMINAL_PATH } from "../../../../packages/protocol/fap-terminal.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { Transport } from "../lib/transport.ts";
import { FapTerminalJump } from "./FapTerminalJump.tsx";

const thread = "01929384-bcdf-7888-8444-999999999999";
const target = { paneId: "p1", terminalId: "t42", lifetime: "r1", instanceId: "abc" };
let page: Page;
afterEach(async () => page.close());

function fixture() {
  page = openPage("https://ovis.test/");
  const calls: unknown[] = [];
  const visits: unknown[] = [];
  const state = { read: async () => Response.json({ terminal: target }) };
  const transport = {
    kind: "native",
    async fetch(path: string, init: RequestInit) {
      if (typeof init.body !== "string") throw new Error("Missing lookup body");
      calls.push([path, JSON.parse(init.body)]);
      return state.read();
    },
  } as unknown as Transport;
  const render = async (id = thread, valid = true) => {
    await page.render(<SettingsProvider><FapTerminalJump thread={id} hostId="host" bootId="boot" className="" transport={transport}
      turn="t0001" show={(...args) => { if (valid) visits.push(args); return valid; }} /></SettingsProvider>);
  };
  return { calls, visits, state, render, click: () => page.container.querySelector("button")!.click() };
}

describe("worker terminal navigation", () => {
  it("retains the manual check after empty and failed lookups without restarting the timer", async () => {
    const { calls, render, click, visits, state } = fixture();
    jest.useFakeTimers();
    try {
      state.read = async () => Response.json({ terminal: null, starting: true });
      await render();
      for (let i = 0; i < 3; i++) await act(async () => { jest.advanceTimersByTime(2_000); });
      for (const result of [Response.json({ terminal: null }), new Response(null, { status: 503 })]) {
        state.read = async () => result;
        await act(async () => { click(); });
        expect(page.container.querySelector('[role="status"]')?.textContent).toBe("Worker terminal unavailable");
        expect(page.container.querySelector("button")?.textContent).toContain("Check again");
        await act(async () => { jest.advanceTimersByTime(60_000); });
      }
      expect(calls).toHaveLength(6);
      state.read = async () => Response.json({ terminal: target });
      await act(async () => { click(); });
      expect(page.container.querySelector('[role="status"]')).toBeNull();
      expect(page.container.textContent).toContain("Show worker terminal");
      expect(visits).toEqual([]);
    } finally { jest.useRealTimers(); }
  });

  it("offers a manual check when startup outlasts the automatic attempts, then verifies again before navigation", async () => {
    const { calls, render, click, visits, state } = fixture();
    jest.useFakeTimers();
    try {
      state.read = async () => Response.json({ terminal: null, starting: true });
      await render();
      for (let i = 0; i < 3; i++) {
        expect(page.container.querySelector("button")).toBeNull();
        await act(async () => { jest.advanceTimersByTime(2_000); });
      }
      expect(page.container.textContent).toContain("Check again");
      await act(async () => { jest.advanceTimersByTime(60_000); });
      expect(calls).toHaveLength(4);
      await act(async () => { click(); });
      expect(page.container.textContent).toContain("Check again");
      expect(calls).toHaveLength(5);
      state.read = async () => Response.json({ terminal: target });
      await act(async () => { click(); });
      expect(page.container.textContent).toContain("Show worker terminal");
      expect(visits).toEqual([]);
      await act(async () => { click(); });
      expect(calls).toHaveLength(7);
      expect(visits).toEqual([["p1", "t42", "r1"]]);
    } finally { jest.useRealTimers(); }
  });

  it("checks again on click and passes the verified pane, terminal and lifetime", async () => {
    const { calls, render, click, visits } = fixture();
    await render();
    expect(page.container.textContent).toContain("Show worker terminal");
    expect(visits).toEqual([]);
    await act(async () => { click(); });
    const lookup = [FAP_TERMINAL_PATH, { bootId: "boot", hostId: "host", thread }];
    expect(calls).toEqual([lookup, lookup]);
    expect(visits).toEqual([["p1", "t42", "r1"]]);
  });

  it("hides unbound and remote threads and refuses a terminal recreated under the old ID", async () => {
    const { calls, render, click, visits, state } = fixture();
    await render("other/" + thread);
    expect(calls).toHaveLength(0);
    await render();
    state.read = async () => Response.json({ terminal: { ...target, instanceId: "new" } });
    await act(async () => { click(); });
    expect(visits).toEqual([]);
    expect(page.container.textContent).toContain("Worker terminal unavailable");
    expect(page.container.querySelector("button")).toBeNull();
    state.read = async () => Response.json({ terminal: null });
    await render(crypto.randomUUID());
    expect(page.container.textContent).toBe("");
  });

  it("drops a late verification after switching threads", async () => {
    const { state, render, click, visits } = fixture();
    await render();
    const delayed = Promise.withResolvers<Response>();
    state.read = () => delayed.promise;
    await act(async () => { click(); });
    await render("other");
    await act(async () => { delayed.resolve(Response.json({ terminal: target })); });
    expect(visits).toEqual([]);
  });

  it("uses the current roster callback after a render", async () => {
    const { render, click, visits } = fixture();
    await render();
    await render(thread, false);
    await act(async () => { click(); });
    expect(visits).toEqual([]);
    expect(page.container.textContent).toContain("Worker terminal unavailable");
  });
});

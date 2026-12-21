import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from "bun:test";
import { act } from "react";

import type { HerdrCoreFacts, HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RuntimeFacts } from "./SettingsAboutPage.tsx";

const servingHerdr = (switchTo: "herdr-core" | null): HerdrRuntimeFacts => ({
  serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: switchTo, locked: null,
});
const CORE: HerdrCoreFacts = { version: "0.1.23", session: "default", running: false };
const NO_CORE: HerdrCoreFacts = { version: null, session: "default", running: false };

const MOVE_OFFERED: MovePlanResponse = {
  available: true,
  status: { state: "idle" },
  plan: {
    workspaces: [{ workspace_id: "w1", name: "web", tabs: [{ tab_id: "t1", name: "1", root: { pane: "p1" } }] }],
    panes: [{ pane_id: "p1", cwd: "/home/me/web", name: null, verdict: { kind: "shell" } }],
    ready: true,
    revision: "r1",
  },
};
const NO_MOVE: MovePlanResponse = { available: false, reason: "herdr_app", status: { state: "idle" } };
const INSTALL_OFFERED: MovePlanResponse = { available: false, reason: "no_herdr_core", install: { version: "0.1.23" }, status: { state: "idle" } };

let page: Page;
let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let requests: string[];
/** the signal each GET /api/runtime/move was asked with, in order */
let moveSignals: (AbortSignal | null)[];
let reads: number;
let readWaiters: { count: number; resolve: () => void }[];
/** resolves once the page has read `count` move answers in all: what follows a read is promise steps only, flushed in act */
const movesRead = (count: number) => new Promise<void>((resolve) => { if (reads >= count) resolve(); else readWaiters.push({ count, resolve }); });
let requestWaiters: { line: string; count: number; resolve: () => void }[];
/** resolves once `line` ("GET /api/health") has been requested `count` times */
const requested = (line: string, count: number) => new Promise<void>((resolve) => {
  if (requests.filter((seen) => seen === line).length >= count) resolve(); else requestWaiters.push({ line, count, resolve });
});
const readOne = () => {
  reads += 1;
  readWaiters = readWaiters.filter((waiter) => { if (reads < waiter.count) return true; waiter.resolve(); return false; });
};

beforeEach(() => {
  page = openPage();
  requests = [];
  moveSignals = [];
  reads = 0;
  readWaiters = [];
  requestWaiters = [];
  // the dialogs' focus trap and sheet code read these as globals
  page.setGlobals({ Event: page.window.Event, matchMedia: page.window.matchMedia.bind(page.window) });
});
afterEach(async () => {
  // the page unmounts on real timers: a test that faked them must not hold the next test's
  jest.useRealTimers();
  try { await page.close(); } finally {
    fetch.mockRestore();
  }
});

/**
 * GET /api/runtime/move answers `answer(call)`, its nth call counted from 0; "fail" answers 503, and a promise that
 * never settles stands for a server that never answers: the request then ends only when its signal aborts, as fetch's does
 */
function serve(facts: HerdrRuntimeFacts, answer: (call: number) => MovePlanResponse | "fail" | Promise<MovePlanResponse>) {
  let calls = 0;
  fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
    requestWaiters = requestWaiters.filter((waiter) => {
      if (requests.filter((seen) => seen === waiter.line).length < waiter.count) return true;
      waiter.resolve();
      return false;
    });
    switch (url.pathname) {
      case "/api/health": return Response.json({ herdr_runtime: facts, web_ui: { boot_id: "boot-1" } });
      case "/api/runtime/move": {
        const signal = init?.signal ?? null;
        moveSignals.push(signal);
        const aborted = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
        let body: MovePlanResponse | "fail";
        try { body = await Promise.race([answer(calls++), aborted]); } catch (error) { readOne(); throw error; }
        if (body === "fail") { readOne(); return Response.json({ error: { code: "internal", message: "down" } }, { status: 503 }); }
        const response = Response.json(body);
        const json = response.json.bind(response);
        return Object.assign(response, { json: async () => { const read: unknown = await json(); readOne(); return read; } });
      }
      case "/api/runtime/move/install": return new Response(null, { status: 204 });
      default: throw new Error(`Unexpected request: ${url.href}`);
    }
  }, { preconnect: globalThis.fetch.preconnect }));
}

const render = (facts: HerdrRuntimeFacts, core: HerdrCoreFacts, bootId = "boot-1") => page.render(<SettingsProvider>
  <RuntimeFacts version="0.48.0" runtime="herdr" core={core} facts={facts} bootId={bootId} onOpenPane={() => {}} />
</SettingsProvider>);
const never = () => new Promise<MovePlanResponse>(() => {});

async function mount(facts: HerdrRuntimeFacts, core: HerdrCoreFacts, move: MovePlanResponse | "fail") {
  serve(facts, () => move);
  await render(facts, core);
  await act(async () => { await movesRead(1); });
}

function coreRowButton(): HTMLButtonElement {
  const row = [...page.container.querySelectorAll(".settings-row")].find((element) => element.querySelector(".settings-label")?.textContent === "herdr-core");
  const button = row?.querySelector<HTMLButtonElement>("button.btn");
  if (!button) throw new Error("the herdr-core row has no button");
  return button;
}
const moveDialog = () => page.window.document.querySelector('[role="dialog"].runtime-move');
const switchConfirm = () => page.window.document.querySelector('[role="alertdialog"]');

describe("Settings → Runtime on a PC serving herdr TUI", () => {
  it("offers a move on the herdr-core row and the plain switch inside the move plan", async () => {
    await mount(servingHerdr("herdr-core"), CORE, MOVE_OFFERED);
    await act(async () => { coreRowButton().click(); });
    expect(moveDialog()).not.toBeNull();
    expect(switchConfirm()).toBeNull();
    expect(page.container.querySelectorAll(".settings-row")).toHaveLength(2);
    await act(async () => { document.querySelector<HTMLButtonElement>(".runtime-move-switch-only")!.click(); });
    expect(moveDialog()).toBeNull();
    expect(switchConfirm()).not.toBeNull();
  });

  it("explains per-device history separately from the scrollback left behind", async () => {
    if (!MOVE_OFFERED.available) throw new Error("expected the move fixture");
    await mount(servingHerdr("herdr-core"), CORE, {
      ...MOVE_OFFERED,
      plan: { ...MOVE_OFFERED.plan, readiness: { blockers: [], warnings: ["scrollback_not_moved", "pane_history_controls_change"] } },
    });
    await act(async () => { coreRowButton().click(); });
    expect(moveDialog()?.textContent).toContain("each device searches, scrolls and selects");
    expect(moveDialog()?.textContent).toContain("Scrollback and programs running in shells do not come along");
  });

  it("keeps the herdr-core row from opening the plain switch while the move answer is on its way", async () => {
    let release!: (answer: MovePlanResponse) => void;
    const held = new Promise<MovePlanResponse>((resolve) => { release = resolve; });
    serve(servingHerdr("herdr-core"), () => held);
    await render(servingHerdr("herdr-core"), CORE);
    expect(coreRowButton().disabled).toBe(true);
    await act(async () => { coreRowButton().click(); });
    expect(switchConfirm()).toBeNull();
    await act(async () => { release(MOVE_OFFERED); await movesRead(1); });
    await act(async () => { coreRowButton().click(); });
    expect(moveDialog()).not.toBeNull();
    expect(switchConfirm()).toBeNull();
  });

  it("falls back to the plain switch when the move answer cannot be read", async () => {
    await mount(servingHerdr("herdr-core"), CORE, "fail");
    await act(async () => { coreRowButton().click(); });
    expect(switchConfirm()).not.toBeNull();
    expect(moveDialog()).toBeNull();
  });

  it("falls back to the plain switch when the move lookup never answers, and gives the lookup up", async () => {
    jest.useFakeTimers();
    serve(servingHerdr("herdr-core"), never);
    await render(servingHerdr("herdr-core"), CORE);
    expect(coreRowButton().disabled).toBe(true);
    jest.advanceTimersByTime(60_000);
    expect(moveSignals[0]?.aborted).toBe(true);
    await act(async () => { await movesRead(1); });
    await act(async () => { coreRowButton().click(); });
    expect(switchConfirm()).not.toBeNull();
  });

  it("gives the move lookup up when the page goes", async () => {
    serve(servingHerdr("herdr-core"), never);
    await render(servingHerdr("herdr-core"), CORE);
    await page.render(<></>);
    expect(moveSignals[0]?.aborted).toBe(true);
  });

  it("waits again for the move answer of a new boot, even after one that offered no move", async () => {
    let release!: (answer: MovePlanResponse) => void;
    const held = new Promise<MovePlanResponse>((resolve) => { release = resolve; });
    serve(servingHerdr("herdr-core"), (call) => call === 0 ? NO_MOVE : held);
    await render(servingHerdr("herdr-core"), CORE, "boot-1");
    await act(async () => { await movesRead(1); });
    await render(servingHerdr("herdr-core"), CORE, "boot-2");
    expect(coreRowButton().disabled).toBe(true);
    await act(async () => { coreRowButton().click(); });
    expect(switchConfirm()).toBeNull();
    await act(async () => { release(MOVE_OFFERED); await movesRead(2); });
    await act(async () => { coreRowButton().click(); });
    expect(moveDialog()).not.toBeNull();
  });

  it("keeps an open move dialog when a new boot's lookup times out, while the row falls back to the plain switch", async () => {
    jest.useFakeTimers();
    serve(servingHerdr("herdr-core"), (call) => call === 0 ? MOVE_OFFERED : never());
    await render(servingHerdr("herdr-core"), CORE, "boot-1");
    await act(async () => { await movesRead(1); });
    await act(async () => { coreRowButton().click(); });
    expect(moveDialog()).not.toBeNull();
    await render(servingHerdr("herdr-core"), CORE, "boot-2");
    await act(async () => { jest.advanceTimersByTime(15_000); await movesRead(2); });
    expect(moveDialog()).not.toBeNull();
    await act(async () => { coreRowButton().click(); });
    expect(switchConfirm()).not.toBeNull();
  });

  it("asks to switch from the herdr-core row when no move is offered", async () => {
    await mount(servingHerdr("herdr-core"), CORE, NO_MOVE);
    await act(async () => { coreRowButton().click(); });
    expect(switchConfirm()).not.toBeNull();
    expect(moveDialog()).toBeNull();
  });

  it("installs herdr-core from its own row when the install and move is offered", async () => {
    await mount(servingHerdr(null), NO_CORE, INSTALL_OFFERED);
    await act(async () => { coreRowButton().click(); });
    expect(requests).toContain("POST /api/runtime/move/install");
    expect(switchConfirm()).toBeNull();
    expect(page.container.querySelectorAll(".settings-row")).toHaveLength(2);
  });

  it("opens the move after the install, and its plan still offers the plain switch before the page's facts catch up", async () => {
    serve(servingHerdr(null), (call) => call === 0 ? INSTALL_OFFERED : MOVE_OFFERED);
    await render(servingHerdr(null), NO_CORE);
    await act(async () => { await movesRead(1); });
    // the plan opens right after the install asks the server for its boot, the health read before the dialog shows
    await act(async () => { coreRowButton().click(); await requested("GET /api/health", 2); });
    expect(moveDialog()).not.toBeNull();
    await act(async () => { document.querySelector<HTMLButtonElement>(".runtime-move-switch-only")!.click(); });
    expect(moveDialog()).toBeNull();
    expect(switchConfirm()).not.toBeNull();
  });
});

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";

import type { MovePlan, MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MoveSuggestion } from "./MoveSuggestion.tsx";

const plan: MovePlan = {
  workspaces: [],
  panes: [
    { pane_id: "p1", cwd: "/w/one", name: null, verdict: { kind: "shell" } },
    { pane_id: "p2", cwd: "/w/one", name: null, verdict: { kind: "shell" } },
    { pane_id: "p3", cwd: "/w/two", name: null, verdict: { kind: "fresh", agent: "claude" } },
  ],
  ready: true,
  revision: "rev-1",
};
const offered: MovePlanResponse = { available: true, plan, status: { state: "idle" } };
const installOffered: MovePlanResponse = { available: false, reason: "no_herdr_core", install: { version: "0.1.23" }, status: { state: "idle" } };

let page: Page;
let answers: MovePlanResponse[];
/** the serving PC: its answer marker, its move journals, and whether it takes the answer now */
let server: { answered: boolean; tried: boolean; refuses: boolean };
let reads = 0;
let answerPosts = 0;
let suggestionReads = 0;
/** set by a test: the PC's answer to a POST, or to a read of the suggestion's facts, never comes until the request is given up */
let stall: { posts: boolean; reads: boolean };
/** until the request's signal gives it up */
const stalled = (init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init?.signal?.addEventListener("abort", () => reject(new DOMException("given up", "AbortError")));
});
let starts: unknown[] = [];
let installs = 0;
/** set by a test to hold the start's answer until it says so */
let holdStart: Promise<void> | null = null;
/** the repeating timers the page asked for: held here, and run by the test itself */
let polls: { ms: number | undefined; run: () => void }[];
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let intervalSpy: ReturnType<typeof spyOn<typeof globalThis, "setInterval">>;
const domGlobals = ["HTMLElement", "Element", "Node", "KeyboardEvent"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  page = openPage();
  for (const key of domGlobals) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
  }
  answers = [offered];
  server = { answered: false, tried: false, refuses: false };
  reads = 0;
  answerPosts = 0;
  suggestionReads = 0;
  stall = { posts: false, reads: false };
  starts = [];
  installs = 0;
  holdStart = null;
  started = 0;
  polls = [];
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (url.pathname === "/api/runtime/move" && method === "GET") { reads++; return Response.json(answers.length > 1 ? answers.shift() : answers[0]); }
    if (url.pathname === "/api/runtime/move-suggestion" && method === "GET") {
      suggestionReads++;
      if (stall.reads) return stalled(init);
      return Response.json({ answered: server.answered, tried: server.tried });
    }
    if (url.pathname === "/api/runtime/move-suggestion" && method === "POST") {
      answerPosts++;
      if (stall.posts) return stalled(init);
      if (server.refuses) return Response.json({ error: { code: "unwritable", message: "the state folder refused the write" } }, { status: 500 });
      server.answered = true;
      return Response.json({ answered: true });
    }
    if (url.pathname === "/api/runtime/move" && method === "POST") {
      starts.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
      if (holdStart !== null) await holdStart;
      return Response.json({ accepted: true }, { status: 202 });
    }
    if (url.pathname === "/api/runtime/move/install" && method === "POST") { installs++; return Response.json({ installed: true }); }
    return new Response(null, { status: 503 });
  }, { preconnect: () => {} }));
  intervalSpy = spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, ms?: number) => {
    polls.push({ ms, run });
    return 1000 + polls.length;
  }) as unknown as typeof setInterval);
});
afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
  intervalSpy.mockRestore();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  saved.clear();
});

/** lets the answers the page asked for arrive, a bounded number of turns, until `shown` holds */
async function until(shown: () => boolean): Promise<void> {
  for (let turn = 0; turn < 200 && !shown(); turn++) await act(async () => { await Promise.resolve(); });
  expect(shown()).toBe(true);
}

const doc = () => page.container.ownerDocument;
/** what the suggestion made of the server's answers: off, asking, none, shown or confirming */
const phase = () => doc().querySelector<HTMLElement>("[data-move-suggestion]")?.dataset["moveSuggestion"] ?? null;
const line = () => doc().querySelector("[data-testid=move-suggestion]");
const confirm = () => doc().querySelector("[data-testid=move-suggestion-confirm]");
const button = (root: Element | null, label: string) => [...root?.querySelectorAll<HTMLButtonElement>("button") ?? []].find((each) => each.textContent === label || each.getAttribute("aria-label") === label) ?? null;
const click = async (target: HTMLButtonElement | null) => {
  expect(target).not.toBeNull();
  await act(async () => { target!.click(); });
};
const escape = async () => { await act(async () => { (doc().activeElement ?? doc().body).dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); }); };
/** happy-dom lays nothing out: the next control gets a box, so it can take the focus */
const boxed = (label: string): HTMLButtonElement => {
  const target = button(page.container, label)!;
  Object.defineProperty(target, "getClientRects", { configurable: true, value: () => [new page.window.DOMRect(0, 0, 80, 24)] });
  return target;
};

let started = 0;
const render = (key = "a", pc = "pc-a") => page.render(<SettingsProvider key={key}>
  <MoveSuggestion enabled pc={pc} onStarted={() => { started++; }} />
  <button type="button">Next control</button>
</SettingsProvider>);
const openConfirm = async () => {
  await render();
  await until(() => phase() === "shown");
  await click(button(line(), "Move…"));
  expect(phase()).toBe("confirming");
};

test.each([["a PC with a relay id", "pc-a"], ["a PC with no relay identity, scoped by its own origin", ""]])("suggests the move once where it is offered, with Move… and Not now, on %s", async (_case, pc) => {
  await render("a", pc);
  await until(() => phase() === "shown");
  expect(doc().querySelectorAll("[data-testid=move-suggestion]").length).toBe(1);
  expect(button(line(), "Move…")).not.toBeNull();
  expect(button(line(), "Not now")).not.toBeNull();
});

test.each([["Not now"], ["Dismiss"]])("%s hides the line and marks the answer on the serving PC once", async (label) => {
  await render();
  await until(() => phase() === "shown");
  await click(button(line(), label));
  expect(line()).toBeNull();
  await until(() => server.answered);
  expect(answerPosts).toBe(1);
});

test("an answer the PC refused, the page then reloaded in the same tab, is sent again, and the line never comes back", async () => {
  server.refuses = true;
  await render();
  await until(() => phase() === "shown");
  await click(button(line(), "Not now"));
  await until(() => answerPosts === 1);
  expect(server.answered).toBe(false);
  server.refuses = false;
  await render("reloaded");
  expect(phase()).toBe("off");
  await until(() => server.answered);
  expect(answerPosts).toBe(2);
  expect(line()).toBeNull();
});

test("a pending answer of PC A never hides the suggestion on PC B, which is not sent one", async () => {
  server.refuses = true;
  await render("a", "pc-a");
  await until(() => phase() === "shown");
  await click(button(line(), "Not now"));
  await until(() => answerPosts === 1);
  server.refuses = false;
  await render("b", "pc-b");
  await until(() => phase() === "shown");
  expect(answerPosts).toBe(1);
});

test.each([["not suggested", false], ["answered", true]] as const)("a suggestion %s puts no element in the column it sits in, whose first child the glass header reads", async (_case, answer) => {
  answers = [answer ? offered : refused("not_herdr")];
  await render();
  if (answer) {
    await until(() => phase() === "shown");
    await click(button(line(), "Not now"));
  } else await until(() => phase() === "none");
  expect(page.container.firstElementChild?.textContent).toBe("Next control");
});

test("on a PC with no relay identity a refused answer is not kept for the next page under that origin, which may serve another PC", async () => {
  server.refuses = true;
  await render("a", "");
  await until(() => phase() === "shown");
  await click(button(line(), "Not now"));
  await until(() => answerPosts === 1);
  server.refuses = false;
  await render("tunnel-moved", "");
  await until(() => phase() === "shown");
  expect(answerPosts).toBe(1);
});

test("with session storage refusing writes, the answer is still sent to the PC", async () => {
  spyOn(page.window.Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  await render();
  await until(() => phase() === "shown");
  await click(button(line(), "Not now"));
  await until(() => server.answered);
  expect(answerPosts).toBe(1);
});

test("an answer whose request stalls is given up after its time and sent again", async () => {
  const timers: { ms: number | undefined; run: () => void }[] = [];
  spyOn(page.window, "setTimeout").mockImplementation(((run: () => void, ms?: number) => { timers.push({ ms, run }); return timers.length; }) as unknown as typeof page.window.setTimeout);
  stall.posts = true;
  await render();
  await until(() => phase() === "shown");
  await click(button(line(), "Not now"));
  await until(() => answerPosts === 1);
  stall.posts = false;
  const attempt = timers.find((timer) => timer.ms === 10_000);
  expect(attempt).toBeDefined();
  await act(async () => { attempt!.run(); });
  await until(() => timers.some((timer) => timer.ms === 5000));
  await act(async () => { timers.find((timer) => timer.ms === 5000)!.run(); });
  await until(() => server.answered);
  expect(answerPosts).toBe(2);
});

test("an old moveSuggestionDismissed in this origin's settings is ignored", async () => {
  page.window.localStorage.setItem("ovis:settings", JSON.stringify({ moveSuggestionDismissed: true }));
  await render();
  await until(() => phase() === "shown");
});

const refused = (reason: "not_herdr" | "no_herdr_core" | "runtime_locked" | "herdr_app"): MovePlanResponse => ({ available: false, reason, status: { state: "idle" } });
test.each([
  ["Windows or the desktop app's own server (the runtime is locked)", refused("runtime_locked"), false, false],
  ["a PC already on herdr-core", refused("not_herdr"), false, false],
  ["a PC with the Herdr app", refused("herdr_app"), false, false],
  ["no herdr-core and no install offered", refused("no_herdr_core"), false, false],
  ["a move already waiting", { available: true, plan, status: { state: "waiting", revision: "rev-1" } } satisfies MovePlanResponse, false, false],
  ["an earlier move that was rolled back", { available: true, plan, status: { state: "rolled_back", reason: "agent_busy", left: [] } } satisfies MovePlanResponse, false, false],
  ["an earlier move's terminals still on herdr-core", { available: true, plan, status: { state: "idle" }, previous: { checked: true, shells: 1, running: [], others: 0 } } satisfies MovePlanResponse, false, false],
  ["a done move, switched back with its terminals closed (idle, nothing left, a journal kept)", offered, true, false],
  ["a PC that already answered, from any device", offered, false, true],
] as const)("never suggests it for %s", async (_case, given, journal, answered) => {
  answers = [given];
  server.tried = journal;
  server.answered = answered;
  await render();
  await until(() => phase() === "none");
  expect(line()).toBeNull();
  expect(answerPosts).toBe(0);
});

/** sets what the page is: its user agent, the hosted shell's marker, the desktop app's account bridge */
function surface(kind: "desktop" | "desktop-pc-page" | "relay-shell" | "phone"): void {
  const agent = kind === "phone" ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1"
    : kind === "desktop" ? "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Ovis/0.6.0 Chrome/130.0 Electron/33.0.0 Safari/537.36" : null;
  if (agent !== null) Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: agent });
  if (kind === "desktop-pc-page") {
    Object.defineProperty(page.window, "ovisAccount", { configurable: true, value: { service: "https://account.ovis.sh", start: () => {}, open: () => {} } });
    page.window.history.replaceState(null, "", "/s/0123456789abcdef0123456789abcdef/");
  }
  if (kind === "relay-shell") {
    const meta = doc().createElement("meta");
    meta.setAttribute("name", "ovis-shell");
    meta.setAttribute("content", "relay");
    doc().head.append(meta);
  }
}

test.each([["desktop-pc-page"], ["relay-shell"]] as const)("never suggests it, nor asks, on the %s surface, though the app enables it", async (kind) => {
  surface(kind);
  await render();
  expect(phase()).toBe("off");
  await act(async () => { await Promise.resolve(); });
  expect(reads).toBe(0);
  expect(line()).toBeNull();
});

test("a phone's browser on the PC's own page gets the suggestion", async () => {
  surface("phone");
  await render();
  await until(() => phase() === "shown");
});

/** the desktop app's own server: herdr's session on this PC, to bring into the app's own core */
const importPlan: MovePlan = { ...plan, workspaces: [{ workspace_id: "w1", name: "web", tabs: [{ tab_id: "t1", name: "1", root: { pane: "p1" } }] }] };
const importOffered: MovePlanResponse = { available: true, mode: "import", plan: importPlan, status: { state: "idle" } };

test("the desktop app's own window suggests bringing herdr's work in once, with Bring in… and Not now", async () => {
  surface("desktop");
  answers = [importOffered];
  await render();
  await until(() => phase() === "shown");
  expect(line()?.textContent).toContain("Bring its workspaces, terminals and agents into the app?");
  expect(button(line(), "Bring in…")).not.toBeNull();
  await click(button(line(), "Not now"));
  expect(line()).toBeNull();
  await until(() => server.answered);
  expect(answerPosts).toBe(1);
});

test.each([
  ["a move to herdr-core in the desktop app", "desktop", offered],
  ["an import in a browser", "phone", importOffered],
  ["an import of a herdr with no workspace", "desktop", { ...importOffered, plan: { ...importPlan, workspaces: [], panes: [] } } satisfies MovePlanResponse],
  ["a herdr that is not running", "desktop", { available: false, reason: "no_herdr_tui", mode: "import", status: { state: "idle" } } satisfies MovePlanResponse],
  ["an import already done", "desktop", { ...importOffered, status: { state: "done" } } satisfies MovePlanResponse],
] as const)("never suggests %s", async (_case, kind, given) => {
  surface(kind);
  answers = [given];
  await render();
  await until(() => phase() === "none");
  expect(line()).toBeNull();
});

test("Bring in… says once what comes along and that herdr stays, then starts the import with one request", async () => {
  surface("desktop");
  answers = [importOffered];
  await render();
  await until(() => phase() === "shown");
  await click(button(line(), "Bring in…"));
  expect(confirm()?.querySelector("h2")?.textContent).toBe("Bring herdr's work into the app?");
  expect(confirm()?.textContent).toContain("Claude Code");
  expect(confirm()?.textContent).toContain("herdr keeps running as it is");
  expect(confirm()?.textContent).not.toContain("Settings → Runtime. That changes which engine");
  await click(button(confirm(), "Bring it in"));
  await until(() => started === 1);
  expect(starts).toEqual([{ revision: "rev-1" }]);
  await until(() => server.answered);
});

test("Move… asks once what moves and what does not, then starts the existing move with one request", async () => {
  await openConfirm();
  expect(line()).toBeNull();
  expect(confirm()?.getAttribute("role")).toBe("dialog");
  expect(confirm()?.textContent).toContain("Claude Code");
  expect(answerPosts).toBe(0);
  await click(button(confirm(), "Move to herdr-core"));
  await until(() => started === 1);
  expect(starts).toEqual([{ revision: "rev-1" }]);
  await until(() => server.answered);
  expect(confirm()).toBeNull();
});

test("presses on the confirm before its answer send one start, and nothing closes it meanwhile", async () => {
  let release = () => {};
  holdStart = new Promise((resolve) => { release = resolve; });
  await openConfirm();
  const go = button(confirm(), "Move to herdr-core");
  await act(async () => { go!.click(); go!.click(); });
  await until(() => starts.length === 1);
  await escape();
  await act(async () => { button(confirm(), "Cancel")?.click(); button(confirm(), "Close")?.click(); });
  expect(confirm()).not.toBeNull();
  await act(async () => { release(); });
  await until(() => started === 1);
  expect(starts.length).toBe(1);
  expect(confirm()).toBeNull();
});

/** another device answers: the confirm open here reads the PC's answer again, as it does every two seconds */
const answeredElsewhere = async () => {
  server.answered = true;
  const poll = polls.find((entry) => entry.ms === 2000);
  expect(poll).toBeDefined();
  await act(async () => { poll!.run(); });
  await until(() => confirm() === null);
};

test("an answer another device gave closes the confirm open here, starts nothing, sends nothing, and moves the focus it held", async () => {
  await openConfirm();
  boxed("Next control");
  expect(confirm()?.contains(doc().activeElement)).toBe(true);
  await answeredElsewhere();
  expect(starts).toEqual([]);
  expect(answerPosts).toBe(0);
  expect(line()).toBeNull();
  expect(doc().activeElement?.textContent).toBe("Next control");
});

test("the confirm's check for another device's answer keeps one read in flight", async () => {
  await openConfirm();
  stall.reads = true;
  const before = suggestionReads;
  const poll = polls.find((entry) => entry.ms === 2000);
  expect(poll).toBeDefined();
  await act(async () => { poll!.run(); poll!.run(); poll!.run(); });
  expect(suggestionReads - before).toBe(1);
});

test("an answer from another device leaves alone a focus the confirm did not hold", async () => {
  await openConfirm();
  boxed("Next control");
  const elsewhere = doc().createElement("input");
  doc().body.append(elsewhere);
  await act(async () => { elsewhere.focus(); });
  await answeredElsewhere();
  expect(doc().activeElement).toBe(elsewhere);
});

test("Escape closes the confirm from its first focus, starts nothing, marks the answer and leaves the focus on the next control", async () => {
  await openConfirm();
  boxed("Next control");
  expect(doc().activeElement?.textContent).toBe("Cancel");
  await escape();
  expect(confirm()).toBeNull();
  expect(starts).toEqual([]);
  await until(() => server.answered);
  expect(doc().activeElement?.textContent).toBe("Next control");
});

test("with no herdr-core yet, the confirm installs it, reads the plan and starts the move once", async () => {
  answers = [installOffered, offered];
  await openConfirm();
  await click(button(confirm(), "Move to herdr-core"));
  await until(() => started === 1);
  expect(installs).toBe(1);
  expect(starts).toEqual([{ revision: "rev-1" }]);
});

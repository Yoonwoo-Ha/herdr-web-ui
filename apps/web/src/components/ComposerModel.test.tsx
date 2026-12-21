import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import { act } from "react";

import type { PaneModelState } from "../../../../packages/protocol/pane-model.ts";
import type { ConversationMetadata } from "../../../../packages/protocol/protocol.ts";
import * as api from "../lib/api.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { beginSessionMove, observePaneSessions, paneSessionEvents } from "../lib/liveSessions.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { PaneShownContext, PaneTerminalContext } from "../lib/paneSubmitContext.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ModelSwitch } from "./ComposerModel.tsx";
import { CHANGE_DEADLINE_MS, usePaneModel } from "../lib/usePaneModel.ts";

const PANE = "w9:p1";
const NINE = ["Opus 5.5", "Sonnet 5", "Haiku 5", "Opus 5", "Sonnet 4.8", "Opus 4.7", "Haiku 4.6", "Sonnet 4.6", "Opus 4.5"].map((label) => ({ id: label.toLowerCase().replaceAll(" ", "-"), label }));

describe("the composer's model switch", () => {
  let page: Page;
  let agent: PaneModelState;
  let takesChange: boolean;
  let reports: ConversationMetadata | null;
  /** what the agent answers a change with instead of taking it */
  let refuses: string | null;
  /** the 404 code a pane with no lists answers, and its words */
  let noControl: { code: string; message: string };
  /** a read is answered, with what the agent ran when it was asked, once this settles */
  let readHolds: Promise<void> | null;
  /** a change is answered once this settles */
  let holds: Promise<void> | null;
  let changes: number;
  let postAttempts: number;
  let posted: unknown[];
  /** a read fails without saying anything of the pane */
  let breaks: boolean;
  let reads: number;

  function Pill({ kind, status, target }: { kind: string; status: string; target?: string | null }) {
    const control = usePaneModel(PANE, kind, reports, true, status, target);
    return <ModelSwitch control={control}>{`${control.shown.model ?? "none"} ${control.shown.effort ?? "none"}`}</ModelSwitch>;
  }

  beforeEach(() => {
    page = openPage();
    page.window.innerWidth = 1280;
    page.window.innerHeight = 900;
    // happy-dom lays nothing out: the panel's frame-by-frame follow of its pill would find the pill off the screen and close
    window.requestAnimationFrame = () => 0;
    window.cancelAnimationFrame = () => {};
    agent = {
      via: "codex",
      models: [{ id: "opus", label: "Opus 5.5" }, { id: "sonnet", label: "Sonnet 5" }],
      efforts: [{ id: "low", label: "low" }, { id: "high", label: "high" }],
      current: { model: "opus", effort: "high" },
    };
    takesChange = true;
    noControl = { code: "no_model_control", message: "This pane's agent takes no model change from here" };
    reports = null;
    refuses = null;
    holds = null;
    readHolds = null;
    changes = 0;
    postAttempts = 0;
    posted = [];
    breaks = false;
    reads = 0;
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://localhost/");
      if (!pathname.endsWith("/pane/model")) return new Response(null, { status: 404 });
      if (init?.method !== "POST") {
        reads += 1;
        const asked = structuredClone(agent);
        await readHolds;
        if (!takesChange) return Response.json({ error: noControl }, { status: 404 });
        if (readHolds !== null) return Response.json(asked);
        return breaks ? Response.json({ error: { code: "internal", message: "the server could not ask the agent" } }, { status: 500 }) : Response.json(agent);
      }
      postAttempts += 1;
      if (!takesChange) return Response.json({ error: noControl }, { status: 404 });
      changes += 1;
      await holds;
      if (refuses !== null) return Response.json({ error: { code: "model_change_failed", message: refuses } }, { status: 409 });
      const body = JSON.parse(String(init.body)) as { pane_id: string; binding?: string; model?: string; effort?: string };
      posted.push(body);
      const { pane_id: _, binding: _binding, ...change } = body;
      agent = { ...agent, current: { ...agent.current, ...change } };
      return Response.json({ ...agent, applied: true });
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    await page.close();
    mock.restore();
  });

  async function until(done: () => boolean): Promise<void> {
    for (let turn = 0; turn < 200 && !done(); turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    if (!done()) throw new Error("what the test waits for never came");
  }
  const press = (node: HTMLElement | null | undefined) => {
    if (!node) throw new Error("nothing to press");
    return act(async () => { node.click(); });
  };
  // what is compared is always text or a count: a failed comparison of happy-dom's nodes prints the whole document
  const menu = () => document.querySelector<HTMLElement>(".composer-model-menu");
  const all = (selector: string) => [...(menu()?.querySelectorAll<HTMLElement>(selector) ?? [])];
  const side = () => menu()?.getAttribute("data-side");
  const models = () => all('.composer-model-models [role="radio"]');
  const efforts = () => all('.composer-model-efforts [role="radio"]');
  const names = (rows: HTMLElement[]) => rows.map((row) => row.textContent);
  const checks = (rows: HTMLElement[]) => rows.map((row) => [row.textContent, row.getAttribute("aria-checked")]);
  const field = () => all("input")[0] as HTMLInputElement;
  const more = () => all(".composer-model-more")[0];
  const switches = () => page.container.querySelectorAll(".composer-model-switch").length;
  const pill = () => page.one(".composer-model-switch");

  async function show(status = "idle", kind = "claude"): Promise<void> {
    await page.render(<SettingsProvider><Pill kind={kind} status={status} /></SettingsProvider>);
    await until(() => switches() === (takesChange ? 1 : 0));
  }
  async function open(at?: DOMRect, kind?: string): Promise<void> {
    await show("idle", kind);
    if (at) pill().getBoundingClientRect = () => at;
    await press(pill());
    await until(() => menu() !== null);
  }

  it("lists the models and the reasoning levels at once, each with a check on what the agent runs", async () => {
    await open();
    expect(checks(models())).toEqual([["Opus 5.5", "true"], ["Sonnet 5", "false"]]);
    expect(checks(efforts())).toEqual([["low", "false"], ["high", "true"]]);
  });

  it("lists the model the agent runs first, by its id and with the check, where its list does not name it", async () => {
    agent = { ...agent, current: { model: "axwith/gpt-6-luna", effort: "high" } };
    await open();
    expect(checks(models())).toEqual([["axwith/gpt-6-luna", "true"], ["Opus 5.5", "false"], ["Sonnet 5", "false"]]);
  });

  it("shows a model the conversation reports by the agent's own name for it under the id the agent lists, and any other report as received", async () => {
    agent = { ...agent, via: "agy", models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon" }, { id: "gemini-4-carbon", label: "Gemini 4 Carbon" }, { id: "twin-a", label: "Twin" }, { id: "twin-b", label: "Twin" }] };
    for (const [reported, shown] of [["Gemini 4 Carbon", "gemini-4-carbon"], ["gemini-4-neon", "gemini-4-neon"], ["Twin", "Twin"], ["Gemini 9", "Gemini 9"]]) {
      reports = { model: reported!, reasoning_effort: "high" };
      await show("idle", "agy");
      expect(pill().textContent).toBe(`${shown} high`);
    }
  });

  it("draws the words alone, with nothing to press, once the agent leaves nothing to choose", async () => {
    await show();
    agent = { ...agent, models: [{ id: "opus", label: "Opus 5.5" }], efforts: [] };
    await page.render(<SettingsProvider><Pill kind="claude" status="working" /></SettingsProvider>);
    await until(() => switches() === 0);
    expect(page.one(".composer-model-info").tagName).toBe("SPAN");
  });

  it("draws no reasoning column for an agent that reports no efforts", async () => {
    agent = { ...agent, efforts: [], current: { model: "opus", effort: null } };
    await open();
    expect(names(models())).toEqual(["Opus 5.5", "Sonnet 5"]);
    expect(all(".composer-model-efforts").length).toBe(0);
  });

  it("starts each model's row with the mark of the pane's agent, which is read on none of them, and no level's row", async () => {
    await open(undefined, "codex");
    expect(models().map((row) => row.querySelectorAll('[aria-hidden="true"] .agent-mark.codex').length)).toEqual([1, 1]);
    expect(efforts().map((row) => row.querySelectorAll(".agent-mark").length)).toEqual([0, 0]);
  });

  it("marks Default on the level the agent names as its model's own, read and drawn on that level alone", async () => {
    agent = { ...agent, efforts: [{ id: "low", label: "low" }, { id: "medium", label: "medium", default: true }, { id: "high", label: "high" }], current: { model: "opus", effort: "high" } };
    await open();
    expect(efforts().map((row) => [row.querySelector(".menu-item-main")?.textContent, row.querySelector(".composer-model-default")?.textContent ?? null, row.classList.contains("is-default")]))
      .toEqual([["low", null, false], ["medium", "Default", true], ["high", null, false]]);
  });

  it("draws the model as plain words, with nothing to press, once the agent answers that it takes no change from here", async () => {
    reports = { model: "claude-opus-5-5", reasoning_effort: "high" };
    await show();
    takesChange = false;
    await show("working");
    const words = page.one(".composer-model-info");
    expect([words.tagName, words.textContent, page.container.querySelectorAll("button, svg, [aria-haspopup]").length]).toEqual(["SPAN", "claude-opus-5-5 high", 0]);
    await press(words);
    expect(document.querySelectorAll(".composer-model-menu").length).toBe(0);
  });

  it("keeps the button when a later read fails without the agent saying it takes no change", async () => {
    await show();
    breaks = true;
    const read = spyOn(api, "fetchPaneModel");
    await page.render(<SettingsProvider><Pill kind="claude" status="working" /></SettingsProvider>);
    await until(() => read.mock.results.length > 0);
    // the pill handles the failed read on the very promise it was handed, before this catch runs
    await act(async () => { await (read.mock.results[0]!.value as Promise<unknown>).catch(() => {}); });
    expect(switches()).toBe(1);
  });

  it.each(["selection-2", null])("closes the old Codex picker and drops late reads when the selection becomes %s", async (target) => {
    const showSelection = (target: string | null, status = "idle") => page.render(
      <SettingsProvider><Pill kind="codex" status={status} target={target} /></SettingsProvider>,
    );
    await showSelection("selection-1");
    await press(pill());
    expect(models().length).toBeGreaterThan(1);
    const old = Promise.withResolvers<void>();
    readHolds = old.promise;
    await showSelection("selection-1", "done");
    const fresh = Promise.withResolvers<void>();
    readHolds = fresh.promise;
    agent = { ...agent, current: { model: "sonnet", effort: "low" } };
    await showSelection(target, "done");
    expect(menu() === null).toBe(true);
    expect(switches()).toBe(0);
    await act(async () => fresh.resolve());
    await act(async () => old.resolve());
    expect(pill().textContent).toBe("sonnet low");
    expect(changes).toBe(0);
  });

  it("discards an outstanding write when switching PCs with the same pane and agent IDs", async () => {
    const pc = (machine: string) => page.render(<MachineContext.Provider value={machine}>
      <SettingsProvider><Pill kind="pi" status="idle" /></SettingsProvider>
    </MachineContext.Provider>);
    await pc("one");
    await press(pill());
    const first = Promise.withResolvers<void>();
    holds = first.promise;
    await press(models()[1]);
    expect(pill().getAttribute("aria-busy")).toBe("true");
    agent = { ...agent, current: { model: "opus", effort: "low" }, binding: "other-pc" };
    await pc("two");
    await until(() => switches() === 1 && pill().textContent === "opus low");
    await act(async () => first.resolve());
    expect(pill().textContent).toBe("opus low");
    expect(pill().getAttribute("aria-busy")).toBeNull();
  });

  it("holds a stale pick through a runtime move until a fresh roster is observed", async () => {
    const machine = "moving-pc";
    const observe = (lifetime: string) => observePaneSessions([{ id: machine, snapshot: { herdr_lifetime: lifetime,
      panes: [{ pane_id: PANE, terminal_id: "same", agent: "pi", agent_session: null }] } }], paneSessionEvents());
    const render = () => page.render(<MachineContext.Provider value={machine}>
      <SettingsProvider><Pill kind="pi" status="idle" /></SettingsProvider>
    </MachineContext.Provider>);
    observe("first");
    try {
      await render();
      await press(pill());
      beginSessionMove(machine);
      await press(models()[1]);
      expect(changes).toBe(0);
      const before = reads;
      await render();
      expect(switches()).toBe(0);
      expect(reads).toBe(before);
      observe("second");
      await render();
      await until(() => switches() === 1);
      expect(reads).toBeGreaterThan(before);
    } finally {
      observePaneSessions([{ id: machine, snapshot: { panes: [] } }], paneSessionEvents());
    }
  });

  it("discards the late response to a pick after the host replaces the binding", async () => {
    agent = { ...agent, binding: "original" };
    const posted = spyOn(api, "changePaneModel");
    await open();
    const pending = Promise.withResolvers<void>();
    holds = pending.promise;
    await press(models()[1]);
    agent = { ...agent, binding: "replacement", current: { model: "opus", effort: "low" } };
    await show("done");
    await until(() => pill().textContent === "opus low");
    await act(async () => { pending.resolve(); await posted.mock.results[0]!.value; });
    expect(pill().textContent).toBe("opus low");
    expect(pill().getAttribute("aria-busy")).toBeNull();
  });

  it("does not overwrite a newer transcript with a late confirmation", async () => {
    const pending = Promise.withResolvers<void>();
    holds = pending.promise;
    await open();
    await press(models()[1]);
    reports = { model: "newer-report", reasoning_effort: "medium" };
    await show("done");
    await act(async () => pending.resolve());
    await until(() => pill().getAttribute("aria-busy") === null);
    expect(pill().textContent).toBe("newer-report medium");
  });

  it("distinguishes identical labels by provider and sends only the selected ID", async () => {
    agent = { ...agent, via: "pi", current: { model: "one/twin", effort: "high" },
      models: [{ id: "one/twin", label: "Twin" }, { id: "two/twin", label: "Twin" }] };
    await open(undefined, "pi");
    expect(models().map((row) => row.getAttribute("aria-label"))).toEqual(["Twin · one/twin", "Twin · two/twin"]);
    expect(all(".composer-model-detail").map((row) => row.textContent)).toEqual(["one/twin", "two/twin"]);
    await press(models()[1]);
    await until(() => posted.length === 1);
    expect(posted[0]).toEqual({ pane_id: PANE, model: "two/twin" });
  });

  it("shows nothing of what one agent answered once the pane runs another agent", async () => {
    await open();
    await press(models()[1]);
    await until(() => pill().textContent === "sonnet high");
    takesChange = false;
    await show("idle", "codex");
    expect(page.one(".composer-model-info").textContent).toBe("none none");
  });

  it("filters the models by the words typed, in a name or an id, and says when none is left", async () => {
    agent = { ...agent, models: NINE };
    await open();
    await page.type(field(), "son 4");
    expect(names(models())).toEqual(["Sonnet 4.8", "Sonnet 4.6"]);
    await page.type(field(), "opus-4");
    expect(names(models())).toEqual(["Opus 4.7", "Opus 4.5"]);
    await page.type(field(), "zzz");
    expect([models().length, all('.composer-model-models [role="status"]').length]).toEqual([0, 1]);
  });

  it.each([
    ["seven models whole, where Show more would hide a single row", 7, "opus-5.5", 7, 0],
    ["the first six of a longer list over Show more", 9, "opus-5.5", 6, 1],
    ["a longer list whole when the model in force lies past the sixth row", 9, "sonnet-4.6", 9, 0],
  ] as const)("lists %s", async (_name, count, current, shown, folded) => {
    agent = { ...agent, models: NINE.slice(0, count), current: { model: current, effort: "high" } };
    await open();
    expect([models().length, all(".composer-model-more").length]).toEqual([shown, folded]);
  });

  it("lists the rest on Show more, and hands its focus to the model that takes its place", async () => {
    agent = { ...agent, models: NINE, current: { model: NINE[0]!.id, effort: "high" } };
    await open();
    more()?.focus();
    await press(more());
    expect(names(models())).toEqual(NINE.map((model) => model.label));
    expect([all(".composer-model-more").length, document.activeElement?.textContent]).toEqual([0, "Haiku 4.6"]);
  });

  it.each([
    ["model", () => models()[1], "sonnet high"],
    ["effort", () => efforts()[0], "opus low"],
  ] as const)("shows what the agent runs after a change of %s, and closes", async (_what, row, runs) => {
    await open();
    await press(row());
    await until(() => pill().textContent === runs);
    expect(document.querySelectorAll(".composer-model-menu").length).toBe(0);
  });

  it("sends the binding of the choices displayed, then uses the binding returned with the new choices", async () => {
    agent = { ...agent, binding: "first" };
    await open();
    agent = { ...agent, binding: "next" };
    await press(models()[1]);
    await until(() => pill().textContent === "sonnet high");
    await press(pill());
    await press(efforts()[0]);
    await until(() => pill().textContent === "sonnet low");
    expect(posted).toEqual([{ pane_id: PANE, binding: "first", model: "sonnet" }, { pane_id: PANE, binding: "next", effort: "low" }]);
  });

  it.each([
    ["model", () => models()[0]],
    ["level", () => efforts()[1]],
  ] as const)("closes without a request on the %s already in force", async (_what, row) => {
    await open();
    await press(row());
    expect([document.querySelectorAll(".composer-model-menu").length, changes]).toEqual([0, 0]);
  });

  it("keeps the model's name as the conversation gives it through a change of level", async () => {
    reports = { model: "claude-opus-5-5", reasoning_effort: "high" };
    await open();
    await press(efforts()[0]);
    await until(() => pill().getAttribute("aria-busy") === null && changes === 1);
    expect(pill().textContent).toBe("claude-opus-5-5 low");
  });

  it("keeps the model a change confirmed through a later change of level, while the conversation still reports the one before", async () => {
    reports = { model: "opus", reasoning_effort: "high" };
    await open();
    await press(models()[1]);
    await until(() => pill().textContent === "sonnet high");
    await press(pill());
    await until(() => menu() !== null);
    await press(efforts()[0]);
    await until(() => pill().getAttribute("aria-busy") === null && changes === 2);
    expect(pill().textContent).toBe("sonnet low");
  });

  it("shows the model an OmO agent answers with by the id its conversation will report, without the provider", async () => {
    agent = { ...agent, via: "omo", models: [{ id: "team/claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "team/claude-sonnet-5", label: "Claude Sonnet 5" }], current: { model: "team/claude-opus-5-5", effort: "high" } };
    reports = { model: "claude-opus-5-5", reasoning_effort: "high" };
    await open();
    await press(models()[1]);
    await until(() => pill().getAttribute("aria-busy") === null && changes === 1);
    expect(pill().textContent).toBe("claude-sonnet-5 high");
  });

  it("lists a plain pi's models and thinking levels as its extension answers them, and takes a level from them", async () => {
    agent = {
      via: "pi",
      models: [{ id: "anthropic/claude-sonnet-5", label: "Claude Sonnet 5" }, { id: "ollama/org/qwen:7b", label: "org/qwen:7b" }],
      efforts: ["off", "low", "high"].map((id) => ({ id, label: id })),
      current: { model: "anthropic/claude-sonnet-5", effort: "low" },
    };
    reports = { model: "claude-sonnet-5", reasoning_effort: "low" };
    await open(undefined, "pi");
    // the pill draws the maker's mark in place of its word, as for any agent
    expect(checks(models())).toEqual([["Sonnet 5", "true"], ["org/qwen:7b", "false"]]);
    expect(checks(efforts())).toEqual([["off", "false"], ["low", "true"], ["high", "false"]]);
    await press(efforts()[2]);
    await until(() => pill().getAttribute("aria-busy") === null && changes === 1);
    expect(pill().textContent).toBe("claude-sonnet-5 high");
  });

  it("shows the model a plain pi answers with by the id its conversation will report, without the provider", async () => {
    agent = { ...agent, via: "pi", models: [{ id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "ollama/org/qwen:7b", label: "org/qwen:7b" }], current: { model: "anthropic/claude-opus-5-5", effort: "high" } };
    reports = { model: "claude-opus-5-5", reasoning_effort: "high" };
    await open(undefined, "pi");
    await press(models()[1]);
    await until(() => pill().getAttribute("aria-busy") === null && changes === 1);
    // the id itself may hold a slash: only the provider before the first one goes
    expect(pill().textContent).toBe("org/qwen:7b high");
  });

  it("names the model as the conversation does when a change comes back to the model it still reports", async () => {
    agent = { ...agent, models: [{ id: "team/claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "team/claude-sonnet-5", label: "Claude Sonnet 5" }], current: { model: "team/claude-opus-5-5", effort: "high" } };
    reports = { model: "claude-opus-5-5", reasoning_effort: "high" };
    await open();
    await press(models()[1]);
    await until(() => pill().textContent === "team/claude-sonnet-5 high");
    await press(pill());
    await until(() => menu() !== null);
    await press(models()[0]);
    await until(() => pill().getAttribute("aria-busy") === null && changes === 2);
    expect(pill().textContent).toBe("claude-opus-5-5 high");
  });

  it("says at once that a change is out, and draws its spinner only once it has been out a second", async () => {
    holds = new Promise<void>(() => {});
    await open();
    jest.useFakeTimers();
    try {
      await press(models()[1]);
      const spinners = () => pill().querySelectorAll(".composer-model-switch-spinner").length;
      expect([pill().getAttribute("aria-busy"), pill().querySelectorAll(".visually-hidden").length, spinners()]).toEqual(["true", 1, 0]);
      await act(async () => { jest.advanceTimersByTime(999); });
      expect(spinners()).toBe(0);
      await act(async () => { jest.advanceTimersByTime(1); });
      expect(spinners()).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("leaves Escape to the input method while a word is being composed in the field", async () => {
    agent = { ...agent, models: NINE, current: { model: NINE[0]!.id, effort: "high" } };
    await open();
    const escape = (isComposing: boolean) => act(async () => {
      field().dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing }) as unknown as Event);
    });
    await escape(true);
    expect(document.querySelectorAll(".composer-model-menu").length).toBe(1);
    await escape(false);
    expect(document.querySelectorAll(".composer-model-menu").length).toBe(0);
  });

  it("leaves a keyboard's final IME keystroke to the search field, even after compositionend", async () => {
    await open();
    await page.type(field(), "sonnet");
    for (const key of ["Enter", "ArrowDown", "Escape"]) {
      await act(async () => {
        field().dispatchEvent(new page.window.KeyboardEvent("keydown", { key, keyCode: 229, bubbles: true, cancelable: true }) as unknown as Event);
      });
      expect(document.activeElement === field()).toBe(true);
      expect(changes).toBe(0);
    }
  });

  it("opens nothing while a change is out, and answers a press on the busy pill with its spinner", async () => {
    let answer = (): void => {};
    holds = new Promise<void>((resolve) => { answer = resolve; });
    await open();
    await press(models()[1]);
    await until(() => pill().getAttribute("aria-busy") === "true");
    const spinners = () => pill().querySelectorAll(".composer-model-switch-spinner").length;
    const before = spinners();
    await press(pill());
    expect([document.querySelectorAll(".composer-model-menu").length, before, spinners()]).toEqual([0, 0, 1]);
    answer();
    await until(() => pill().textContent === "sonnet high");
  });

  it("says in the panel what the agent refused, and settles the alert as that panel closes", async () => {
    refuses = "Codex refused the change";
    await open();
    await press(models()[1]);
    await until(() => pill().classList.contains("is-failed"));
    await press(pill());
    await until(() => menu() !== null);
    expect([all(".composer-model-refused")[0]?.textContent, pill().classList.contains("is-failed")]).toEqual(["Codex refused the change", true]);
    await press(pill());
    expect([document.querySelectorAll(".composer-model-menu").length, pill().classList.contains("is-failed")]).toEqual([0, false]);
  });

  const key = (name: string, shiftKey = false) => act(async () => {
    document.activeElement?.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true }) as unknown as Event);
  });

  it("focuses search even in a short list, and takes the first match on Enter", async () => {
    await open();
    expect(document.activeElement === field()).toBe(true);
    await page.type(field(), "son");
    expect(names(models())).toEqual(["Sonnet 5"]);
    await key("Enter");
    await until(() => pill().textContent === "sonnet high");
  });

  it("moves between sources, search, models and reasoning without applying the highlighted choice", async () => {
    await open();
    const at = () => document.activeElement === field() ? "field" : document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;
    const reached = [];
    for (const name of ["ArrowLeft", "ArrowDown", "ArrowRight", "ArrowDown", "ArrowDown", "Tab", "ArrowUp", "ArrowLeft", "ArrowRight"]) {
      await key(name);
      reached.push(at());
    }
    expect(reached).toEqual(["All models", "Favorites", "field", "Opus 5.5", "Sonnet 5", "high", "low", "field", "high"]);
    await key("Tab", true);
    expect(at()).toBe("Opus 5.5");
    expect(changes).toBe(0);
  });

  it("stars exact provider IDs across openings and searches every source without changing the running model", async () => {
    agent = { ...agent, via: "pi", current: { model: "one/twin", effort: "high" },
      models: [{ id: "one/twin", label: "Twin" }, { id: "two/twin", label: "Twin" }, { id: "openai/gpt-6", label: "GPT-6" }] };
    await open(undefined, "pi");
    const ids = () => models().map((row) => row.dataset.modelId);
    const source = (name: string) => all(`.picker-sources button[aria-label="${name}"]`)[0];
    await press(all(".picker-star")[1]);
    await press(source("Favorites"));
    expect(ids()).toEqual(["two/twin"]);
    await press(source("OpenAI"));
    expect(ids()).toEqual(["openai/gpt-6"]);
    await page.type(field(), "Twin");
    expect(ids()).toEqual(["one/twin", "two/twin"]);
    await press(all(".picker-clear")[0]);
    expect(ids()).toEqual(["openai/gpt-6"]);
    await press(pill());
    await press(pill());
    await press(source("Favorites"));
    expect(ids()).toEqual(["two/twin"]);
    models()[0]!.focus();
    await key("Enter", true);
    expect(ids()).toEqual([]);
    expect(all('[role="status"]')[0]?.textContent).toBe("Star a model to find it here.");
    expect(document.activeElement === source("Favorites")).toBe(true);
    expect(changes).toBe(0);
  });

  it("opens Favorites when the active model is starred and keeps All models one click away", async () => {
    await open();
    await press(all(".picker-star")[0]);
    await press(pill());
    await press(pill());
    expect(checks(models())).toEqual([["Opus 5.5", "true"]]);
    await press(all('.picker-sources [aria-label="All models"]')[0]);
    expect(names(models())).toEqual(["Opus 5.5", "Sonnet 5"]);
    expect(changes).toBe(0);
  });

  it.each([
    ["above a pill low on the screen", 800, "top"],
    ["below a pill high on it", 40, "bottom"],
  ] as const)("hangs from the pill's edge, %s", async (_name, y, expectedSide) => {
    await open(new page.window.DOMRect(1000, y, 100, 34));
    expect(side()).toBe(expectedSide);
  });

  it("closes the portaled popover immediately when PaneShownContext hides its pane", async () => {
    await page.render(<PaneShownContext.Provider value={true}><SettingsProvider><Pill kind="claude" status="idle" /></SettingsProvider></PaneShownContext.Provider>);
    await until(() => switches() === 1);
    await press(pill());
    await until(() => menu() !== null);
    await page.render(<PaneShownContext.Provider value={false}><SettingsProvider><Pill kind="claude" status="idle" /></SettingsProvider></PaneShownContext.Provider>);
    expect(menu()).toBeNull();
  });

  it("says so in the panel where the first read failed, and reads again on Try again", async () => {
    breaks = true;
    await show();
    await until(() => page.container.querySelector(".composer-model-switch.is-failed") !== null);
    await press(pill());
    await until(() => menu() !== null);
    expect([all(".composer-model-note")[0]?.textContent, models().length]).toEqual(["Could not read the agent's models: the server could not ask the agent", 0]);
    breaks = false;
    await press(all(".composer-model-retry")[0]);
    await until(() => !pill().classList.contains("is-failed"));
    await press(pill());
    await until(() => models().length === 2);
  });

  it("opens why where the agent's own terminal is the place to pick, and lists nothing", async () => {
    takesChange = false;
    noControl = { code: "model_in_terminal", message: "omp lists its models only by refreshing its sign-in: pick one in its terminal with /model" };
    await page.render(<SettingsProvider><Pill kind="omp" status="idle" /></SettingsProvider>);
    await until(() => switches() === 1);
    await press(pill());
    await until(() => menu() !== null);
    expect([all(".composer-model-note")[0]?.textContent, all(".menu-item").length, pill().classList.contains("is-failed")])
      .toEqual(["omp lists its models only by refreshing its sign-in: pick one in its terminal with /model", 0, false]);
  });

  it("opens the same terminal on request without sending a model change", async () => {
    takesChange = false;
    noControl = { code: "model_in_terminal", message: "pick one in its terminal with /model" };
    let opened = 0;
    await page.render(<SettingsProvider><PaneTerminalContext value={() => { opened++; }}>
      <Pill kind="claude" status="idle" />
    </PaneTerminalContext></SettingsProvider>);
    await until(() => switches() === 1);
    await press(pill());
    await until(() => menu() !== null);
    expect(menu()?.textContent).toContain("Enter /model");
    expect(opened).toBe(0);
    await press(all(".composer-model-terminal")[0]);
    expect([opened, postAttempts, menu()]).toEqual([1, 0, null]);
  });

  it("reads again as a panel that sent the pick to the agent's terminal opens, and lists what the agent lists by then", async () => {
    takesChange = false;
    noControl = { code: "model_in_terminal", message: "pick one in its terminal" };
    await page.render(<SettingsProvider><Pill kind="claude" status="idle" /></SettingsProvider>);
    await until(() => switches() === 1);
    await press(pill());
    await until(() => menu() !== null);
    await press(pill());
    await until(() => menu() === null);
    takesChange = true;
    const before = reads;
    await press(pill());
    await until(() => models().length === 2);
    expect(reads).toBe(before + 1);
  });

  it("stops waiting for a change the agent has not answered in time, says so, and reads again", async () => {
    holds = new Promise<void>(() => {});
    await open();
    jest.useFakeTimers();
    try {
      await press(models()[1]);
      const before = reads;
      await act(async () => { jest.advanceTimersByTime(CHANGE_DEADLINE_MS); });
      expect([pill().getAttribute("aria-busy"), pill().classList.contains("is-failed"), pill().title]).toEqual([null, true, "The agent did not answer in time. Check its terminal."]);
      jest.useRealTimers();
      await until(() => reads > before);
    } finally {
      jest.useRealTimers();
    }
  });

  it("leaves a newer change alone when the answer to one it stopped waiting for comes late", async () => {
    let first = (): void => {};
    holds = new Promise<void>((resolve) => { first = resolve; });
    const posts = spyOn(api, "changePaneModel");
    await open();
    jest.useFakeTimers();
    try {
      await press(models()[1]);
      await act(async () => { jest.advanceTimersByTime(CHANGE_DEADLINE_MS); });
    } finally {
      jest.useRealTimers();
    }
    let second = (): void => {};
    holds = new Promise<void>((resolve) => { second = resolve; });
    await press(pill());
    await until(() => menu() !== null);
    await press(efforts()[0]);
    await until(() => changes === 2 && pill().getAttribute("aria-busy") === "true");
    first();
    // the pill takes the first answer on the very promise it was handed (its finally, then its then): one as deep settles after it
    await act(async () => { await (posts.mock.results[0]!.value as Promise<unknown>).finally(() => {}).then(() => {}, () => {}); });
    expect(pill().getAttribute("aria-busy")).toBe("true");
    second();
    await until(() => pill().getAttribute("aria-busy") === null);
    expect(pill().textContent).toBe("sonnet low");
  });

  it("leaves the next agent of the pane free to pick while a change for the one before is still out", async () => {
    holds = new Promise<void>(() => {});
    await open();
    await press(models()[1]);
    await until(() => pill().getAttribute("aria-busy") === "true");
    await show("idle", "codex");
    await until(() => pill().getAttribute("aria-busy") === null);
    await press(pill());
    await until(() => menu() !== null);
  });

  it("keeps what a change confirmed when a read that went out while it was out comes back after it", async () => {
    let answerChange = (): void => {};
    let answerRead = (): void => {};
    await open();
    holds = new Promise<void>((resolve) => { answerChange = resolve; });
    await press(models()[1]);
    await until(() => changes === 1);
    // a status the pane reports sends a read out while the change is out; the agent answers it, with what it ran then,
    // only after the change
    readHolds = new Promise<void>((resolve) => { answerRead = resolve; });
    const before = reads;
    const read = spyOn(api, "fetchPaneModel");
    await page.render(<SettingsProvider><Pill kind="claude" status="working" /></SettingsProvider>);
    await until(() => reads > before);
    answerChange();
    await until(() => pill().textContent === "sonnet high");
    answerRead();
    // the pill takes the read on the very promise it was handed: one as deep settles after it
    await act(async () => { await (read.mock.results.at(-1)!.value as Promise<unknown>).then(() => {}, () => {}); });
    await press(pill());
    await until(() => menu() !== null);
    expect(checks(models())).toEqual([["Opus 5.5", "false"], ["Sonnet 5", "true"]]);
  });

  it("keeps what a change confirmed when a read that went out before it fails after it", async () => {
    await open();
    let answerRead = (): void => {};
    readHolds = new Promise<void>((resolve) => { answerRead = resolve; });
    const read = spyOn(api, "fetchPaneModel");
    await page.render(<SettingsProvider><Pill kind="claude" status="working" /></SettingsProvider>);
    await until(() => read.mock.results.length > 0);
    await press(models()[1]);
    await until(() => pill().textContent === "sonnet high");
    takesChange = false;
    noControl = { code: "model_in_terminal", message: "pick one in its terminal" };
    answerRead();
    // the pill takes the read on the very promise it was handed: one as deep settles after it
    await act(async () => { await (read.mock.results.at(-1)!.value as Promise<unknown>).then(() => {}, () => {}); });
    await press(pill());
    await until(() => menu() !== null);
    expect([checks(models()), all(".composer-model-note").length]).toEqual([[["Opus 5.5", "false"], ["Sonnet 5", "true"]], 0]);
  });

  it("gives the focus to a phone sheet that has nothing to press, so it holds it", async () => {
    page.window.innerWidth = 390;
    takesChange = false;
    noControl = { code: "model_in_terminal", message: "pick one in its terminal" };
    // the panel's focus is placed on its first frame: run that one frame
    let frames = 0;
    window.requestAnimationFrame = (frame: FrameRequestCallback) => { if (frames++ === 0) frame(0); return 0; };
    await page.render(<SettingsProvider><Pill kind="omp" status="idle" /></SettingsProvider>);
    await until(() => switches() === 1);
    await press(pill());
    await until(() => menu() !== null);
    await until(() => document.activeElement === menu());
  });

  it("keeps Tab inside a phone sheet and leaves the software keyboard closed on open", async () => {
    page.window.innerWidth = 390;
    await open();
    expect(document.activeElement === models()[0]).toBe(true);
    efforts()[1]!.focus();
    await key("Tab");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("All models");
    await key("Tab", true);
    expect(document.activeElement === efforts()[1]).toBe(true);
    await key("ArrowLeft");
    expect(document.activeElement === efforts()[0]).toBe(true);
    expect(changes).toBe(0);
  });

  it("says under a Claude Code's lists that it may keep the pick for its new sessions", async () => {
    agent = { ...agent, via: "claude" };
    await open();
    expect(all(".composer-model-foot").map((note) => note.textContent)).toEqual(["Claude Code may also keep what you pick as its default for new sessions."]);
  });

  it("presents two labeled groups inside a single phone sheet", async () => {
    page.window.innerWidth = 390;
    await open();
    const [models, levels] = all('[role="radiogroup"]');
    expect(models?.getAttribute("aria-label")).toBe("Model");
    expect(document.getElementById(levels!.getAttribute("aria-labelledby")!)?.textContent).toBe("Reasoning");
    expect(document.querySelectorAll('.composer-model-menu[role="dialog"]')).toHaveLength(1);
    expect(all('[role="radio"][aria-checked="true"]')).toHaveLength(2);
  });

  it("is a bottom sheet on a phone, which its scrim closes", async () => {
    page.window.innerWidth = 390;
    await open();
    expect([menu()?.classList.contains("row-sheet"), document.querySelectorAll(".modal-scrim .row-sheet-grip").length]).toEqual([true, 1]);
    const scrim = document.querySelector<HTMLElement>(".modal-scrim")!;
    await act(async () => {
      scrim.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event);
      scrim.click();
    });
    expect(menu()).toBeNull();
  });
});

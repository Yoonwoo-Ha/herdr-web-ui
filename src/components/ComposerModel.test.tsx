import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import { act } from "react";

import type { PaneModelState } from "../../shared/pane-model.ts";
import type { ConversationMetadata } from "../../shared/protocol.ts";
import * as api from "../lib/api.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ModelSwitch, reportedModelName, usePaneModel } from "./ComposerModel.tsx";

const PANE = "w9:p1";
const NINE = ["Opus 5.5", "Sonnet 5", "Haiku 5", "Opus 5", "Sonnet 4.8", "Opus 4.7", "Haiku 4.6", "Sonnet 4.6", "Opus 4.5"].map((label) => ({ id: label.toLowerCase().replaceAll(" ", "-"), label }));

it.each([
  ["by the name known for its id", "claude-opus-5-5", "Opus 5.5"],
  ["by the name the agent lists it by, where the agent spells it with its provider and no name is known for the id", "axwith/gpt-6.1-terra", "GPT-6.1 Terra (axwith)"],
  ["by its id as received, where the agent lists no such model", "other/model", "other/model"],
  ["by its id as received, where two providers' models end in that id", "shared-9", "shared-9"],
] as const)("the pill names a model the conversation reports %s", (_name, id, name) => {
  const offered = [{ id: "team/claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "teamproxy/axwith/gpt-6.1-terra", label: "GPT-6.1 Terra (axwith)" }, { id: "one/shared-9", label: "Shared 9 (one)" }, { id: "two/shared-9", label: "Shared 9 (two)" }];
  expect(reportedModelName(id, offered).text).toBe(name);
});

describe("the composer's model switch", () => {
  let page: Page;
  let agent: PaneModelState;
  let takesChange: boolean;
  let reports: ConversationMetadata | null;
  /** what the agent answers a change with instead of taking it */
  let refuses: string | null;
  /** a change is answered once this settles */
  let holds: Promise<void> | null;
  let changes: number;
  /** a read fails without saying anything of the pane */
  let breaks: boolean;
  let reads: number;
  /** the name the pill draws its model by */
  let drawn: string | null;

  function Pill({ kind, status }: { kind: string; status: string }) {
    const control = usePaneModel(PANE, kind, reports, true, status);
    return <ModelSwitch control={control} name={drawn}>{`${control.shown.model ?? "none"} ${control.shown.effort ?? "none"}`}</ModelSwitch>;
  }

  beforeEach(() => {
    page = openPage();
    page.window.innerWidth = 1280;
    page.window.innerHeight = 900;
    // happy-dom lays nothing out: the panel's frame-by-frame follow of its pill would find the pill off the screen and close
    window.requestAnimationFrame = () => 0;
    window.cancelAnimationFrame = () => {};
    agent = {
      via: "acp",
      models: [{ id: "opus", label: "Opus 5.5" }, { id: "sonnet", label: "Sonnet 5" }],
      efforts: [{ id: "low", label: "low" }, { id: "high", label: "high" }],
      current: { model: "opus", effort: "high" },
    };
    takesChange = true;
    reports = null;
    refuses = null;
    holds = null;
    changes = 0;
    breaks = false;
    reads = 0;
    drawn = null;
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://localhost/");
      if (pathname !== "/api/pane/model") return new Response(null, { status: 404 });
      if (!takesChange) return Response.json({ error: { code: "no_model_control", message: "This pane's agent takes no model change from here" } }, { status: 404 });
      if (init?.method !== "POST") {
        reads += 1;
        return breaks ? Response.json({ error: { code: "internal", message: "the server could not ask the agent" } }, { status: 500 }) : Response.json(agent);
      }
      changes += 1;
      await holds;
      if (refuses !== null) return Response.json({ error: { code: "model_change_failed", message: refuses } }, { status: 409 });
      const { pane_id: _, ...change } = JSON.parse(String(init.body)) as { pane_id: string; model?: string; effort?: string };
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
  const edges = () => ({ top: menu()?.style.top, bottom: menu()?.style.bottom });
  const models = () => all('.composer-model-models [role="menuitemradio"]');
  const efforts = () => all('.composer-model-efforts [role="menuitemradio"]');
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

  it.each([
    ["by its listed name", "sonnet", "Sonnet 5"],
    ["by the id the agent gave, where its list has no such model", "claude-opus-5-5", "claude-opus-5-5"],
    ["with no word, where the agent names no model", null, undefined],
  ] as const)("names the model the levels are of in their head, %s", async (_name, model, named) => {
    agent = { ...agent, current: { model, effort: "high" } };
    await open();
    expect(all(".composer-model-head-model")[0]?.textContent).toBe(named);
  });

  it.each([
    ["as the pill draws it, where the conversation spells that model without the agent's provider", "claude-opus-5-5", "Opus 5.5", "Opus 5.5"],
    ["by its listed name, where the pill draws another model", "claude-sonnet-4", "Sonnet 4", "Claude Opus 5.5"],
  ] as const)("names the model the levels are of in their head, %s", async (_name, conversation, pillName, head) => {
    agent = { ...agent, models: [{ id: "team/claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "team/claude-sonnet-5", label: "Claude Sonnet 5" }], current: { model: "team/claude-opus-5-5", effort: "high" } };
    reports = { model: conversation, reasoning_effort: "high" };
    drawn = pillName;
    await open();
    expect(all(".composer-model-head-model")[0]?.textContent).toBe(head);
  });

  it.each([
    ["drawn beside the level the agent names as its model's own", "high", "drawn"],
    ["read but not drawn on that level while it is the one in force, where its check stands", "medium", "read"],
  ] as const)("marks Default, %s, and no other level", async (_name, effort, how) => {
    agent = { ...agent, efforts: [{ id: "low", label: "low" }, { id: "medium", label: "medium", default: true }, { id: "high", label: "high" }], current: { model: "opus", effort } };
    await open();
    const marks = efforts().map((row) => {
      const mark = row.querySelector(".composer-model-default");
      return [row.querySelector(".menu-item-main")?.textContent, mark === null ? null : mark.classList.contains("visually-hidden") ? "read" : "drawn"];
    });
    expect(marks).toEqual([["low", null], ["medium", how], ["high", null]]);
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
    await open();
    const escape = (isComposing: boolean) => act(async () => {
      field().dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing }) as unknown as Event);
    });
    await escape(true);
    expect(document.querySelectorAll(".composer-model-menu").length).toBe(1);
    await escape(false);
    expect(document.querySelectorAll(".composer-model-menu").length).toBe(0);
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

  it("takes the first match on Enter in the field", async () => {
    await open();
    await page.type(field(), "son");
    await act(async () => { field().dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }) as unknown as Event); });
    await until(() => pill().textContent === "sonnet high");
  });

  it("moves within a list with the arrows, and between the models and the levels with Tab", async () => {
    await open();
    const key = (name: string, shiftKey = false) => act(async () => {
      document.activeElement?.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true }) as unknown as Event);
    });
    const at = () => document.activeElement?.tagName === "INPUT" ? "field" : document.activeElement?.textContent;
    field().focus();
    const reached: Array<string | null | undefined> = [];
    for (const [name, shiftKey] of [["ArrowDown"], ["ArrowDown"], ["Tab"], ["Tab", true], ["ArrowDown"], ["ArrowUp"]] as const) {
      await key(name, shiftKey);
      reached.push(at());
    }
    expect(reached).toEqual(["Opus 5.5", "Sonnet 5", "high", "field", "Opus 5.5", "field"]);
  });

  it.each([
    ["above a pill low on the screen", 800, { bottom: "104px", top: "" }],
    ["below a pill high on it", 40, { top: "78px", bottom: "" }],
  ] as const)("hangs from the pill's edge, %s", async (_name, y, edge) => {
    await open(new page.window.DOMRect(1000, y, 100, 34));
    expect(edges()).toEqual(edge);
  });
});

import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import { SideQuestions } from "./SideQuestions.tsx";
import * as settingsModule from "../lib/settings.ts";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import * as commandsModule from "../lib/usePaneCommands.ts";
import * as usageModule from "../lib/usage.ts";
import * as voiceModule from "./VoiceInput.tsx";
import * as facesModule from "../lib/fontFaces.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import { PaneShownContext } from "../lib/paneSubmitContext.ts";
import { ApiError } from "@ovis/sdk/host";
import { MAX_EXCHANGES, sideQuestions } from "../lib/sideQuestions.ts";
import { MAX_COMPOSER_CHARS } from "../lib/compose.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { SideQuestionAnswer } from "../../../../packages/protocol/protocol.ts";

const globals = ["requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver", "MutationObserver"];
const saved = new Map<string, PropertyDescriptor | undefined>();
let page: Page;
let written: string[];
let panes = 0;
let pane: string;

beforeEach(() => {
  pane = `side-pane-${++panes}`;
  page = openPage("https://ovis.test/");
  written = [];
  Object.defineProperty(page.window.navigator, "clipboard", { configurable: true, get: () => ({ writeText: async (text: string) => { written.push(text); } }) });
  for (const key of globals) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, value: page.window.MutationObserver });
  const data = new Map<string, string>();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({ settings: { ...DEFAULT_SETTINGS, showUsage: false }, resolvedLanguage: "en" }) as ReturnType<typeof settingsModule.useSettings>);
  spyOn(commandsModule, "usePaneCommands").mockReturnValue([]);
  spyOn(usageModule, "useUsage").mockReturnValue({ report: null } as ReturnType<typeof usageModule.useUsage>);
  spyOn(facesModule, "useFacesArrived").mockReturnValue(0);
  spyOn(voiceModule, "useDictation").mockReturnValue({ shown: false, voice: { state: "idle" }, forget() {} } as unknown as ReturnType<typeof voiceModule.useDictation>);
});

afterEach(async () => {
  await act(async () => { for (const item of sideQuestions.read(key())) sideQuestions.close(key(), item.id); });
  await page.close();
  composerDrafts.set(draftKey(), "", "replace");
  mock.restore();
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  saved.clear();
});

const key = (): string => paneStorageId("local", pane);
const draftKey = (): string => `ovis:composer-draft:${pane}`;
const text = (): string => page.container.textContent ?? "";
const button = (name: string): HTMLButtonElement | undefined => [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((found) => found.textContent === name || found.getAttribute("aria-label") === name);
const click = async (name: string): Promise<void> => { const found = button(name); if (!found) throw new Error(`no button ${name}: ${text()}`); await act(async () => { found.click(); }); };

/** One answer the test hands out when it wants, and the signal it was asked with. */
function deferred(): { ask: (question: string, signal: AbortSignal, thread?: string) => Promise<SideQuestionAnswer>; answer: (value: SideQuestionAnswer) => Promise<void>; fail: (error: unknown) => Promise<void>; signal: () => AbortSignal | undefined } {
  let resolve!: (value: SideQuestionAnswer) => void;
  let reject!: (error: unknown) => void;
  let seen: AbortSignal | undefined;
  const promise = new Promise<SideQuestionAnswer>((yes, no) => { resolve = yes; reject = no; });
  return {
    ask: (_question, signal) => { seen = signal; return promise; },
    answer: async (value) => { await act(async () => { resolve(value); await promise; }); },
    fail: async (error) => { await act(async () => { reject(error); await promise.catch(() => {}); }); },
    signal: () => seen,
  };
}

function composer(agent: string, sent: unknown[][]): ComposerProps {
  return { paneId: pane, agent, agentStatus: "working", connected: true, autoFocus: false, onSend: (...args) => { sent.push(args); return true; }, onAbort() {}, onUploadImage: async () => "" };
}

it("asks /btw beside the conversation: nothing is sent to the agent, the box empties, and the answer shows above it", async () => {
  let release!: (response: Response) => void;
  const fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) =>
    String(input).includes("/api/pane/side-question") ? await new Promise<Response>((resolve) => { release = resolve; }) : Response.json({ error: { code: "not_found", message: "not in this test" } }, { status: 404 }), globalThis.fetch));
  const sent: unknown[][] = [];
  composerDrafts.set(draftKey(), "/btw where is the port set?", "replace");
  await page.render(<Composer {...composer("claude", sent)} agentStatus="idle" />);

  await click("Send message");

  expect(sent).toEqual([]);
  expect(composerDrafts.read(draftKey()).text).toBe("");
  const asked = fetched.mock.calls.filter(([url]) => String(url).includes("/api/pane/side-question"));
  expect(asked).toHaveLength(1);
  const [, init] = asked[0]!;
  expect(JSON.parse(String(init?.body))).toEqual({ pane_id: pane, question: "where is the port set?" });
  expect(text()).toContain("Asking the agent…");

  await act(async () => { release(Response.json({ answer: "In **vite.config.ts**, port 5173.", via: "fork" })); });
  await act(async () => {});
  expect(text()).toContain("where is the port set?");
  expect(text()).toContain("vite.config.ts");
  expect(text()).not.toContain("Asking the agent…");

  await click("Add to message");
  expect(composerDrafts.read(draftKey()).text).toBe("> /btw where is the port set?\n> In **vite.config.ts**, port 5173.");
  // quoted lines go to an agent only: a shell would read them as redirects
  expect(composerDrafts.isAgentOnly(draftKey())).toBe(true);
});

it("sends /btw to an OMP pane as before, where OMP answers it in its own terminal", async () => {
  const fetched = spyOn(globalThis, "fetch");
  const sent: unknown[][] = [];
  composerDrafts.set(draftKey(), "/btw which port?", "replace");
  await page.render(<Composer {...composer("omp", sent)} agentStatus="idle" />);

  await click("Send message");

  expect(sent.map((call) => call[0])).toEqual(["/btw which port?"]);
  expect(fetched.mock.calls.some(([url]) => String(url).includes("side-question"))).toBe(false);
});

it("keeps a bare /btw in the box and says to write the question", async () => {
  const sent: unknown[][] = [];
  composerDrafts.set(draftKey(), "/btw", "replace");
  await page.render(<Composer {...composer("codex", sent)} agentStatus="idle" />);

  await click("Send message");

  expect(sent).toEqual([]);
  expect(composerDrafts.read(draftKey()).text).toBe("/btw");
  expect(text()).toContain("Write your question after /btw.");
});

it("shows one progress line and Cancel while asking; Cancel stops the question and takes the card away", async () => {
  const asked = deferred();
  await page.render(<SideQuestions paneId={pane} onAddToMessage={() => {}} />);
  await act(async () => { sideQuestions.ask(key(), "is the retry test flaky?", asked.ask, () => {}); });

  expect(text()).toContain("is the retry test flaky?");
  expect(page.container.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(button("Copy")).toBeUndefined();

  await click("Cancel");

  expect(asked.signal()?.aborted).toBe(true);
  expect(page.container.querySelector(".side-question")).toBeNull();
});

it("answers with Copy, Add to message, Fold and Close; Add puts the answer in the box quoted; Fold leaves a chip that opens it again", async () => {
  const asked = deferred();
  const added: string[] = [];
  await page.render(<SideQuestions paneId={pane} onAddToMessage={(quoted) => added.push(quoted)} />);
  await act(async () => { sideQuestions.ask(key(), "is it flaky?", asked.ask, () => {}); });
  await asked.answer({ answer: "Yes, about 6% of runs.\nIt uses Math.random.", via: "fork" });

  for (const name of ["Copy", "Add to message", "Fold", "Close"]) expect(button(name)).toBeDefined();
  await click("Copy");
  expect(written).toEqual(["Yes, about 6% of runs.\nIt uses Math.random."]);
  expect(text()).toContain("Copied");

  await click("Add to message");
  expect(added).toEqual(["> /btw is it flaky?\n> Yes, about 6% of runs.\n> It uses Math.random."]);

  await click("Fold");
  expect(page.container.querySelector(".side-question")).toBeNull();
  await click("Open side question: is it flaky?");
  expect(text()).toContain("Yes, about 6% of runs.");

  await click("Close");
  expect(page.container.querySelector(".side-questions")).toBeNull();
});

it("quotes every line of a question asked over several lines", async () => {
  const asked = deferred();
  const added: string[] = [];
  await page.render(<SideQuestions paneId={pane} onAddToMessage={(quoted) => added.push(quoted)} />);
  await act(async () => { sideQuestions.ask(key(), "why?\nPlease explain", asked.ask, () => {}); });
  await asked.answer({ answer: "Because.", via: "fork" });

  await click("Add to message");
  expect(added).toEqual(["> /btw why?\n> Please explain\n> Because."]);
});

it("lets a device that only watches read, copy and close an answer, never follow up or add it to the message", async () => {
  const asked = deferred();
  const added: string[] = [];
  await page.render(<SideQuestions paneId={pane} readOnly onAddToMessage={(quoted) => added.push(quoted)} />);
  await act(async () => { sideQuestions.ask(key(), "is it flaky?", asked.ask, () => {}); });
  await asked.answer({ answer: "Yes.", via: "fork", thread: "t-1" });

  expect(button("Add to message")?.disabled).toBe(true);
  expect(page.container.querySelector<HTMLInputElement>(".side-question-reply-text")?.disabled).toBe(true);
  expect(button("Copy")?.disabled).toBe(false);
  await click("Close");
  expect(added).toEqual([]);
  expect(page.container.querySelector(".side-questions")).toBeNull();
});

it("leaves the box as it was, and says so, when the side conversation does not fit in it whole", async () => {
  const asked = deferred();
  const full = "x".repeat(MAX_COMPOSER_CHARS - 1);
  composerDrafts.set(draftKey(), full, "replace");
  await page.render(<Composer {...composer("claude", [])} agentStatus="idle" />);
  await act(async () => { sideQuestions.ask(key(), "which port?", asked.ask, () => {}); });
  await asked.answer({ answer: "5173.", via: "fork" });

  await click("Add to message");

  expect(composerDrafts.read(draftKey()).text).toBe(full);
  expect(text()).toContain("The side conversation does not fit in the box");
});

it("folds the earlier question into a chip when a second one is asked", async () => {
  const first = deferred(), second = deferred();
  await page.render(<SideQuestions paneId={pane} onAddToMessage={() => {}} />);
  await act(async () => { sideQuestions.ask(key(), "first question", first.ask, () => {}); });
  await first.answer({ answer: "first answer", via: "fork" });
  await act(async () => { sideQuestions.ask(key(), "second question", second.ask, () => {}); });

  expect(page.container.querySelectorAll(".side-question")).toHaveLength(1);
  expect(page.container.querySelector(".side-question")?.textContent).toContain("second question");
  expect(page.container.querySelector(".side-question-chip")?.textContent).toContain("first question");
  expect(text()).not.toContain("first answer");
});

it("says the agent cannot take side questions, and marks an answer agy gave from a summary", async () => {
  const refused = deferred(), summary = deferred();
  await page.render(<SideQuestions paneId={pane} onAddToMessage={() => {}} />);
  await act(async () => { sideQuestions.ask(key(), "which port?", refused.ask, () => {}); });
  await refused.fail(new ApiError("/api/pane/side-question", 422, "This agent cannot take a side question.", "side_question_unsupported"));
  expect(page.container.querySelector('[role="alert"]')?.textContent).toBe("This agent can't take side questions.");

  await act(async () => { sideQuestions.ask(key(), "what was the codeword?", summary.ask, () => {}); });
  await summary.answer({ answer: "ZEBRA-42", via: "summary" });
  expect(text()).toContain("Asked with a summary");
});

it("takes a follow-up in the card's side conversation, keeps the earlier question above it, and lets the server throw the copy away on close", async () => {
  const first = deferred(), second = deferred();
  const threads: (string | undefined)[] = [];
  const closed: string[] = [];
  const answers = [first, second];
  await page.render(<SideQuestions paneId={pane} onAddToMessage={() => {}} />);
  await act(async () => { sideQuestions.ask(key(), "what was the codeword?", (question, signal, thread) => { threads.push(thread); return answers[threads.length - 1]!.ask(question, signal, thread); }, (thread) => closed.push(thread)); });
  expect(page.container.querySelector(".side-question-reply")).toBeNull();
  await first.answer({ answer: "ZEBRA-42", via: "fork", thread: "t1" });

  const reply = page.container.querySelector<HTMLInputElement>(".side-question-reply-text")!;
  expect(reply.getAttribute("aria-label")).toBe("Ask a follow-up…");
  await act(async () => {
    // React reads an input's value through its own setter's tracker
    Object.getOwnPropertyDescriptor(page.window.HTMLInputElement.prototype, "value")!.set!.call(reply, "and the colour?");
    reply.dispatchEvent(new page.window.Event("input", { bubbles: true }) as unknown as Event);
  });
  await click("Send follow-up");
  expect(threads).toEqual([undefined, "t1"]);
  expect(page.container.querySelector(".side-question-earlier")?.textContent).toContain("ZEBRA-42");
  expect(text()).toContain("Asking the agent…");
  expect(button("Send follow-up")?.disabled).toBe(true);
  await second.answer({ answer: "TEAL", via: "fork", thread: "t1" });
  expect(page.container.querySelector(".side-question-answer")?.textContent).toContain("TEAL");

  await click("Close");
  expect(closed).toEqual(["t1"]);
});

it("says a closed side conversation takes no more follow-ups", async () => {
  const first = deferred(), second = deferred();
  const answers = [first, second];
  let asked = 0;
  await page.render(<SideQuestions paneId={pane} onAddToMessage={() => {}} />);
  await act(async () => { sideQuestions.ask(key(), "which port?", (question, signal, thread) => answers[asked++]!.ask(question, signal, thread), () => {}); });
  await first.answer({ answer: "7421", via: "fork", thread: "t2" });
  await act(async () => { sideQuestions.follow(key(), sideQuestions.read(key())[0]!.id, "and the API?"); });
  await second.fail(new ApiError("/api/pane/side-question", 410, "This side conversation was closed.", "side_question_gone"));

  expect(page.container.querySelector('[role="alert"]')?.textContent).toBe("This side conversation was closed. Ask again with /btw.");
  expect(page.container.querySelector(".side-question-reply")).toBeNull();
});

it("hides the reply line once a card holds as many questions as it takes", async () => {
  let asked = 0;
  await page.render(<SideQuestions paneId={pane} onAddToMessage={() => {}} />);
  await act(async () => {
    sideQuestions.ask(key(), "question 1", async () => { asked++; return { answer: "answer", via: "fork", thread: "t3" }; }, () => {});
  });
  for (let index = 2; index <= MAX_EXCHANGES; index++) {
    await act(async () => { sideQuestions.follow(key(), sideQuestions.read(key())[0]!.id, `question ${index}`); });
  }
  expect(asked).toBe(MAX_EXCHANGES);
  expect(page.container.querySelector(".side-question-reply")).toBeNull();
});

it("opens mobile More actions in a Base UI menu and closes immediately when its pane hides", async () => {
  Object.defineProperty(page.window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes("max-width: 640px"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  const asked = deferred();
  const added: string[] = [];
  await page.render(
    <PaneShownContext.Provider value={true}>
      <SideQuestions paneId={pane} onAddToMessage={(quoted) => added.push(quoted)} />
    </PaneShownContext.Provider>,
  );
  await act(async () => { sideQuestions.ask(key(), "mobile question?", asked.ask, () => {}); });
  await asked.answer({ answer: "Mobile answer.", via: "fork" });

  await click("More actions");
  const item = document.querySelector<HTMLButtonElement>('[role="menuitem"]');
  expect(item?.textContent).toBe("Add to message");

  await page.render(
    <PaneShownContext.Provider value={false}>
      <SideQuestions paneId={pane} onAddToMessage={(quoted) => added.push(quoted)} />
    </PaneShownContext.Provider>,
  );
  expect(document.querySelector('[role="menuitem"]')).toBeNull();

  await page.render(
    <PaneShownContext.Provider value={true}>
      <SideQuestions paneId={pane} onAddToMessage={(quoted) => added.push(quoted)} />
    </PaneShownContext.Provider>,
  );
  await click("More actions");
  const addItem = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
  await act(async () => { addItem.click(); });
  expect(added).toEqual(["> /btw mobile question?\n> Mobile answer."]);
  expect(document.querySelector('[role="menuitem"]')).toBeNull();
});

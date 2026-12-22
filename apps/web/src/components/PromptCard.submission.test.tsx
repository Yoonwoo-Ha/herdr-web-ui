import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, reactProps, type Page } from "../lib/page.fixture.ts";

import type { InteractivePrompt, PromptAnswer } from "../../../../packages/protocol/protocol.ts";
import { ApiError } from "@ovis/sdk/host";
import * as machineContext from "../lib/machineContext.tsx";
import * as settingsModule from "../lib/settings.ts";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import { PromptCard, type PromptCardProps } from "./PromptCard.tsx";

let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(async () => { await page.close(); });

describe("a pending answer sends once, keeps its place, and offers Retry on failure (IS-056)", () => {
  const approval: InteractivePrompt = {
    id: "demo-approval", agent: "codex", kind: "approval", title: "Allow command?", question: "Allow command?",
    body: "git push origin feat/export-guard",
    options: [
      { label: "Yes", description: null },
      { label: "Yes, and don't ask again for git push", description: null },
      { label: "No, and tell Codex what to do differently", description: null },
    ],
    multi_select: false, custom_option_index: null,
  };

  it("sends one request for ten rapid clicks, keeps the status line in the header without adding a row at rest, and retries after a 500", async () => {
    const sent: PromptAnswer[] = [];
    let settle: ((error?: unknown) => void) | null = null;
    const answerSpy = spyOn(machineContext, "useMachineApi").mockReturnValue({
      answerPanePrompt: (answer: PromptAnswer) => {
        sent.push(answer);
        return new Promise<void>((resolve, reject) => {
          settle = (error) => { if (error !== undefined) reject(error); else resolve(); };
        });
      },
    } as ReturnType<typeof machineContext.useMachineApi>);
    const settingsSpy = spyOn(settingsModule, "useSettings").mockReturnValue({
      settings: DEFAULT_SETTINGS,
      resolvedLanguage: "en",
    } as ReturnType<typeof settingsModule.useSettings>);
    const answered: boolean[] = [];
    try {
      await page.render(createElement(PromptCard, {
          paneId: "w1D:p1", prompt: approval, onPromptChanged: () => {}, onAnswered: (toBox) => { answered.push(toBox); },
        }));
      const options = () => [...page.container.querySelectorAll<HTMLButtonElement>('button[class^="prompt-card-option"]')];
      const status = () => page.one('header.prompt-card-header [role="status"]');
      expect(status().classList.contains("prompt-card-status")).toBe(true);
      expect(status().classList.contains("is-empty")).toBe(true);
      expect(options().map((opt) => opt.disabled)).toEqual([false, false, false]);

      const first = options()[0]!;
      await act(async () => {
        for (let i = 0; i < 10; i++) first.click();
      });
      expect(sent).toEqual([{ pane_id: "w1D:p1", prompt_id: "demo-approval", option_index: 0 }]);
      expect(options().map((opt) => opt.disabled)).toEqual([true, true, true]);
      expect(status().classList.contains("prompt-card-status")).toBe(true);
      expect(status().classList.contains("is-empty")).toBe(false);
      expect(status().textContent).toContain("Sending your answer…");

      await act(async () => { settle!(new ApiError("herdr said no", 500, "internal_error", "internal_error")); });
      expect(options().map((opt) => opt.disabled)).toEqual([false, false, false]);
      const retry = page.one("button.prompt-card-retry");
      expect(retry.textContent).toBe("Retry");

      await act(async () => { retry.click(); });
      expect(sent).toEqual([
        { pane_id: "w1D:p1", prompt_id: "demo-approval", option_index: 0 },
        { pane_id: "w1D:p1", prompt_id: "demo-approval", option_index: 0 },
      ]);
      await act(async () => { settle!(); });
      expect(answered).toHaveLength(1);
    } finally {
      await page.render(null);
      settingsSpy.mockRestore();
      answerSpy.mockRestore();
    }
  });

  it("after a failed typed answer is edited, never sends the old text: Retry goes and Send takes what the field shows", async () => {
    const freeForm: InteractivePrompt = {
      id: "demo-free", agent: "claude", kind: "question", title: "Which name?", question: "Which name?", body: null,
      options: [{ label: "Type something", description: null }],
      multi_select: false, custom_option_index: 0,
    };
    const sent: PromptAnswer[] = [];
    let settle: ((error?: unknown) => void) | null = null;
    const answerSpy = spyOn(machineContext, "useMachineApi").mockReturnValue({
      answerPanePrompt: (answer: PromptAnswer) => {
        sent.push(answer);
        return new Promise<void>((resolve, reject) => {
          settle = (error) => { if (error !== undefined) reject(error); else resolve(); };
        });
      },
    } as ReturnType<typeof machineContext.useMachineApi>);
    const settingsSpy = spyOn(settingsModule, "useSettings").mockReturnValue({
      settings: DEFAULT_SETTINGS,
      resolvedLanguage: "en",
    } as ReturnType<typeof settingsModule.useSettings>);
    try {
      await page.render(createElement(PromptCard, { paneId: "w1D:p1", prompt: freeForm, onPromptChanged: () => {}, onAnswered: () => {} }));
      const field = () => page.one<HTMLInputElement>("input");
      const type = (value: string) => page.type(field(), value);
      const send = () => {
        const buttons = [...page.container.querySelectorAll("button")].filter((node) => node.textContent?.trim() === "Send");
        if (buttons.length !== 1) throw new Error("Expected one Send button");
        return buttons[0]!;
      };
      const retries = () => page.container.querySelectorAll<HTMLButtonElement>("button.prompt-card-retry");

      await type("first");
      await act(async () => { send().click(); });
      await act(async () => { settle!(new ApiError("herdr said no", 500, "internal_error", "internal_error")); });
      expect(retries()).toHaveLength(1);

      await type("second");
      for (const retry of retries()) await act(async () => { retry.click(); });
      expect(sent.map((answer) => answer.custom_text)).toEqual(["first"]);
      expect(page.container.querySelectorAll('[role="alert"]')).toHaveLength(1);

      await act(async () => { send().click(); });
      expect(sent.map((answer) => answer.custom_text)).toEqual(["first", "second"]);
      await act(async () => { settle!(); });
    } finally {
      await page.render(null);
      settingsSpy.mockRestore();
      answerSpy.mockRestore();
    }
  });
});

async function withFailingCard(prompt: InteractivePrompt, run: (card: { sent: PromptAnswer[]; root: () => HTMLElement; settle: (error?: unknown) => Promise<void>; update: (next: Partial<PromptCardProps>) => Promise<void> }) => Promise<void>, props: Partial<PromptCardProps> = {}): Promise<void> {
  const sent: PromptAnswer[] = [];
  let pending: ((error?: unknown) => void) | null = null;
  const answerSpy = spyOn(machineContext, "useMachineApi").mockReturnValue({
    answerPanePrompt: (answer: PromptAnswer) => {
      sent.push(answer);
      return new Promise<void>((resolve, reject) => { pending = (error) => { if (error !== undefined) reject(error); else resolve(); }; });
    },
  } as ReturnType<typeof machineContext.useMachineApi>);
  const settingsSpy = spyOn(settingsModule, "useSettings").mockReturnValue({
    settings: DEFAULT_SETTINGS,
    resolvedLanguage: "en",
  } as ReturnType<typeof settingsModule.useSettings>);
  try {
    await page.render(createElement(PromptCard, { paneId: "w1D:p1", prompt, onPromptChanged: () => {}, onAnswered: () => {}, ...props }));
    const update = (next: Partial<PromptCardProps>) => page.render(createElement(PromptCard, { paneId: "w1D:p1", prompt, onPromptChanged: () => {}, onAnswered: () => {}, ...props, ...next }));
    await run({ sent, root: () => page.container, settle: (error) => act(async () => { pending!(error); }), update });
  } finally {
    await page.render(null);
    settingsSpy.mockRestore();
    answerSpy.mockRestore();
  }
}

describe("an answer refused after its text was typed into the agent (answer_typed)", () => {
  const prompt: InteractivePrompt = { id: "async", agent: "codex", kind: "question", title: "Question", question: "Any note?", body: null,
    options: [{ label: "Type something", description: null }], multi_select: false, custom_option_index: 0 };
  const shortWords = "The answer could not be confirmed as sent.";
  const typedWords = "The answer could not be confirmed as sent. A draft may be left in the agent's input: check it before you send anything next.";
  const changedWords = "The question on screen changed; check it and answer again.";
  const refusal = (answerTyped: boolean, status = 409, code = "prompt_changed") => new ApiError("/api/pane/prompt/answer", status, "changed", code, null, false, answerTyped);
  const sendTyped = async (root: () => HTMLElement) => {
    await page.type(page.one<HTMLInputElement>("input"), "my own words");
    const send = [...root().querySelectorAll("button")].filter((node) => node.textContent?.trim() === "Send");
    expect(send).toHaveLength(1);
    await act(async () => { send[0]!.click(); });
  };

  for (const answerTyped of [true, false]) it(`says so and tells the pane ${answerTyped ? "once typed" : "never before typing"}, sending nothing more`, async () => {
    const told: number[] = [];
    let kept = "";
    await withFailingCard(prompt, async ({ sent, root, settle, update }) => {
      await update({ onAnswerMayRemain: () => told.push(1), onTextChange: (text) => { kept = text; } });
      await sendTyped(root);
      await settle(refusal(answerTyped));
      expect(sent).toHaveLength(1);
      expect(told).toHaveLength(answerTyped ? 1 : 0);
      expect(kept).toBe("my own words");
      // the pane's notice says what to check: the card says only that the answer is unconfirmed, the long words once
      const text = root().textContent ?? "";
      expect(text.includes(shortWords)).toBe(answerTyped);
      expect(text.includes(typedWords)).toBe(false);
      expect(text.includes(changedWords)).toBe(!answerTyped);
    });
  });

  it("keeps the whole warning on a card that has no notice to show it", async () => {
    await withFailingCard(prompt, async ({ root, settle }) => {
      await sendTyped(root);
      await settle(refusal(true));
      expect(root().textContent).toContain(typedWords);
    });
  });

  it("reads answer_typed only on a 409 prompt_changed: a 400 invalid_answer carrying it warns of nothing typed", async () => {
    const told: number[] = [];
    await withFailingCard(prompt, async ({ root, settle, update }) => {
      await update({ onAnswerMayRemain: () => told.push(1) });
      await sendTyped(root);
      await settle(refusal(true, 400, "invalid_answer"));
      expect(told).toEqual([]);
      expect(root().textContent).toContain(changedWords);
      expect(root().textContent).not.toContain(shortWords);
    });
  });

  it("tells the pane the answer was sent from, though the card was given another one before the refusal came", async () => {
    const sentFrom: string[] = [];
    await withFailingCard(prompt, async ({ root, settle, update }) => {
      await update({ onAnswerMayRemain: () => sentFrom.push("m1:p1") });
      await page.type(page.one<HTMLInputElement>("input"), "my own words");
      await act(async () => { [...root().querySelectorAll("button")].find((node) => node.textContent?.trim() === "Send")!.click(); });
      await update({ onAnswerMayRemain: () => sentFrom.push("m2:p1") });
      await settle(refusal(true));
      expect(sentFrom).toEqual(["m1:p1"]);
    });
  });
});

describe("a Codex queued question's answer of several lines", () => {
  const queued: InteractivePrompt = { id: "queued", agent: "codex", kind: "question", title: "Question", question: "Which tone?", body: null,
    options: [{ label: "warm", description: null }, { label: "cool", description: null }], multi_select: false, custom_option_index: 2, queued: "open" };
  const key = (field: HTMLElement, { keyCode, key, shiftKey = false, isComposing = false }: { key: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number }) => act(async () => {
    const event = new page.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, shiftKey, isComposing });
    if (keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: keyCode });
    field.dispatchEvent(event as unknown as Event);
  });

  it("keeps a line break typed with Shift+Enter or pasted, sends on Enter alone, and never on an IME's Enter", async () => {
    await withFailingCard(queued, async ({ sent, root }) => {
      const field = root().querySelector<HTMLTextAreaElement>(".prompt-card-custom textarea");
      expect(field).not.toBeNull();
      await page.type(field!, "line one\nline two");
      await key(field!, { key: "Enter", shiftKey: true });
      await key(field!, { key: "Enter", isComposing: true });
      await key(field!, { key: "Enter", keyCode: 229 });
      expect(sent).toEqual([]);
      await key(field!, { key: "Enter" });
      expect(sent).toEqual([{ pane_id: "w1D:p1", prompt_id: "queued", custom_text: "line one\nline two" }]);
    });
  });

  it("leaves every other card's answer one line", async () => {
    const { queued: _, ...dialog } = queued;
    const claude: InteractivePrompt = { ...dialog, id: "claude", agent: "claude" };
    const codexDialog: InteractivePrompt = { ...dialog, id: "codex-dialog" };
    for (const prompt of [claude, codexDialog]) await withFailingCard(prompt, async ({ root }) => {
      expect(root().querySelector(".prompt-card-custom textarea"), prompt.id).toBeNull();
      expect(root().querySelector(".prompt-card-custom input"), prompt.id).not.toBeNull();
    });
  });

  it("says an answer it cannot take as written is to be changed or answered in the terminal, not that the question changed", async () => {
    await withFailingCard(queued, async ({ root, settle }) => {
      const field = root().querySelector<HTMLTextAreaElement>(".prompt-card-custom textarea")!;
      await page.type(field, "x");
      await key(field, { key: "Enter" });
      await settle(new ApiError("/api/pane/prompt/answer", 400, "A line of the answer is wider than Codex's field", "invalid_answer"));
      expect(root().textContent).toContain("This answer cannot be sent from here as written. Change it, or answer in the terminal.");
      expect(root().textContent).toContain("A line of the answer is wider than Codex's field");
      expect(root().textContent).not.toContain("The question on screen changed");
    });
  });
});

describe("a failed answer's Retry never sends a selection the user has since changed", () => {
  const buttonWith = (root: HTMLElement, className: string) => root.querySelectorAll<HTMLButtonElement>(`button.${className}`);
  const checkboxes = (root: HTMLElement) => root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  const options = [{ label: "A", description: null }, { label: "B", description: null }, { label: "C", description: null }];

  it("Claude-style multi-select: A submitted and failed, then switched to B, sends B", async () => {
    const prompt: InteractivePrompt = { id: "multi", agent: "claude", kind: "question", title: "Pick", question: "Pick", body: null, options, multi_select: true, custom_option_index: null };
    await withFailingCard(prompt, async ({ sent, root, settle }) => {
      await act(async () => { checkboxes(root())[0]!.click(); });
      await act(async () => { buttonWith(root(), "prompt-card-submit")[0]!.click(); });
      await settle(new ApiError("herdr said no", 500, "internal_error", "internal_error"));
      expect(buttonWith(root(), "prompt-card-retry")).toHaveLength(1);

      await act(async () => { checkboxes(root())[0]!.click(); });
      await act(async () => { checkboxes(root())[1]!.click(); });
      for (const retry of buttonWith(root(), "prompt-card-retry")) await act(async () => { retry.click(); });
      await act(async () => { buttonWith(root(), "prompt-card-submit")[0]!.click(); });
      expect(sent.map((answer) => answer.option_indices)).toEqual([[0], [1]]);
      await settle();
    });
  });

  it("pi-ask multi-select: a failed Next with A, then switched to B, carries B", async () => {
    const prompt: InteractivePrompt = {
      id: "pi-multi", agent: "pi", kind: "question", title: "Pick", question: "Pick", body: null, options, multi_select: true, custom_option_index: null,
      checks_with_text: true, drafts_saved: true, can_step_next: true,
    };
    await withFailingCard(prompt, async ({ sent, root, settle }) => {
      await act(async () => { checkboxes(root())[0]!.click(); });
      await act(async () => { buttonWith(root(), "prompt-card-next")[0]!.click(); });
      await settle(new ApiError("herdr said no", 500, "internal_error", "internal_error"));
      expect(buttonWith(root(), "prompt-card-retry")).toHaveLength(1);

      await act(async () => { checkboxes(root())[0]!.click(); });
      await act(async () => { checkboxes(root())[1]!.click(); });
      for (const retry of buttonWith(root(), "prompt-card-retry")) await act(async () => { retry.click(); });
      await act(async () => { buttonWith(root(), "prompt-card-next")[0]!.click(); });
      expect(sent.map((answer) => [answer.step_next, answer.draft?.option_indices])).toEqual([[true, [0]], [true, [1]]]);
      await settle();
    });
  });
});

describe("a device that may only watch sees the card's answers as unavailable and sends none", () => {
  const REASON = "This device can only watch.";
  const prompts: InteractivePrompt[] = [
    {
      id: "watch-approval", agent: "codex", kind: "approval", title: "Allow command?", question: "Allow command?", body: "git push origin feat/export-guard",
      options: [{ label: "Yes", description: null }, { label: "No, and tell Codex what to do differently", description: null }],
      multi_select: false, custom_option_index: null,
    },
    {
      id: "watch-form", agent: "pi", kind: "question", title: "Pick", question: "Pick", body: null,
      options: [{ label: "A", description: null }, { label: "B", description: null }, { label: "Type something", description: null }],
      multi_select: true, custom_option_index: 2, checks_with_text: true, can_step_next: true, optional: true,
    },
  ];

  it.each(prompts.map((prompt) => [prompt.id, prompt] as const))("%s", async (_id, prompt) => {
    await withFailingCard(prompt, async ({ sent, root }) => {
      const controls = [...root().querySelectorAll<HTMLButtonElement | HTMLInputElement>("button:not(.prompt-card-fold), input:not(.prompt-card-fold)")];
      expect(controls.length).toBeGreaterThan(1);
      expect(controls.filter((node) => !node.disabled).map((node) => node.className)).toEqual([]);
      const reason = page.one("p.prompt-card-hint[id]");
      expect(reason.textContent === REASON && reason.id).toBeTruthy();
      const answers = controls.filter((node) => node.tagName === "BUTTON");
      expect(answers.map((node) => node.title)).toEqual(answers.map(() => REASON));
      expect(answers.filter((node) => !String(node.getAttribute("aria-describedby")).split(" ").includes(reason.id))).toEqual([]);
      // folding the card is the device's own and stays
      expect(page.one<HTMLButtonElement>(".prompt-card-fold").disabled).toBe(false);
      // Even dispatching a click event on the disabled buttons sends nothing.
      for (const button of answers) await act(async () => {
        button.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as MouseEvent);
      });
      expect(sent).toEqual([]);
      // React drops those clicks before the handler runs; exercise its guard separately.
      for (const button of answers) await act(async () => {
        const { onClick } = reactProps(button);
        if (typeof onClick !== "function") throw new TypeError("Missing answer handler");
        onClick({ nativeEvent: new page.window.MouseEvent("click"), currentTarget: button });
      });
      expect(sent).toEqual([]);
    }, { watching: true });
  });

  it("takes the device's permission as it is now: answers come back when it may drive again, and go when it may only watch", async () => {
    await withFailingCard(prompts[0]!, async ({ sent, root, update }) => {
      const option = () => root().querySelectorAll<HTMLButtonElement>('button[class^="prompt-card-option"]')[0]!;
      const reasons = () => [...root().querySelectorAll("p")].filter((node) => node.textContent === REASON);
      expect([option().disabled, reasons().length]).toEqual([true, 1]);
      await update({ watching: false });
      expect([option().disabled, option().getAttribute("title"), reasons().length]).toEqual([false, null, 0]);
      await update({ watching: true });
      expect([option().disabled, reasons().length]).toEqual([true, 1]);
      await update({ watching: false });
      await act(async () => { option().click(); });
      expect(sent.map((answer) => answer.option_index)).toEqual([0]);
    }, { watching: true });
  });
});

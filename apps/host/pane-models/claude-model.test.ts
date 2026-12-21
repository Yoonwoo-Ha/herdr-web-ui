import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { parseConversationMetadata } from "../panes/conversation-metadata.ts";
import { ConversationReadPending } from "../agents/common/conversation-shared.ts";
import { claudeChoices, claudeModelControl, claudeModelList, type ClaudeModelSources } from "./claude-model.ts";
import { initializeModels } from "../agents/claude/claude-models.ts";
import { ModelChangeFailed, ModelChangeUnconfirmed } from "../agents/common/model-control.ts";

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
// Claude Code 2.1.330's answer to `initialize`, and its transcript as recorded: /model sonnet, /effort high, /model
// nosuchmodel (refused: "model not changed"), /model haiku, /effort max, one prompt answered by Haiku, then
// /model claude-sonnet-5-5 (a model by its id, as the picker types it)
const LISTED = initializeModels(JSON.stringify(JSON.parse(fixture("claude-initialize-2.1.330.json"))))!;
const RECORDED = fixture("claude-model-2.1.330.jsonl").trim().split("\n");
const ANSWERS = RECORDED.flatMap((line, index) => line.includes("<local-command-stdout>") ? [index] : []);

/** Claude in a pane as recorded: each line typed into it is answered with the next answer it wrote, and the transcript then reads up to it. */
function recordedClaude(overrides: Partial<ClaudeModelSources> = {}) {
  const typed: string[] = [];
  let shown = 0;
  const sources: ClaudeModelSources = {
    offered: async () => LISTED,
    reported: async () => {
      const metadata = parseConversationMetadata(RECORDED.slice(0, shown).join("\n"), "claude-transcript", { model: "claude-haiku-5-5", reasoning_effort: null });
      return { model: metadata.model, effort: metadata.reasoning_effort };
    },
    type: async (text) => { shown = ANSWERS[typed.length]! + 1; typed.push(text); return null; },
    confirmMs: 0,
    ...overrides,
  };
  return { control: claudeModelControl(sources), typed };
}

it("offers Claude's own list by the ids its transcript reports, and leaves out its default", () => {
  expect(LISTED.map((model) => model.value)).toEqual(["default", "opus", "fable", "sonnet", "haiku"]);
  expect([...claudeChoices(LISTED).values()]).toEqual([
    { choice: { id: "claude-opus-5-5", label: "Opus 5.5" }, levels: ["low", "medium", "high", "xhigh", "max"] },
    { choice: { id: "claude-fable-5-2", label: "Fable 5.2" }, levels: ["low", "medium", "high", "xhigh", "max"] },
    { choice: { id: "claude-sonnet-5-5", label: "Sonnet 5.5" }, levels: ["low", "medium", "high", "xhigh", "max"] },
    { choice: { id: "claude-haiku-5-5", label: "Haiku 5.5" }, levels: ["low", "medium", "high", "xhigh", "max"] },
  ]);
  expect(initializeModels('{"type":"system"}\nnot json\n')).toBeNull();
});

it("leaves out a field of Claude's answer that is not of the shape read, and a model without a value", () => {
  const odd = { type: "control_response", response: { response: { models: [
    { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: 42, description: null, supportedEffortLevels: "high" },
    { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5", supportedEffortLevels: ["low", 7] },
    { resolvedModel: "claude-opus-5-5" }, null,
  ] } } };
  expect([...claudeChoices(initializeModels(JSON.stringify(odd))!).values()]).toEqual([
    { choice: { id: "claude-sonnet-5-5", label: "claude-sonnet-5-5" }, levels: [] },
    { choice: { id: "claude-haiku-5-5", label: "Haiku 5.5" }, levels: ["low"] },
  ]);
});

it("types Claude's own /model and /effort, and takes a change only once Claude wrote it back (Claude Code 2.1.330)", async () => {
  const { control, typed } = recordedClaude();
  expect(await control.read()).toEqual({
    via: "claude",
    models: [{ id: "claude-opus-5-5", label: "Opus 5.5" }, { id: "claude-fable-5-2", label: "Fable 5.2" }, { id: "claude-sonnet-5-5", label: "Sonnet 5.5" }, { id: "claude-haiku-5-5", label: "Haiku 5.5" }],
    efforts: ["low", "medium", "high", "xhigh", "max"].map((level) => ({ id: level, label: level })),
    current: { model: "claude-haiku-5-5", effort: null },
  });
  await control.change({ model: "claude-sonnet-5-5" });
  await control.change({ effort: "high" });
  expect((await control.read())?.current).toEqual({ model: "claude-sonnet-5-5", effort: "high" });
  // Claude answered "model not changed": the transcript keeps the model it had, so the change is not confirmed
  expect(await control.change({ model: "claude-fable-5-2" }).catch((error: unknown) => error))
    .toEqual(new ModelChangeUnconfirmed("Claude Code did not confirm the change; check its terminal"));
  expect((await control.read())?.current).toEqual({ model: "claude-sonnet-5-5", effort: "high" });
  await control.change({ model: "claude-haiku-5-5" });
  await control.change({ effort: "max" });
  expect((await control.read())?.current).toEqual({ model: "claude-haiku-5-5", effort: "max" });
  expect(typed).toEqual(["/model claude-sonnet-5-5", "/effort high", "/model claude-fable-5-2", "/model claude-haiku-5-5", "/effort max"]);
  // the recorded answer to a model typed by its id is the same as to its alias
  await control.change({ model: "claude-sonnet-5-5" });
  expect(typed.at(-1)).toBe("/model claude-sonnet-5-5");
});

it("confirms a model even if switching to it leaves no more choices", async () => {
  let current = "outside-scope";
  const { control } = recordedClaude({
    offered: async () => [{ value: "only", resolvedModel: "only" }],
    reported: async () => ({ model: current, effort: null }),
    type: async (line) => { if (line === "/model only") current = "only"; return null; },
  });
  expect((await control.read())?.models).toEqual([{ id: "only", label: "only" }]);
  await control.change({ model: "only" });
  expect((await control.read())?.current.model).toBe("only");
  expect(await control.read()).toBeNull();
});

it("types nothing for what Claude reports already: a value that stood before the command cannot confirm it", async () => {
  const { control, typed } = recordedClaude();
  await control.change({ model: "claude-haiku-5-5" });
  await control.change({ model: "claude-sonnet-5-5" });
  await control.change({ model: "claude-sonnet-5-5" });
  expect(typed).toEqual(["/model claude-sonnet-5-5"]);
});

it("answers the confirmation for the picked model and waits for Claude to report the change", async () => {
  const before = { model: "claude-haiku-5-5", effort: null };
  let reported = before;
  const { control } = recordedClaude({
    reported: async () => reported,
    confirm: async (label) => {
      if (label !== "Sonnet 5.5") return null;
      reported = { ...before, model: "claude-sonnet-5-5" };
      return { card: "switch-1", answered: true };
    },
  });
  await control.change({ model: "claude-sonnet-5-5" });
  expect((await control.read())?.current.model).toBe("claude-sonnet-5-5");
});

it("answers its confirmation again where the card changed under the first answer, and only that card", async () => {
  const before = { model: "claude-haiku-5-5", effort: null };
  let reported = before;
  const asked: (string | null)[] = [];
  const { control } = recordedClaude({
    confirmMs: 2_000,
    reported: async () => reported,
    confirm: async (_label, card) => {
      asked.push(card);
      // a redraw under the queued reread refuses the first answer before any key
      if (asked.length === 1) return { card: "switch-1", answered: false };
      reported = { ...before, model: "claude-sonnet-5-5" };
      return { card: "switch-1", answered: true };
    },
  });
  await control.change({ model: "claude-sonnet-5-5" });
  expect(asked).toEqual([null, "switch-1"]);
});

it("leaves a confirmation that shows after the one it saw went unanswered to the person", async () => {
  const asked: (string | null)[] = [];
  const { control } = recordedClaude({
    confirmMs: 1_000,
    reported: async () => ({ model: "claude-haiku-5-5", effort: null }),
    confirm: async (_label, card) => {
      asked.push(card);
      // seen, then gone without this pick's answer (the person pressed No): a later dialog is their own /model
      return asked.length === 1 ? { card: "switch-1", answered: false } : null;
    },
  });
  expect(await control.change({ model: "claude-sonnet-5-5" }).catch((error: unknown) => error))
    .toEqual(new ModelChangeUnconfirmed("Claude Code did not confirm the change; check its terminal"));
  expect(asked).toEqual([null, "switch-1"]);
});

it("says Claude still asks only while the dialog it last saw stays open, unanswered", async () => {
  const { control } = recordedClaude({
    confirmMs: 600,
    reported: async () => ({ model: "claude-haiku-5-5", effort: null }),
    // every answer refused as the card redrew: the dialog is still up
    confirm: async () => ({ card: "switch-1", answered: false }),
  });
  expect(await control.change({ model: "claude-sonnet-5-5" }).catch((error: unknown) => error))
    .toEqual(new ModelChangeUnconfirmed("Claude Code asks you to confirm the model switch in its terminal"));
});

it("types nothing without a read of what Claude runs before it, and waits out a later read that is not ready", async () => {
  const unread = recordedClaude({ reported: async () => { throw new Error("not ready"); } });
  expect(await unread.control.change({ model: "claude-sonnet-5-5" }).catch((error: unknown) => error))
    .toEqual(new ModelChangeFailed("Claude Code's conversation could not be read: pick again in a moment"));
  expect(unread.typed).toEqual([]);
  const reads = [{ model: "claude-haiku-5-5", effort: null }, null, { model: "claude-sonnet-5-5", effort: null }];
  const { control, typed } = recordedClaude({ confirmMs: 1_000, reported: async () => { const next = reads.shift(); if (next === null) throw new Error("not ready"); return next!; } });
  await control.change({ model: "claude-sonnet-5-5" });
  expect([typed, reads]).toEqual([["/model claude-sonnet-5-5"], []]);
});

it("leaves the pick to Claude's terminal where Claude listed nothing, and lists without a model in force while its transcript is not read yet", async () => {
  expect(await recordedClaude({ offered: async () => null }).control.read()).toBeNull();
  const unread = await recordedClaude({ reported: async () => { throw new ConversationReadPending(); } }).control.read();
  expect([unread?.models.length, unread?.efforts, unread?.current]).toEqual([4, [], { model: null, effort: null }]);
  // a change Claude confirmed stands in the read right after it, though the transcript is not read again then
  const reads: ({ model: string; effort: null } | null)[] = [{ model: "claude-haiku-5-5", effort: null }, { model: "claude-sonnet-5-5", effort: null }, null];
  const { control } = recordedClaude({ reported: async () => { const next = reads.shift(); if (!next) throw new ConversationReadPending(); return next; } });
  await control.change({ model: "claude-sonnet-5-5" });
  expect((await control.read())?.current).toEqual({ model: "claude-sonnet-5-5", effort: null });
});

it("says why nothing was typed where the pane is not at rest at an empty prompt, and types nothing it does not list", async () => {
  const { control, typed } = recordedClaude({ type: async () => ({ code: "busy", message: "The agent is not at its prompt." }) });
  expect(await control.change({ model: "claude-sonnet-5-5" }).catch((error: unknown) => error)).toEqual(new ModelChangeFailed("Claude Code is busy: pick again once it is at its prompt"));
  expect(await control.change({ model: "claude-opus-4-8" }).catch((error: unknown) => error)).toEqual(new ModelChangeFailed("Claude Code does not offer that model now"));
  expect(typed).toEqual([]);
});

it("asks Claude for its list once a while, and again sooner after it gave none", async () => {
  let asks = 0;
  const answer: { now: typeof LISTED | null } = { now: null };
  const ask = async () => { asks += 1; return answer.now; };
  const at = 1e12;
  expect(await claudeModelList(at, ask)).toBeNull();
  expect(await claudeModelList(at + 1_000, ask)).toBeNull();
  answer.now = LISTED;
  expect(await claudeModelList(at + 31_000, ask)).toBe(LISTED);
  expect(await claudeModelList(at + 9 * 60_000, ask)).toBe(LISTED);
  expect(asks).toBe(2);
  expect(await claudeModelList(at + 42 * 60_000, ask)).toBe(LISTED);
  expect(asks).toBe(3);
  answer.now = null;
  expect(await claudeModelList(at, ask)).toBeNull();
  expect(asks).toBe(4);
});

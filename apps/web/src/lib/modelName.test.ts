import { expect, it } from "bun:test";
import type { PaneModelState } from "../../../../packages/protocol/pane-model.ts";
import { modelMakerMark, modelOptions, modelOptionText, pillModel, reportedModelName } from "./modelName.ts";

it("uses Antigravity for Gemini models independently of the routing prefix", () => {
  expect(["gemini-4-neon", "google/gemini-2.5-pro", "proxy/google/gemini-3-flash", "Gemini 4 Neon"].map(modelMakerMark))
    .toEqual(["agy", "agy", "agy", "agy"]);
  expect(["gemini-proxy/claude-opus-5", "google/gpt-6", "gemini/custom", "geminiverse"].map(modelMakerMark))
    .toEqual(["claude", "codex", null, null]);
});

it("draws a Claude model's row without the maker's word its mark shows, unless two rows would then read the same", () => {
  const names = modelOptions([{ id: "team/claude-opus-4-7", label: "Claude Opus 4.7" }, { id: "team/claude-sonnet-4-5", label: "Claude Sonnet 4.5" }, { id: "other/claude-sonnet-4-5", label: "Sonnet 4.5" },
    { id: "gpt-6-sol", label: "GPT-6-Sol" }, { id: "claude-x", label: "Claude" }], "menu");
  expect(names.map((option) => option.name)).toEqual(["Opus 4.7", "Claude Sonnet 4.5", "Sonnet 4.5", "GPT-6-Sol", "Claude"]);
});

it.each([
  ["by the name known for its id", "claude-opus-5-5", "Opus 5.5"],
  ["by the name the agent lists it by, where the agent spells it with its provider and no name is known for the id", "axwith/gpt-6.1-terra", "GPT-6.1 Terra (axwith)"],
  ["by its id as received, where the agent lists no such model", "other/model", "other/model"],
  ["by its id as received, where two providers' models end in that id", "shared-9", "shared-9"],
] as const)("the pill names a model the conversation reports %s", (_name, id, name) => {
  const offered = [{ id: "team/claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "teamproxy/axwith/gpt-6.1-terra", label: "GPT-6.1 Terra (axwith)" }, { id: "one/shared-9", label: "Shared 9 (one)" }, { id: "two/shared-9", label: "Shared 9 (two)" }];
  expect(reportedModelName(id, offered).text).toBe(name);
});

it("keeps provider IDs distinct even when names collide, and names raw canonical IDs", () => {
  const rows = modelOptions([
    { id: "one/m", label: "Twin" }, { id: "two/m", label: "Twin" }, { id: "one/m", label: "again" },
    { id: "gpt-6", label: "gpt-6" }, { id: "custom/model", label: "custom/model" },
  ]);
  expect(rows.map(modelOptionText)).toEqual(["Twin · one", "Twin · two", "GPT-6", "custom/model"]);
  expect(modelOptions([{ id: "same/a", label: "Twin" }, { id: "same/b", label: "Twin" }]).map(modelOptionText))
    .toEqual(["Twin · same/a", "Twin · same/b"]);
  expect(rows.map(({ id }) => id)).toEqual(["one/m", "two/m", "gpt-6", "custom/model"]);
  expect(reportedModelName("gpt-6", rows)).toEqual({ text: "GPT-6", named: true });
});

it("identifies the selected provider on the pill only when the live model agrees with the transcript", () => {
  const models = [{ id: "one/twin", label: "Twin" }, { id: "two/twin", label: "Twin" }];
  const state: PaneModelState = { via: "pi", models, efforts: [], current: { model: "two/twin", effort: null } };
  expect(pillModel("twin", state)).toEqual({ id: "two/twin", text: "Twin · two", named: true });
  expect(pillModel("other", state)).toEqual({ id: "other", text: "other", named: false });
  expect(pillModel("twin", { ...state, current: { model: null, effort: null } }).text).toBe("twin");
});

import { expect, it } from "bun:test";
import { launchArgsFault } from "../../../../packages/protocol/launch-rules.ts";
import { SUPPORTED_AGENT_KINDS } from "../../../../packages/protocol/supported-agents.ts";
import { launchArgs, launchCapabilities, launchDefaults, withLaunchDefaults } from "./agentLaunchMode.ts";
import { launchCatalog } from "./launchModels.ts";
import { modelOptionText } from "./modelName.ts";

const empty = { claudeLaunchModel: "", claudeLaunchEffort: "", codexLaunchModel: "", codexLaunchEffort: "", agentModels: {} };
const modes = { claudeLaunchMode: "default", codexLaunchMode: "default", agentPermissions: {} } as const;
const level = (id: string) => ({ id, label: id });

it("filters invalid launch IDs, keeps provider paths and intersects model efforts with the CLI", () => {
  const { options, effortsFor } = launchCatalog("codex", { models: [
    { id: "one/org/model", label: "Twin", efforts: [level("max"), { ...level("low"), default: true }, level("unknown")] },
    { id: "two/org/model", label: "Twin" }, { id: "two/org/model", label: "Duplicate" },
    { id: "bad option", label: "Bad" }, { id: "--override", label: "Bad" }, { id: "", label: "Bad" },
  ], efforts: [level("high")] });
  expect(options.map(modelOptionText)).toEqual(["Twin · one", "Twin · two"]);
  expect(effortsFor("one/org/model")).toEqual([{ ...level("low"), default: true }, level("max")]);
  expect(effortsFor("two/org/model")).toEqual([level("high")]);
  expect(effortsFor("")).toEqual([level("high")]);
});

it("keeps manual entry and known aliases when discovery offers no launchable model", () => {
  expect(launchCatalog("claude", { models: [{ id: "bad id", label: "Bad" }], efforts: [] }).options.map(({ id }) => id))
    .toEqual(["sonnet", "opus", "haiku"]);
  expect(launchCatalog("claude", null).options.map(modelOptionText)).toEqual(["Sonnet", "Opus", "Haiku"]);
  expect(launchCatalog("pi", null).options).toEqual([]);
  expect(launchCatalog("codex", { models: [{ id: "fixed", label: "Fixed", efforts: [] }], efforts: [level("low")] }).effortsFor("fixed")).toEqual([]);
  expect(launchCatalog("pi", { models: [], efforts: [level("high")] }).effortsFor("")).toEqual([]);
  expect(launchCatalog("codex", null).effortsFor("custom").map(({ id }) => id)).toEqual([...launchCapabilities("codex").efforts]);
});

it.each([...SUPPORTED_AGENT_KINDS])("round-trips %s defaults through its own launch flags and never touches another harness", (kind) => {
  const can = launchCapabilities(kind);
  const model = can.model ? "team/a-model" : "";
  const effort = can.efforts[0] ?? "";
  const args = launchArgs(kind, modes, { model, effort }) ?? [];
  expect(launchArgsFault(kind, args)).toBeNull();
  expect(args.includes("--model")).toBe(can.model);
  if (model) expect(args[args.indexOf("--model") + 1]).toBe(model);
  if (effort && kind !== "codex") expect(args.slice(-2)).toEqual([can.effortFlag ?? "--effort", effort]);
  if (kind === "codex") expect(args.slice(-2)).toEqual(["-c", `model_reasoning_effort=${effort}`]);
  if (!can.model) return; // dsh-tui owns its permanent effort setting, outside Settings → Models.
  const other = kind === "pi" ? "claude" : "pi";
  const settings = { ...empty, ...withLaunchDefaults(empty, other, { model: "keep" }) };
  const first = { ...settings, ...withLaunchDefaults(settings, kind, { effort }) };
  const saved = { ...first, ...withLaunchDefaults(first, kind, { model }) };
  expect(launchDefaults(kind, saved)).toEqual({ model, effort });
  expect(launchDefaults(other, saved)).toEqual({ model: "keep", effort: "" });
  expect({ ...saved, ...withLaunchDefaults(saved, kind, { model: "", effort: "" }) }).toEqual(settings);
});

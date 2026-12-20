import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { readCodexModels } from "../approvals/codex-models.ts";
import { createAgentModelsHandler, LISTED_KEPT_MS, UNLISTED_KEPT_MS } from "../panes/agent-models.ts";
import { cliModelLists } from "./agent-model-cli.ts";

it("uses launch aliases and Claude's versioned names, without persisting a session", () => {
  const { args, parse } = cliModelLists.claude;
  expect(args).toContain("--no-session-persistence");
  const recorded = readFileSync(new URL("../fixtures/claude-initialize-2.1.330.json", import.meta.url), "utf8");
  const models = parse(JSON.stringify(JSON.parse(recorded)));
  expect(models.map(({ id, label }) => [id, label])).toEqual([
    ["opus", "Opus 5.5"], ["fable", "Fable 5.2"], ["sonnet", "Sonnet 5.5"], ["haiku", "Haiku 5.5"],
  ]);
  expect(models[0]?.efforts?.map(({ id }) => id)).toEqual(["low", "medium", "high", "xhigh", "max"]);
});

it("reads all Codex pages once for launch and live controls, ignoring overlaps and hidden models", async () => {
  const calls: unknown[] = [];
  const models = await readCodexModels(async (params) => {
    calls.push(params);
    if (!params["cursor"]) return { data: [{ model: "first" }, { model: "hidden", hidden: true }], nextCursor: "two" };
    return { data: [{ model: "first" }, { model: "second", displayName: "Second", defaultReasoningEffort: "high",
      supportedReasoningEfforts: [{ reasoningEffort: "high" }] }] };
  });
  expect(calls).toEqual([{}, { cursor: "two" }]);
  expect(models).toEqual([
    { id: "first", label: "first", efforts: [] },
    { id: "second", label: "Second", efforts: [{ id: "high", label: "high", default: true }] },
  ]);
});

it("does not present partial or endless model lists", async () => {
  const page = { data: [{ model: "first" }], nextCursor: "more" };
  expect(await readCodexModels(async (params) => params["cursor"] ? null : page)).toBeNull();
  expect(await readCodexModels(async () => page)).toBeNull();
});

it.each([
  ["grok", "Available models:\n  * grok-code (default)\n", "grok-code", "grok-code"],
  ["cmd", "Available models · 1 model\n team/model  200k\nPass the full id, including the provider.", "team/model", "team/model"],
  ["devin", '{"families":[{"models":[{"model_uid":"two","label":"Two"}]}]}', "two", "Two"],
  ["omp", '{"models":[{"selector":"p/m","name":"Model"}]}', "p/m", "Model"],
  ["letta", '[{"handle":"p/m","label":"Model"}]', "p/m", "Model"],
  ["agy", "gemini-4-neon-high\tGemini 4 Neon (High)\n", "gemini-4-neon-high", "Gemini 4 Neon (High)"],
] as const)("reads %s launch IDs without treating labels as launch arguments", (agent, output, id, label) => {
  const { parse } = cliModelLists[agent];
  expect(parse(output)).toEqual([{ id, label }]);
  expect(parse("Please sign in first")).toEqual([]);
});

it.each(["pi", "omo", "prime-agent"] as const)("keeps provider and nested model IDs from the %s table", (agent) => {
  const { parse } = cliModelLists[agent];
  const output = "provider   model   context\nteam    org/large:7b   8k\n\nignored extra text\n";
  expect(parse(output)).toEqual([{ id: "team/org/large:7b", label: "team/org/large:7b" }]);
  expect(parse("No models available")).toEqual([]);
});

it("shares discovery per harness, expires missing results first and lets a user refresh", async () => {
  let now = 0;
  const probes: string[] = [];
  const handler = createAgentModelsHandler(async () => null, async (agent) => {
    probes.push(agent);
    if (agent === "pi" && now === 0) return "signed_out";
    return { models: [{ id: agent, label: agent }], efforts: [] };
  }, () => now);
  const read = (agent: string, again = false) => {
    const url = new URL("http://localhost/api/agents/models");
    url.searchParams.set("agent", agent);
    if (again) url.searchParams.set("again", "1");
    return handler(new Request(url), url);
  };
  const [one, two, missing] = await Promise.all([read("codex"), read("codex"), read("pi")]);
  expect(await one.json()).toEqual(await two.json());
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ error: { code: "agent_signed_out" } });
  expect(probes).toEqual(["codex", "pi"]);
  now = UNLISTED_KEPT_MS;
  expect((await read("pi")).status).toBe(200);
  await read("codex");
  expect(probes).toEqual(["codex", "pi", "pi"]);
  now = LISTED_KEPT_MS;
  await read("codex");
  await read("pi", true);
  expect(probes).toEqual(["codex", "pi", "pi", "codex", "pi"]);
});

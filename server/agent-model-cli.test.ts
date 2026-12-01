import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cliModelList } from "./agent-model-cli.ts";

/** each CLI's own output, recorded from the installed version in an isolated HOME (Claude's answer cut to the fields read) */
const recorded = (name: string): string => readFileSync(join(import.meta.dir, "fixtures", "model-lists", name), "utf8");
const ids = (...names: string[]) => names.map((id) => ({ id, label: id }));

it.each([
  {
    agent: "grok",
    output: `You are not authenticated.

Default model: grok-4.6

Available models:
  * grok-4.6 (default)
  - grok-4.5`,
    models: [{ id: "grok-4.6", label: "grok-4.6" }, { id: "grok-4.5", label: "grok-4.5" }],
  },
  {
    agent: "cmd",
    output: `Available models  ·  105 models

Open Source

deepseek/deepseek-v4-pro                hybrid-attention long-context reasoning
deepseek/deepseek-v4.1-flash            V4.1 hybrid-attention reasoning with vision (default)

Anthropic

claude-sonnet-5-5                       best combo of speed & intelligence (recommended)

Pass the full id, or just the short name after the last "/":
cmd --model moonshotai/kimi-k2.5
cmd --model kimi-k2.5

Docs:  https://commandcode.ai/docs/reference/cli/models`,
    models: [
      { id: "deepseek/deepseek-v4-pro", label: "deepseek/deepseek-v4-pro" },
      { id: "deepseek/deepseek-v4.1-flash", label: "deepseek/deepseek-v4.1-flash" },
      { id: "claude-sonnet-5-5", label: "claude-sonnet-5-5" },
    ],
  },
  {
    agent: "devin",
    output: '{"families":[{"family_uid":"anthropic","models":[{"model_uid":"claude-sonnet-4-5","label":"Claude Sonnet 4.5"}]}]}',
    models: [{ id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" }],
  },
  {
    agent: "omp",
    output: '{"models":[{"provider":"openai","id":"gpt-5.2","selector":"openai/gpt-5.2","name":"GPT-5.2"},{"provider":"broken","id":"missing-selector"}]}',
    models: [{ id: "openai/gpt-5.2", label: "GPT-5.2" }],
  },
  {
    agent: "letta",
    output: '[{"id":"catalog-id","handle":"openai/gpt-5.2","label":"GPT-5.2"}]',
    models: [{ id: "openai/gpt-5.2", label: "GPT-5.2" }],
  },
])("extracts only selectable model IDs and labels from $agent list output", ({ agent, output, models }) => {
  expect(cliModelList(agent)?.parse(output)).toEqual([...models]);
});

it.each([
  {
    agent: "claude", file: "claude-2.1.330-initialize.jsonl",
    models: [{ id: "opus", label: "Opus" }, { id: "claude-fable-5-2[1m]", label: "Fable" }, { id: "sonnet", label: "Sonnet" }, { id: "haiku", label: "Haiku" }],
  },
  {
    agent: "claude", file: "claude-2.1.330-initialize-signed-out.jsonl",
    models: [{ id: "opus", label: "Opus" }, { id: "fable", label: "Fable" }, { id: "sonnet", label: "Sonnet" }, { id: "haiku", label: "Haiku" }],
  },
  { agent: "pi", file: "pi-1.4.0-list-models.txt", models: ids("teamproxy/claude-haiku-4-5-20251001", "teamproxy/gpt-6.2-sol-fast") },
  { agent: "prime-agent", file: "prime-agent-0.10.5-model-list.txt", models: ids("teamproxy/claude-haiku-4-5-20251001", "teamproxy/gpt-6.2-sol-fast") },
  { agent: "omo", file: "omo-5.1.90-list-models.txt", models: ids("alibaba-token-plan/deepseek-v4-flash-0731", "alibaba-token-plan/deepseek-v4-pro", "alibaba-token-plan/deepseek-v4-pro-0813") },
  { agent: "pi", file: "pi-1.4.0-list-models-signed-out.txt", models: [] },
])("reads $agent's recorded list ($file)", ({ agent, file, models }) => {
  expect(cliModelList(agent)?.parse(recorded(file))).toEqual([...models]);
});

it("reads every model agy lists, by its id and name", () => {
  const models = cliModelList("agy")?.parse(recorded("agy-1.5.21-models.txt")) ?? [];
  expect(models).toHaveLength(20);
  expect(models[0]).toEqual({ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" });
  expect(models.at(-1)).toEqual({ id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" });
});

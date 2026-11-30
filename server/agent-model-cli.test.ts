import { expect, it } from "bun:test";
import { cliModelList } from "./agent-model-cli.ts";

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

import type { AgentModelChoice } from "../shared/agent-models.ts";

export const record = (value: unknown): Record<string, unknown> | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
export const text = (value: unknown): string | null => typeof value === "string" ? value : null;

function modelRows(output: string, heading: RegExp): string[] {
  const lines = Bun.stripANSI(output).split(/\r?\n/);
  const start = lines.findIndex((line) => heading.test(line.trim()));
  return start === -1 ? [] : lines.slice(start + 1);
}

function grokModels(output: string): AgentModelChoice[] {
  return modelRows(output, /^Available models:$/).flatMap((line) => {
    const id = line.match(/^[ \t]+[*-][ \t]+([a-z0-9][\w./:+-]*)(?: \(default\))?[ \t]*$/i)?.[1];
    return id === undefined ? [] : [{ id, label: id }];
  });
}

function commandCodeModels(output: string): AgentModelChoice[] {
  const lines = modelRows(output, /^Available models[ \t]+·[ \t]+\d+ models?$/);
  const footer = lines.findIndex((line) => line.trim().startsWith("Pass the full id,"));
  return (footer === -1 ? lines : lines.slice(0, footer)).flatMap((line) => {
    const id = line.trim().match(/^([a-z0-9][\w./:+-]*)[ \t]{2,}\S/i)?.[1];
    return id === undefined ? [] : [{ id, label: id }];
  });
}

function json(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function jsonChoices(rows: unknown, idKey: string, labelKey: string): AgentModelChoice[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((value): AgentModelChoice[] => {
    const entry = record(value);
    const id = text(entry?.[idKey]);
    if (id === null || id.trim() === "" || id.trim() !== id) return [];
    return [{ id, label: text(entry?.[labelKey])?.trim() || id }];
  });
}

function devinModels(output: string): AgentModelChoice[] {
  const families = record(json(output))?.["families"];
  return Array.isArray(families)
    ? families.flatMap((family) => jsonChoices(record(family)?.["models"], "model_uid", "label"))
    : [];
}

/**
 * pi's `--list-models` table, which OmO and prime-agent print too: a model is `<provider>/<model>`, the form their
 * `--model` takes exactly (a bare name is matched fuzzily).
 */
function providerTableModels(output: string): AgentModelChoice[] {
  const rows = modelRows(output, /^provider[ \t]+model[ \t]+context\b/);
  const end = rows.findIndex((line) => line.trim() === "");
  return (end === -1 ? rows : rows.slice(0, end)).flatMap((line) => {
    const [provider, model] = line.trim().split(/[ \t]+/);
    if (provider === undefined || model === undefined) return [];
    const id = `${provider}/${model}`;
    return [{ id, label: id }];
  });
}

/** `agy models`: one model a line, its id and its name apart by a tab */
function agyModels(output: string): AgentModelChoice[] {
  return Bun.stripANSI(output).split(/\r?\n/).flatMap((line) => {
    const [, id, label] = line.match(/^([a-z0-9][\w./:+-]*)\t(.+)$/i) ?? [];
    return id === undefined || label === undefined ? [] : [{ id, label: label.trim() || id }];
  });
}

/**
 * Claude Code's answer to the `initialize` control request (the Agent SDK's `supportedModels()`): `models` with each
 * one's `value`, as `--model` takes it. `default` is left out: the picker's own "Default" is no flag at all.
 */
function claudeModels(output: string): AgentModelChoice[] {
  for (const line of output.split("\n")) {
    const models = record(record(record(json(line))?.["response"])?.["response"])?.["models"];
    if (Array.isArray(models)) return jsonChoices(models, "value", "displayName").filter(({ id }) => id !== "default");
  }
  return [];
}

export interface CliModelList {
  readonly args: readonly [binary: string, ...flags: string[]];
  readonly parse: (output: string) => AgentModelChoice[];
  /** written to the CLI's input, which is then closed; none leaves it closed */
  readonly input?: string;
}

const cliModelLists = new Map<string, CliModelList>([
  ["grok", { args: ["grok", "models"], parse: grokModels }],
  ["cmd", { args: ["cmd", "--list-models"], parse: commandCodeModels }],
  ["devin", { args: ["devin", "models", "list", "--format", "json"], parse: devinModels }],
  ["omp", { args: ["omp", "models", "--json", "--no-extensions"], parse: (output) => jsonChoices(record(json(output))?.["models"], "selector", "name") }],
  ["letta", { args: ["letta", "model", "list"], parse: (output) => jsonChoices(json(output), "handle", "label") }],
  // one control request and no prompt: no turn, so no tokens and no transcript; the user's hooks and MCP servers stay off
  ["claude", {
    args: ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}'],
    input: `${JSON.stringify({ type: "control_request", request_id: "ovis-models", request: { subtype: "initialize" } })}\n`,
    parse: claudeModels,
  }],
  ["agy", { args: ["agy", "models"], parse: agyModels }],
  ["pi", { args: ["pi", "--list-models"], parse: providerTableModels }],
  ["omo", { args: ["omo", "--list-models"], parse: providerTableModels }],
  ["prime-agent", { args: ["prime-agent", "model", "list"], parse: providerTableModels }],
]);

export const cliModelList = (agent: string): CliModelList | undefined => cliModelLists.get(agent);

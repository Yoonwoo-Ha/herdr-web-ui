import type { AgentModelChoice } from "../shared/agent-models.ts";
import { record, text } from "./acp/messages.ts";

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

interface CliModelList {
  readonly args: readonly [binary: string, ...flags: string[]];
  readonly parse: (output: string) => AgentModelChoice[];
}

const cliModelLists = new Map<string, CliModelList>([
  ["grok", { args: ["grok", "models"], parse: grokModels }],
  ["cmd", { args: ["cmd", "--list-models"], parse: commandCodeModels }],
  ["devin", { args: ["devin", "models", "list", "--format", "json"], parse: devinModels }],
  ["omp", { args: ["omp", "models", "--json", "--no-extensions"], parse: (output) => jsonChoices(record(json(output))?.["models"], "selector", "name") }],
  ["letta", { args: ["letta", "model", "list"], parse: (output) => jsonChoices(json(output), "handle", "label") }],
]);

export const cliModelList = (agent: string): CliModelList | undefined => cliModelLists.get(agent);

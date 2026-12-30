import type { Models, Runs } from "../../wire/v1.ts";
import type { Screen } from "../agent.ts";
import { linesOf } from "../screen.ts";
import { keptList, literal, type ModelChoice, runProgram } from "../models.ts";

/** Under its line stand the names of what it tells, and what each is now: the last one is the model, or that Gemini picks one for each turn. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  const lines = linesOf(screen), at = lines.findLastIndex((line) => /^ \S.* {2,}\/model$/.test(line)), name = at < 0 ? undefined : / {2,}(\S+(?: \S+)*)$/.exec(lines[at + 1] ?? "")?.[1];
  return name && !name.endsWith("…") ? { ...recorded, model: { id: name === "Auto" ? "auto" : name, name } } : recorded ?? {};
}

/** What it says it has: `auto` stands for its own choice. */
export function listed(json: string): Models["models"] | null {
  try {
    const models = (JSON.parse(json) as { modelId?: unknown; name?: unknown }[]).flatMap(({ modelId: id, name }) => typeof id === "string" && /^[\w./:-]+$/.test(id) ? [{ id, name: typeof name === "string" && name ? name : id, usual: null, efforts: [] }] : []);
    // two that nothing tells apart
    const told = models.filter(({ id, name }) => models.every((other) => (other.id === id) === (other.name === name)));
    return told.length > 0 ? told : null;
  } catch { return null; }
}

export const models: ModelChoice = {
  // a Gemini that does not know the option ends with an error, where it would take the command `models list` for a message
  list: keptList(async () => {
    const lines: string[] = [];
    return await runProgram(["gemini", "--list-models", "--output-format", "json"], "", (line) => { lines.push(line); }) === "done" ? listed(lines.slice(lines.indexOf("[")).join("\n")) : null;
  }),
  // the space closes its list, from which Enter would take a model of its choice
  change: (to) => ({ words: `/model set ${"model" in to ? to.model : ""} `, done: new RegExp(`ℹ Model set to ${literal("model" in to ? to.model : "")}(?! ?[\\w.-])`) }),
};

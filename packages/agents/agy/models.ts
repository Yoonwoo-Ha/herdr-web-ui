import type { Models, Runs } from "../../wire/v1.ts";
import type { Screen } from "../agent.ts";
import type { Told } from "../jsonl.ts";
import { askProgram, keptList, literal, type ModelChoice } from "../models.ts";
import { status } from "./screen.ts";

const LEVELS = ["none", "minimal", "extra-low", "low", "medium", "high", "xhigh", "max"];

/** Its status row at the right: `Gemini 4 Carbon · medium`, a mode in front of it, and behind it what else it tells. It writes the name alone, by which the list knows it. Where a line of the person's own stands in its place, its record does. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  const [, name, level] = /^(?:[a-z][a-z-]* · )?([^·]*[^· ]) · ([a-z-]+)(?: |$)/.exec(status(screen) ?? "") ?? [];
  return name && LEVELS.includes(level!) ? { model: { id: name, name }, effort: level! } : recorded ?? {};
}

/** How a person reads the model that the records call so, as far as one of them told that. */
const names = new Map<string, string>();
const ran = (name: string, level: string | undefined): Told[] => [{ type: "runs", runs: { model: { id: name, name }, effort: level?.toLowerCase() ?? null } }];
const LEVEL = LEVELS.toSorted((a, b) => b.length - a.length).join("|");

/** What an answer ran at: `claude-sonnet-5-5-low`. */
export function modelOf(slug: unknown): Told[] {
  const [, id = "", level] = new RegExp(`^(.+?)(?:-(${LEVEL}))?$`).exec(typeof slug === "string" ? slug : "") ?? [];
  return id ? ran(names.get(id) ?? id, level) : [];
}

const OPEN = "<USER_SETTINGS_CHANGE>", CLOSE = "</USER_SETTINGS_CHANGE>";
/** What somebody chose before a message. Antigravity says so behind that, after all else: the text of a skill stands there too, and may say the same. */
export function chosenIn(more: string): Told[] {
  const all = more.trimEnd(), told = all.endsWith(CLOSE) ? all.slice(all.lastIndexOf(OPEN) + OPEN.length, -CLOSE.length) : "";
  const [, chosen = "None"] = /^The user changed setting `Model Selection` from .+? to (.+?)\.(?: |$)/m.exec(told) ?? [], [, name = chosen, level] = new RegExp(`^(.*\\S)\\s+\\((${LEVEL})\\)$`, "i").exec(chosen) ?? [];
  if (chosen === "None") return [];
  names.set(name.toLowerCase().replace(/[^a-z\d]+/g, "-").replace(/^-|-$/g, ""), name);
  return ran(name, level);
}

/** `gemini-4-carbon-high<TAB>Gemini 4 Carbon (High)`: a row for each effort of a model. Two models that nothing tells apart are left out. */
export function listed(rows: readonly string[]): Models["models"] {
  const models = rows.flatMap((row): { id: string; name: string; level: string | null }[] => {
    const [, slug, label] = /^([a-z\d][\w./:+-]*)\t(.*\S)\s*$/i.exec(Bun.stripANSI(row)) ?? [], [, name, effort] = /^(.*\S) \(([A-Za-z-]+)\)$/.exec(label ?? "") ?? [], level = effort?.toLowerCase();
    if (!slug) return [];
    return level && LEVELS.includes(level) && slug.endsWith(`-${level}`) ? [{ id: slug.slice(0, -level.length - 1), name: name!, level }] : [{ id: slug, name: label!, level: null }];
  });
  const names = new Map(models.map(({ id, name }) => [id, name]));
  return [...names].filter(([id, name]) => models.every((model) => (model.id === id) === (model.name === name)))
    .map(([id, name]) => ({ id, name, usual: null, efforts: LEVELS.filter((level) => models.some((model) => model.id === id && model.level === level)) }));
}

export const models: ModelChoice = {
  list: keptList(async () => {
    const rows: string[] = [];
    await askProgram(["agy", "models"], "", (row) => { rows.push(row); });
    // signed out it lists nothing
    return listed(rows).length > 0 ? listed(rows) : null;
  }),
  keeps: true, late: true,
  // what follows a model's name it would take for a message, so it gets the id. The space closes its list, from which Enter
  // would take an effort of its choice; without one it takes the effort that is the model's own
  change: (to, _, all) => "effort" in to ? { words: `/effort ${to.effort}`, done: new RegExp(`⎿ Effort (?:already )?set to ${to.effort}(?![\\w-])`) }
    : { words: `/model ${to.model} `, done: new RegExp(`⎿ Model (?:already )?set to ${literal(all.find(({ id }) => id === to.model)!.name)}(?! ?[\\w.-])`) },
};

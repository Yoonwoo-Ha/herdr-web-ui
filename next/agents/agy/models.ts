import type { Models, Runs } from "../../protocol/v1.ts";
import type { Screen } from "../agent.ts";
import { askProgram, keptList, literal, type ModelChoice } from "../models.ts";

const LEVELS = ["none", "minimal", "extra-low", "low", "medium", "high", "xhigh", "max"];

/** The row under its box: `Gemini 4 Carbon · medium`. It writes the name alone, by which the list knows it. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  const footer = Bun.stripANSI(screen).split(/^─{8,}$/m).at(-1)!
    .replace(/^ *Press up to edit queued messages(?= {2,}|$)/gm, "    ");
  const [, name, level] = /^.*? {4,}(\S(?:(?! {4}).)*) · ([a-z-]+)\s*$/m.exec(footer) ?? [];
  return name && LEVELS.includes(level!) ? { model: { id: name, name }, effort: level! } : recorded ?? {};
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

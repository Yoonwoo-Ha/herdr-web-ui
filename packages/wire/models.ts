import type { Models, Runs } from "./v1.ts";

type Listed = Models["models"][number];

const only = <T>(found: readonly T[]): T | undefined => found.length === 1 ? found[0] : undefined;
/** The one of `models` that runs. Some programs write its name where they list an id, or leave out from whom it is had; where that may be two, it is none. */
export function listedAs(models: readonly Listed[], { model }: Runs): Listed | undefined {
  if (!model) return undefined;
  const named = only(models.filter(({ name }) => name === model.name)), ending = models.filter(({ id }) => id.endsWith(`/${model.id}`));
  return models.find(({ id }) => id === model.id) ?? (ending.length === 0 ? named : named && named !== ending[0] ? undefined : only(ending));
}

/** The efforts that can be picked now: where nobody knows what runs, those that every model has. */
export function effortsNow(models: readonly Listed[], runs: Runs): string[] {
  if (runs.model) return listedAs(models, runs)?.efforts ?? [];
  const [first, ...others] = models;
  return first?.efforts.filter((effort) => others.every(({ efforts }) => efforts.includes(effort))) ?? [];
}

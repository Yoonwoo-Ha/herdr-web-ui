import type { PaneModelChoice } from "../../../../packages/protocol/pane-model.ts";
import { modelMakerMark, modelOptions } from "./modelName.ts";
import { serverIdOfPath } from "../../../../next/bridge/lib/shellMode.ts";

type Maker = NonNullable<ReturnType<typeof modelMakerMark>>;
export interface ModelSource {
  name: string;
  mark: Maker | null;
}

const MAKERS: Record<Maker, ModelSource> = {
  claude: { name: "Anthropic", mark: "claude" },
  codex: { name: "OpenAI", mark: "codex" },
  agy: { name: "Google", mark: "agy" },
};

/** A prefix identifies the route, even if the model behind it has another maker. */
function sourceOf(id: string): ModelSource | null {
  const slash = id.indexOf("/");
  if (slash > 0) {
    const name = id.slice(0, slash);
    if (name === "anthropic") return MAKERS.claude;
    if (name === "openai") return MAKERS.codex;
    if (name === "google") return MAKERS.agy;
    return { name, mark: null };
  }
  const maker = modelMakerMark(id);
  return maker ? MAKERS[maker] : null;
}

export function pickerCatalog(choices: readonly PaneModelChoice[]) {
  const sources = new Map<string, ModelSource>();
  const rows = modelOptions(choices, "menu").map((choice) => {
    const source = sourceOf(choice.id);
    if (source) sources.set(source.name, source);
    const words = [choice.name, choice.label, choice.id, source?.name].join("\n").toLowerCase();
    return { ...choice, source, words };
  });
  return { rows, sources: [...sources.values()] };
}

export type ModelFilter = "all" | "favorites" | ModelSource;

/** Search reaches every source of this one harness. An exact ID wins over substring matches. */
export function filterModels(
  rows: ReturnType<typeof pickerCatalog>["rows"],
  filter: ModelFilter,
  favorites: ReadonlySet<string>,
  query: string,
) {
  const raw = query.trim();
  const search = raw.toLowerCase();
  if (search) {
    const terms = search.split(/\s+/u);
    const hits = rows.filter((row) => terms.every((term) => row.words.includes(term)));
    const same = hits.findIndex(({ id }) => id === raw);
    const exact = same >= 0 ? same : hits.findIndex(({ id }) => id.toLowerCase() === search);
    if (exact > 0) hits.unshift(...hits.splice(exact, 1));
    return hits;
  }
  if (filter === "favorites") return rows.filter(({ id }) => favorites.has(id));
  if (filter === "all") return rows;
  return rows.filter(({ source }) => source?.name === filter.name);
}

// This local preference has no bearing on an agent's configuration, permissions or launch.
export function favoriteKey(machine: string, agent: string | null): string {
  return `ovis:model-favorites:v1:${JSON.stringify([serverIdOfPath(window.location.pathname), machine, agent])}`;
}

export function readFavorites(key: string): Set<string> {
  try {
    const ids: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    if (Array.isArray(ids)) return new Set(ids.filter((id): id is string => typeof id === "string" && id !== ""));
  } catch { /* Storage may be unavailable. */ }
  return new Set();
}

export function toggleFavorite(key: string, previous: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(previous);
  if (!next.delete(id)) next.add(id);
  try {
    if (next.size) window.localStorage.setItem(key, JSON.stringify([...next]));
    else window.localStorage.removeItem(key);
  } catch { /* Still usable until the menu closes. */ }
  return next;
}

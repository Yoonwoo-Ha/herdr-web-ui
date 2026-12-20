/**
 * The models a Codex app server offers, as `model/list` answers them (0.171.0, generated `ModelListResponse`): each
 * model by the slug thread settings and `thread/settings/update` name (`model`), its display name, and the reasoning
 * efforts it supports, the one it starts on (`defaultReasoningEffort`) marked. Models Codex hides from its own picker
 * (`hidden`) are left out, as its TUI's /model does.
 */
import type { PaneModelChoice, PaneModelEffort } from "../../../packages/protocol/pane-model.ts";

export interface CodexModel extends PaneModelChoice { efforts: PaneModelEffort[] }

const MAX_MODEL_PAGES = 8;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => typeof value === "string" && value.trim() !== "" ? value : null;

/** One page of `model/list`: its models and the cursor of the next page, or null for an answer of another shape. */
function modelPage(result: unknown): { models: CodexModel[]; next: string | null } | null {
  if (!isObject(result) || !Array.isArray(result["data"])) return null;
  const models = result["data"].flatMap((entry): CodexModel[] => {
    if (!isObject(entry) || entry["hidden"] === true) return [];
    const id = text(entry["model"]) ?? text(entry["id"]);
    if (id === null) return [];
    const efforts = Array.isArray(entry["supportedReasoningEfforts"]) ? entry["supportedReasoningEfforts"].flatMap((option): PaneModelEffort[] => {
      const effort = isObject(option) ? text(option["reasoningEffort"]) : null;
      if (effort === null) return [];
      return [effort === entry["defaultReasoningEffort"] ? { id: effort, label: effort, default: true } : { id: effort, label: effort }];
    }) : [];
    return [{ id, label: text(entry["displayName"]) ?? id, efforts }];
  });
  return { models, next: text(result["nextCursor"]) };
}

/** Launch discovery and a running server must agree on the entire list. Never offer a partial page set. */
export async function readCodexModels(request: (params: Json) => Promise<unknown>): Promise<CodexModel[] | null> {
  const models = new Map<string, CodexModel>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_MODEL_PAGES; page++) {
    const result = modelPage(await request(cursor === null ? {} : { cursor }));
    if (result === null) return null;
    for (const model of result.models) models.set(model.id, model);
    if (result.next === null) return [...models.values()];
    cursor = result.next;
  }
  return null;
}

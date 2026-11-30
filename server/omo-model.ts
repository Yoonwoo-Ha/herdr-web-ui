/**
 * An OmO terminal's model and thinking level, through its control socket (omo-control.ts), whose session controls run
 * the pane's own paths (senpi docs/rpc.md, "terminal control"): `get_available_models` and `get_state` to read, and
 * `set_model` (this session only, on a terminal endpoint) and `set_thinking_level` with `scope: "turn"` (this session
 * only, as `/efforts` sends it in command-data-send.ts) to change. A model is named `<provider>/<id>`.
 */
import type { PaneModelChoice, PaneModelState } from "../shared/pane-model.ts";
import { omoControlCall } from "./omo-control.ts";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => typeof value === "string" && value !== "" ? value : null;

/** What OmO answered, or why nothing came back: `unsent` when nothing reached it, `unknown` when no answer came in time. */
export class OmoControlFailed extends Error {
  constructor(readonly reason: "unsent" | "unknown" | "refused", message: string) {
    super(message);
    this.name = "OmoControlFailed";
  }
}

async function call(socket: string, request: Json): Promise<unknown> {
  const answer = await omoControlCall(socket, request);
  if (answer === "unsent") throw new OmoControlFailed("unsent", "OmO's control socket could not be reached");
  if (answer === "unknown") throw new OmoControlFailed("unknown", "OmO did not answer; check the terminal");
  if (answer["success"] !== true) throw new OmoControlFailed("refused", text(answer["error"]) ?? "OmO refused the change");
  return answer["data"];
}

const modelId = (model: unknown): string | null => {
  if (!isObject(model)) return null;
  const [provider, id] = [text(model["provider"]), text(model["id"])];
  return provider === null || id === null ? null : `${provider}/${id}`;
};

/** The models and levels OmO offers and the ones its session runs; null when it offers nothing to choose. */
export async function omoModelState(socket: string): Promise<PaneModelState | null> {
  const [available, state] = await Promise.all([call(socket, { type: "get_available_models" }), call(socket, { type: "get_state" })]);
  const listed = isObject(available) && Array.isArray(available["models"]) ? available["models"] : [];
  const models = listed.flatMap((model): (PaneModelChoice & { levels: unknown })[] => {
    const id = modelId(model);
    return id === null ? [] : [{ id, label: text((model as Json)["name"]) ?? id, levels: (model as Json)["supportedThinkingLevels"] }];
  });
  const current = isObject(state) ? modelId(state["model"]) : null;
  const levels = models.find((model) => model.id === current)?.levels;
  // a model without reasoning offers only "off" (rpc.md, get_available_thinking_levels)
  const efforts = Array.isArray(levels) && levels.length > 1 ? levels.flatMap((level) => typeof level === "string" ? [{ id: level, label: level }] : []) : [];
  if (models.length < 2 && efforts.length === 0) return null;
  return {
    via: "omo", models: models.map(({ id, label }) => ({ id, label })), efforts,
    current: { model: current, effort: isObject(state) ? text(state["thinkingLevel"]) : null },
  };
}

export async function changeOmoModel(socket: string, change: { model: string } | { effort: string }): Promise<void> {
  if ("effort" in change) {
    await call(socket, { type: "set_thinking_level", level: change.effort, scope: "turn" });
    return;
  }
  const slash = change.model.indexOf("/");
  await call(socket, { type: "set_model", provider: change.model.slice(0, slash), modelId: change.model.slice(slash + 1) });
}

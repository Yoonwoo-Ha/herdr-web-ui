/**
 * An OmO terminal's model and thinking level, through its control socket (omo-control.ts), whose session controls run
 * the pane's own paths (senpi/docs/rpc.md, "terminal control"): `get_available_models` and `get_state` to read, and
 * `set_model` (this session only, on a terminal endpoint) and `set_thinking_level` with `scope: "turn"` (this session
 * only, as `/efforts` sends it in command-data-send.ts) to change. A model is named `<provider>/<id>`.
 */
import type { PaneModelChoice, PaneModelState } from "../../../packages/protocol/pane-model.ts";
import { omoControlCall } from "../agents/omo/omo-control.ts";
import { ModelChangeFailed, type MayWrite, type ModelChange, type ModelControl } from "../agents/common/model-control.ts";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => typeof value === "string" && value !== "" ? value : null;

/** OmO's answer to `request`; ModelChangeFailed when nothing reached it, no answer came in time, or it refused. */
async function call(socket: string, request: Json, mayWrite?: MayWrite): Promise<unknown> {
  const answer = await omoControlCall(socket, request, mayWrite);
  if (answer === "unsent") throw new ModelChangeFailed("OmO's control socket could not be reached");
  if (answer === "unknown") throw new ModelChangeFailed("OmO did not answer; check the terminal");
  if (answer["success"] !== true) throw new ModelChangeFailed(text(answer["error"]) ?? "OmO refused the change");
  return answer["data"];
}

const modelId = (model: unknown): string | null => {
  if (!isObject(model)) return null;
  const [provider, id] = [text(model["provider"]), text(model["id"])];
  return provider === null || id === null ? null : `${provider}/${id}`;
};

type SessionBinding = (id: string | null, path: string | null) => string;

/** The models and levels OmO offers and the ones its session runs; null when it offers nothing to choose. */
async function omoModelState(socket: string, bind?: SessionBinding): Promise<PaneModelState | null> {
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
    ...(bind && isObject(state) && { binding: bind(text(state["sessionId"]), text(state["sessionFile"])) }),
    via: "omo", models: models.map(({ id, label }) => ({ id, label })), efforts,
    current: { model: current, effort: isObject(state) ? text(state["thinkingLevel"]) : null },
  };
}

async function changeOmoModel(socket: string, change: ModelChange, mayWrite: MayWrite): Promise<void> {
  if ("effort" in change) {
    await call(socket, { type: "set_thinking_level", level: change.effort, scope: "turn" }, mayWrite);
    return;
  }
  const slash = change.model.indexOf("/");
  await call(socket, { type: "set_model", provider: change.model.slice(0, slash), modelId: change.model.slice(slash + 1) }, mayWrite);
}

/** The model controls of the OmO terminal whose control socket is `socket`; a change asks `mayWrite` right before it goes. */
export function omoModelControl(socket: string, mayWrite: MayWrite = () => true, bind?: SessionBinding): ModelControl {
  return {
    // a socket that did not answer is no path to change the model through, as one that is not there
    read: () => omoModelState(socket, bind).catch((error: unknown) => { if (error instanceof ModelChangeFailed) return null; throw error; }),
    change: (change) => changeOmoModel(socket, change, mayWrite),
  };
}

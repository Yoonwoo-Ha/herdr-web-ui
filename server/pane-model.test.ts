import { describe, expect, it } from "bun:test";
import type { PaneModelState } from "../shared/pane-model.ts";
import { handlePaneModelRequest, ModelChangeFailed, type ModelControl } from "./pane-model.ts";

const STATE: PaneModelState = {
  via: "acp",
  models: [{ id: "opus", label: "Opus 5.5" }, { id: "haiku", label: "Haiku 4.5" }],
  efforts: [{ id: "low", label: "Low" }, { id: "high", label: "High" }],
  current: { model: "haiku", effort: "low" },
};

/** An agent that takes a change as told, clamps an effort to `clamp`, or refuses with `refuse`; `changes` records what reached it. */
function agent(options: { clamp?: string; refuse?: string } = {}) {
  let state = structuredClone(STATE);
  const changes: unknown[] = [];
  const control: ModelControl = {
    read: async () => state,
    change: async (change) => {
      changes.push(change);
      if (options.refuse !== undefined) throw new ModelChangeFailed(options.refuse);
      state = { ...state, current: "model" in change ? { ...state.current, model: change.model } : { ...state.current, effort: options.clamp ?? change.effort } };
    },
  };
  return { control, changes };
}

async function ask(control: ModelControl | null, init: { method?: string; body?: unknown; query?: string } = {}, readOnly = false) {
  const url = new URL(`http://localhost/api/pane/model${init.query ?? "?pane_id=w1:p1"}`);
  const request = new Request(url, { method: init.method ?? "GET", ...(init.body === undefined ? {} : { body: JSON.stringify(init.body), headers: { "content-type": "application/json" } }) });
  const response = (await handlePaneModelRequest(request, url, url.pathname, { control: async () => control, readOnly }))!;
  return [response.status, await response.json()] as const;
}

describe("GET /api/pane/model", () => {
  it("answers the agent's models and efforts, and 404 for a pane with no data path", async () => {
    expect(await ask(agent().control)).toEqual([200, STATE]);
    expect(await ask(null)).toEqual([404, { error: { code: "no_model_control", message: expect.any(String) } }]);
    expect((await ask(agent().control, { query: "" }))[0]).toBe(400);
  });

  it("says why where the agent's own terminal is the place to pick its model", async () => {
    const url = new URL("http://localhost/api/pane/model?pane_id=w1:p1");
    const inTerminal = async (paneId: string) => paneId === "w1:p1" ? "pick one in its terminal" : null;
    const response = (await handlePaneModelRequest(new Request(url), url, url.pathname, { control: async () => null, readOnly: false, inTerminal }))!;
    expect([response.status, await response.json()]).toEqual([404, { error: { code: "model_in_terminal", message: "pick one in its terminal" } }]);
  });
});

describe("POST /api/pane/model", () => {
  const post = (control: ModelControl | null, body: unknown, readOnly = false) => ask(control, { method: "POST", body }, readOnly);

  it("changes to a listed model and answers what the agent reports after it", async () => {
    const { control, changes } = agent();
    expect(await post(control, { pane_id: "w1:p1", model: "opus" })).toEqual([200, { ...STATE, current: { model: "opus", effort: "low" }, applied: true }]);
    expect(changes).toEqual([{ model: "opus" }]);
  });

  it("says when the agent took the request but runs something else", async () => {
    expect(await post(agent({ clamp: "low" }).control, { pane_id: "w1:p1", effort: "high" })).toEqual([200, { ...STATE, applied: false }]);
  });

  it("sends nothing the agent did not list, nothing ambiguous, and nothing from a watching device", async () => {
    const { control, changes } = agent();
    expect((await post(control, { pane_id: "w1:p1", model: "gpt-6" }))[1].error.code).toBe("invalid_model_choice");
    expect((await post(control, { pane_id: "w1:p1", model: "opus", effort: "high" }))[1].error.code).toBe("invalid_model_change");
    expect((await post(control, { model: "opus" }))[1].error.code).toBe("missing_pane_id");
    expect((await post(control, { pane_id: "w1:p1", model: "opus" }, true))[0]).toBe(403);
    expect((await post(null, { pane_id: "w1:p1", model: "opus" }))[0]).toBe(404);
    expect(changes).toEqual([]);
  });

  it("answers 409 with the agent's reason when it refused", async () => {
    expect(await post(agent({ refuse: "Model not found: x/y" }).control, { pane_id: "w1:p1", model: "opus" }))
      .toEqual([409, { error: { code: "model_change_failed", message: "Model not found: x/y" } }]);
  });
});

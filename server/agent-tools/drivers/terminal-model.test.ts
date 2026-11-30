import { afterEach, expect, it, mock, spyOn } from "bun:test";
import type { PaneModelState } from "../../../shared/pane-model.ts";
import type { HerdrPane } from "../../../shared/protocol.ts";
import * as codex from "../../approvals/codex.ts";
import * as dataSend from "../../command-data-send.ts";
import * as herdr from "../../herdr/client.ts";
import * as control from "../../omo-control.ts";
import { ModelChangeFailed } from "./driver.ts";
import { terminalModelControl } from "./terminal-model.ts";

afterEach(() => mock.restore());

const SERVED: PaneModelState = { via: "codex", models: [{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol" }, { id: "gpt-5.5", label: "GPT-5.5" }], efforts: [], current: { model: "gpt-5.5", effort: null } };

/** A pane herdr reports as `agent`, showing Codex thread `shown`; the Codex server Ovis started there runs thread t1. */
function pane(agent: string, shown = "t1") {
  const reported = { pane_id: "p", terminal_id: "t", agent, agent_session: { agent: "codex", source: "herdr:codex", kind: "id", value: shown } } as HerdrPane;
  spyOn(herdr, "paneGet").mockImplementation(async () => reported);
  spyOn(codex, "servedStatus").mockReturnValue({ threadId: "t1", context: null, model: null });
  spyOn(codex, "servedModels").mockResolvedValue(SERVED);
  const changes: unknown[] = [];
  const answer = { now: "applied" as Awaited<ReturnType<typeof codex.servedModelChange>> };
  spyOn(codex, "servedModelChange").mockImplementation(async (_pane, threadId, change) => { changes.push([threadId, change]); return answer.now; });
  return { reported, changes, answer };
}

it("drives a Codex pane's model through the thread its own server runs, and words each answer short of applied", async () => {
  const { changes, answer } = pane("codex");
  const models = (await terminalModelControl("p"))!;
  expect(await models.read()).toEqual(SERVED);
  await models.change({ model: "gpt-6.2-sol" });
  expect(changes).toEqual([["t1", { model: "gpt-6.2-sol" }]]);
  answer.now = "refused";
  expect(await models.change({ effort: "high" }).catch((error: unknown) => error)).toEqual(new ModelChangeFailed("Codex refused the change"));
  answer.now = "unknown";
  expect(await models.change({ effort: "high" }).catch((error: unknown) => error)).toEqual(new ModelChangeFailed("Codex did not answer the change; check its terminal"));
});

it("sends nothing to Codex once the pane shows another conversation than its server's thread, or left Codex", async () => {
  const { reported, changes } = pane("codex");
  const models = (await terminalModelControl("p"))!;
  reported.agent_session = { agent: "codex", source: "herdr:codex", kind: "id", value: "t2" };
  expect(await models.read()).toBeNull();
  expect(await models.change({ model: "gpt-6.2-sol" }).catch((error: unknown) => error))
    .toEqual(new ModelChangeFailed("Codex shows another conversation in this pane now; change the model in its terminal"));
  reported.agent_session = null;
  reported.agent = "claude";
  expect(await models.read()).toBeNull();
  expect(changes).toEqual([]);
});

it("drives an OmO or pi pane through its control socket, and offers no control without one or for any other agent", async () => {
  pane("pi");
  const socket = spyOn(dataSend, "omoPaneSocket").mockResolvedValue("/s.sock");
  const sent: unknown[] = [];
  spyOn(control, "omoControlCall").mockImplementation(async (_socket, request) => { sent.push(request); return { type: "response", success: true, data: {} }; });
  await (await terminalModelControl("p"))!.change({ effort: "low" });
  expect(sent).toEqual([{ type: "set_thinking_level", level: "low", scope: "turn" }]);
  socket.mockResolvedValue(null);
  expect(await terminalModelControl("p")).toBeNull();
  pane("claude");
  expect(await terminalModelControl("p")).toBeNull();
});

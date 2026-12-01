import { afterEach, expect, it, mock, spyOn } from "bun:test";
import type { PaneModelState } from "../../../shared/pane-model.ts";
import type { HerdrPane } from "../../../shared/protocol.ts";
import * as codex from "../../approvals/codex.ts";
import * as dataSend from "../../command-data-send.ts";
import * as conversation from "../../conversation.ts";
import * as herdr from "../../herdr/client.ts";
import * as control from "../../omo-control.ts";
import * as launch from "../launch.ts";
import * as pi from "../../pi.ts";
import * as claude from "./claude-model.ts";
import { ModelChangeFailed } from "./driver.ts";
import { refuse } from "../../../shared/harness-tool.ts";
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
  // the OmO socket comes first in a pi pane: the pi bridge is not even looked for
  const bridge = spyOn(pi, "piForegroundBridge").mockResolvedValue(null);
  const sent: unknown[] = [];
  spyOn(control, "omoControlCall").mockImplementation(async (_socket, request) => { sent.push(request); return { type: "response", success: true, data: {} }; });
  const omo = (await terminalModelControl("p"))!;
  await omo.change({ effort: "low" });
  await omo.read();
  expect(sent).toEqual([{ type: "set_thinking_level", level: "low", scope: "turn" }, { type: "get_available_models" }, { type: "get_state" }]);
  expect(bridge).not.toHaveBeenCalled();
  pane("omo");
  socket.mockResolvedValue(null);
  expect(await terminalModelControl("p")).toBeNull();
  pane("claude");
  expect(await terminalModelControl("p")).toBeNull();
});

it("asks a plain pi through its bridge, found again for the same terminal before every call", async () => {
  const { reported } = pane("pi");
  // herdr answers anew each time
  spyOn(herdr, "paneGet").mockImplementation(async () => ({ ...reported }));
  spyOn(dataSend, "omoPaneSocket").mockResolvedValue(null);
  const bridge = spyOn(pi, "piForegroundBridge").mockResolvedValue(null);
  const models = (await terminalModelControl("p"))!;
  // no bridge, or one from before the model routes: nothing to read
  expect(await models.read()).toBeNull();
  expect(bridge).toHaveBeenCalledWith("p");
  // the pane now shows another terminal, or left pi
  bridge.mockClear();
  reported.terminal_id = "t2";
  expect(await models.read()).toBeNull();
  expect(await models.change({ effort: "high" }).catch((error: unknown) => error)).toBeInstanceOf(ModelChangeFailed);
  reported.terminal_id = "t";
  reported.agent = "omo";
  expect(await models.read()).toBeNull();
  expect(bridge).not.toHaveBeenCalled();
});

it("drives a Claude pane by its own /model only where agent tools run, and types nothing once the pane left Claude", async () => {
  const { reported } = pane("claude");
  const typed: unknown[] = [];
  spyOn(launch, "typeAgentCommand").mockImplementation(async (...args) => { typed.push(args); return null; });
  spyOn(claude, "claudeModelList").mockResolvedValue([{ value: "sonnet", resolvedModel: "claude-sonnet-5-5" }, { value: "haiku", resolvedModel: "claude-haiku-5-5" }]);
  expect(await terminalModelControl("p")).toBeNull();
  spyOn(launch, "fapRunning").mockReturnValue(true);
  let model = "claude-haiku-5-5";
  spyOn(conversation, "paneConversation").mockImplementation(async () => ({ metadata: { model, reasoning_effort: null } }) as Awaited<ReturnType<typeof conversation.paneConversation>>);
  typed.length = 0;
  // the hub asks the pane again in its queue, right before the keys
  spyOn(launch, "typeAgentCommand").mockImplementation(async (pane, harness, text, atPrompt) => {
    if (!await atPrompt()) return refuse("busy", "The agent is not at its own prompt.");
    typed.push([pane, harness, text]); model = "claude-sonnet-5-5"; return null;
  });
  const models = (await terminalModelControl("p"))!;
  await models.change({ model: "claude-sonnet-5-5" });
  expect(typed).toEqual([["p", "claude", "/model claude-sonnet-5-5"]]);
  typed.length = 0;
  reported.agent = "codex";
  model = "claude-haiku-5-5";
  expect(await models.change({ model: "claude-sonnet-5-5" }).catch((error: unknown) => error)).toEqual(new ModelChangeFailed("Claude Code is busy: pick again once it is at its prompt"));
  expect(typed).toEqual([]);
});

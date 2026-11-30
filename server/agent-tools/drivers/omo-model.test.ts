import { afterEach, expect, it, mock, spyOn } from "bun:test";
import * as control from "../../omo-control.ts";
import { ModelChangeFailed } from "./driver.ts";
import { omoModelControl } from "./omo-model.ts";

afterEach(() => mock.restore());

// the shapes senpi docs/rpc.md gives get_available_models (full Model objects) and get_state
const models = [
  { provider: "anthropic", id: "claude-opus-5-5", name: "Claude Opus 5.5", reasoning: true, supportedThinkingLevels: ["off", "low", "medium", "high", "max"] },
  { provider: "openai", id: "gpt-6.2-sol", name: "GPT-6.2-Sol", reasoning: true, supportedThinkingLevels: ["off", "low", "medium", "high", "xhigh"] },
  { provider: "local", id: "plain", name: "Plain", reasoning: false, supportedThinkingLevels: ["off"] },
];

function socketAnswers(state: { provider: string; id: string; thinkingLevel: string }, refuse?: string) {
  const sent: Record<string, unknown>[] = [];
  spyOn(control, "omoControlCall").mockImplementation(async (_socket, request) => {
    sent.push(request);
    const command = String(request["type"]);
    if (refuse !== undefined && command.startsWith("set_")) return { type: "response", command, success: false, error: refuse };
    if (command === "get_available_models") return { type: "response", command, success: true, data: { models } };
    if (command === "get_state") return { type: "response", command, success: true, data: { model: models.find((model) => model.provider === state.provider && model.id === state.id), thinkingLevel: state.thinkingLevel } };
    return { type: "response", command, success: true, data: {} };
  });
  return sent;
}

it("lists OmO's models by provider and id, with the levels its current model runs", async () => {
  socketAnswers({ provider: "openai", id: "gpt-6.2-sol", thinkingLevel: "high" });
  expect(await omoModelControl("/s.sock").read()).toEqual({
    via: "omo",
    models: [{ id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "openai/gpt-6.2-sol", label: "GPT-6.2-Sol" }, { id: "local/plain", label: "Plain" }],
    efforts: ["off", "low", "medium", "high", "xhigh"].map((level) => ({ id: level, label: level })),
    current: { model: "openai/gpt-6.2-sol", effort: "high" },
  });
  socketAnswers({ provider: "local", id: "plain", thinkingLevel: "off" });
  expect((await omoModelControl("/s.sock").read())?.efforts).toEqual([]);
});

it("switches the session's model and level only, as the TUI's /model and its turn-scoped level do", async () => {
  const sent = socketAnswers({ provider: "openai", id: "gpt-6.2-sol", thinkingLevel: "high" });
  await omoModelControl("/s.sock").change({ model: "anthropic/claude-opus-5-5" });
  await omoModelControl("/s.sock").change({ effort: "low" });
  expect(sent).toEqual([
    { type: "set_model", provider: "anthropic", modelId: "claude-opus-5-5" },
    { type: "set_thinking_level", level: "low", scope: "turn" },
  ]);
});

it("passes OmO's refusal on as its own words", async () => {
  socketAnswers({ provider: "openai", id: "gpt-6.2-sol", thinkingLevel: "high" }, "Model not found: openai/gone");
  const refused = await omoModelControl("/s.sock").change({ model: "openai/gone" }).catch((error: unknown) => error);
  expect(refused).toEqual(new ModelChangeFailed("Model not found: openai/gone"));
});

it("offers no control through a socket that did not answer, and fails a change that may not have reached OmO", async () => {
  spyOn(control, "omoControlCall").mockResolvedValue("unknown");
  expect(await omoModelControl("/s.sock").read()).toBeNull();
  expect(await omoModelControl("/s.sock").change({ effort: "low" }).catch((error: unknown) => error))
    .toEqual(new ModelChangeFailed("OmO did not answer; check the terminal"));
});

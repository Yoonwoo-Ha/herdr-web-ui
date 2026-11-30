import { afterEach, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import { KeeperClient } from "../../acp/client.ts";
import { acpModelControl } from "./acp-model.ts";
import { ModelChangeFailed } from "./driver.ts";

type Message = Record<string, unknown>;
const recorded = (name: string): Message[] => readFileSync(join(import.meta.dir, "..", "fixtures", name), "utf8")
  .trim().split("\n").map((line) => JSON.parse(line) as Message);

const clients: KeeperClient[] = [];
afterEach(() => { for (const client of clients.splice(0)) client.close(); });

/**
 * A client of a keeper whose log the test writes, row by row, as the keeper archives it: the keeper's own
 * `initialize` and `session/new` with the agent's recorded answers to them, its session note, then the watermark.
 */
function opened(fixture: string) {
  const socket = new Socket();
  const written: Message[] = [];
  Object.assign(socket, { write: (line: string) => { written.push(JSON.parse(line) as Message); return true; } });
  const client = new KeeperClient("", { connect: () => socket });
  clients.push(client);
  let seq = 0;
  const row = (dir: string, message: Message, extra: Message = {}) =>
    socket.emit("data", `${JSON.stringify({ seq: ++seq, dir, raw: JSON.stringify(message), ...extra })}\n`);
  const [initialized, session] = recorded(fixture).filter((message) => "result" in message);
  row("to-agent", { jsonrpc: "2.0", id: "keeper-1", method: "initialize", params: {} });
  row("from-agent", { ...initialized, id: "keeper-1" });
  row("to-agent", { jsonrpc: "2.0", id: "keeper-2", method: "session/new", params: {} });
  row("from-agent", { ...session, id: "keeper-2" });
  const sessionId = (session!["result"] as Message)["sessionId"];
  row("keeper", { jsonrpc: "2.0", method: "_keeper/session", params: { sessionId } });
  socket.emit("data", `${JSON.stringify({ through: seq, client: 1 })}\n`);
  const sent = async (method: string): Promise<Message> => {
    while (!written.some((message) => message["method"] === method)) await new Promise((resolve) => setImmediate(resolve));
    return [...written].reverse().find((message) => message["method"] === method)!;
  };
  return { client, row, sent, sessionId };
}

it("lists a Claude adapter's models and efforts as its session's config options say, and the ones it runs", async () => {
  const { client } = opened("claude-agent-acp-0.112.0-ask.jsonl");
  const state = (await acpModelControl(client).read())!;
  expect(state.via).toBe("acp");
  expect(state.models.map((model) => model.id)).toEqual(["default", "opus", "fable", "sonnet", "haiku"]);
  expect(state.models[1]).toEqual({ id: "opus", label: "Opus 5.5" });
  expect(state.efforts.map((effort) => effort.id)).toEqual(["default", "low", "medium", "high", "xhigh", "max"]);
  expect(state.current).toEqual({ model: "haiku", effort: "default" });
});

it("sets an effort as set_config_option and shows what the agent answered, not what was asked", async () => {
  const { client, row, sent, sessionId } = opened("codex-acp-2.11.0-ask.jsonl");
  expect((await acpModelControl(client).read())?.current).toEqual({ model: "gpt-6.2-sol-fast", effort: "low" });
  const changing = acpModelControl(client).change({ effort: "high" });
  const request = await sent("session/set_config_option");
  expect(request["params"]).toEqual({ sessionId, configId: "reasoning_effort", value: "high" });
  // the agent clamps it: its answer, which the keeper archives before it replies, is the truth
  const options = structuredClone(client.configOptions) as Message[];
  (options.find((option) => option["id"] === "reasoning_effort")!)["currentValue"] = "medium";
  row("to-agent", { jsonrpc: "2.0", id: "client-1-7", method: "session/set_config_option", params: request["params"] });
  row("from-agent", { jsonrpc: "2.0", id: "client-1-7", result: { configOptions: options } });
  row("to-client", { jsonrpc: "2.0", id: request["id"], result: { configOptions: options } }, { client: 1 });
  await changing;
  expect((await acpModelControl(client).read())?.current).toEqual({ model: "gpt-6.2-sol-fast", effort: "medium" });
});

it("sets a model as set_config_option where the agent lists its models there, and reads it back from the agent's answer", async () => {
  const { client, row, sent, sessionId } = opened("claude-agent-acp-0.112.0-ask.jsonl");
  const changing = acpModelControl(client).change({ model: "opus" });
  const request = await sent("session/set_config_option");
  expect(request["params"]).toEqual({ sessionId, configId: "model", value: "opus" });
  const options = structuredClone(client.configOptions) as Message[];
  (options.find((option) => option["id"] === "model")!)["currentValue"] = "opus";
  row("to-agent", { jsonrpc: "2.0", id: "client-1-7", method: "session/set_config_option", params: request["params"] });
  row("from-agent", { jsonrpc: "2.0", id: "client-1-7", result: { configOptions: options } });
  row("to-client", { jsonrpc: "2.0", id: request["id"], result: { configOptions: options } }, { client: 1 });
  await changing;
  expect((await acpModelControl(client).read())?.current).toEqual({ model: "opus", effort: "default" });
});

it("follows a change made elsewhere (the keeper's own screen, another client) through config_option_update", async () => {
  const { client, row, sessionId } = opened("agy-1.5.16-ask-write.jsonl");
  expect((await acpModelControl(client).read())?.current).toEqual({ model: "gemini-4-neon", effort: "high" });
  const options = structuredClone(client.configOptions) as Message[];
  (options.find((option) => option["category"] === "model")!)["currentValue"] = "gemini-4-carbon";
  row("from-agent", { jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "config_option_update", configOptions: options } } });
  expect((await acpModelControl(client).read())?.current.model).toBe("gemini-4-carbon");
});

it("sets a Gemini model with set_model, its only form, and reads it back from the keeper's selections", async () => {
  const { client, row, sent, sessionId } = opened("gemini-0.71.1-ask-write.jsonl");
  const state = (await acpModelControl(client).read())!;
  expect(state.models.map((model) => model.id)).toContain("gemini-2.5-pro");
  expect(state.efforts).toEqual([]);
  const changing = acpModelControl(client).change({ model: "gemini-2.5-pro" });
  const request = await sent("session/set_model");
  expect(request["params"]).toEqual({ sessionId, modelId: "gemini-2.5-pro" });
  row("keeper", { jsonrpc: "2.0", method: "_keeper/selections", params: { model: "gemini-2.5-pro", mode: "default", allowAll: false } });
  row("to-client", { jsonrpc: "2.0", id: request["id"], result: {} }, { client: 1 });
  await changing;
  expect((await acpModelControl(client).read())?.current.model).toBe("gemini-2.5-pro");
});

it("offers nothing for an agent with a single model and no efforts, nor before the session is up", async () => {
  const { client } = opened("copilot-1.0.109-ask.jsonl");
  expect((await acpModelControl(client).read())?.models.map((model) => model.id)).toEqual(["auto", "deepseek-v4.1-flash"]);
  const fresh = new KeeperClient("", { connect: () => new Socket() });
  clients.push(fresh);
  expect((await acpModelControl(fresh).read())).toBeNull();
});

it("fails a change the agent refused with its own words, and one whose keeper is gone with a plain reason", async () => {
  const { client, row, sent } = opened("codex-acp-2.11.0-ask.jsonl");
  const refused = acpModelControl(client).change({ effort: "high" }).catch((error: unknown) => error);
  const request = await sent("session/set_config_option");
  row("to-client", { jsonrpc: "2.0", id: request["id"], error: { code: -32602, message: "Invalid value for reasoning_effort" } }, { client: 1 });
  expect(await refused).toEqual(new ModelChangeFailed("Invalid value for reasoning_effort"));
  client.close();
  expect(await acpModelControl(client).change({ effort: "high" }).catch((error: unknown) => error)).toEqual(new ModelChangeFailed("The agent's session is not reachable now"));
});

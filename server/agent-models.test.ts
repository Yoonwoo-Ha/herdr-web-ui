import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_MODELS_PATH, type AgentModels } from "../shared/agent-models.ts";
import { createAgentModelsHandler, LISTED_KEPT_MS, UNLISTED_KEPT_MS } from "./agent-models.ts";

function ask(handler: ReturnType<typeof createAgentModelsHandler>, query: string, method = "GET") {
  const url = new URL(`${AGENT_MODELS_PATH}${query}`, "http://localhost");
  return handler(new Request(url, { method }), url);
}

const refusal = (code: string) => ({ error: { code, message: expect.any(String) } });
const recorded = (name: string): string => readFileSync(join(import.meta.dir, "fixtures", "model-lists", name), "utf8");
const listOf = (id: string): AgentModels => ({ models: [{ id, label: id }], efforts: [] });
const nowhere = async () => null;

it("requires an agent parameter and does not accept POST", async () => {
  const handler = createAgentModelsHandler(nowhere);
  expect((await ask(handler, "")).status).toBe(400);
  const post = await ask(handler, "?agent=codex", "POST");
  expect(post.status).toBe(405);
  expect(post.headers.get("allow")).toBe("GET");
});

describe("keeping an agent's list", () => {
  let clock = 0;
  let answers: (AgentModels | null | Error)[] = [];
  let asked = 0;
  const probe = async () => {
    asked++;
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next ?? null;
  };
  const models = async (handler: ReturnType<typeof createAgentModelsHandler>, query: string) => {
    const response = await ask(handler, query);
    return response.status === 200 ? response.json() : response.status;
  };
  beforeEach(() => { clock = 0; answers = []; asked = 0; });

  it("keeps a list until it expires or again=1 asks again", async () => {
    const handler = createAgentModelsHandler(nowhere, probe, () => clock);
    answers = [listOf("old"), listOf("new"), listOf("newer")];
    expect(await models(handler, "?agent=grok")).toEqual(listOf("old"));
    expect(await models(handler, "?agent=grok")).toEqual(listOf("old"));
    expect(await models(handler, "?agent=grok&again=1")).toEqual(listOf("new"));
    clock = LISTED_KEPT_MS + 1;
    expect(await models(handler, "?agent=grok")).toEqual(listOf("newer"));
    expect(asked).toBe(3);
  });

  it("keeps a failed ask a minute, so a search or a reopened page does not start the agent again", async () => {
    const handler = createAgentModelsHandler(nowhere, probe, () => clock);
    answers = [null, listOf("recovered")];
    expect(await models(handler, "?agent=grok")).toBe(404);
    expect(await models(handler, "?agent=grok")).toBe(404);
    expect(asked).toBe(1);
    clock = UNLISTED_KEPT_MS + 1;
    expect(await models(handler, "?agent=grok")).toEqual(listOf("recovered"));
  });

  it("answers 404 for a probe that throws, and a refresh that fails drops the old list", async () => {
    const handler = createAgentModelsHandler(nowhere, probe, () => clock);
    answers = [listOf("old"), new Error("spawn failed")];
    expect(await models(handler, "?agent=grok")).toEqual(listOf("old"));
    expect(await models(handler, "?agent=grok&again=1")).toBe(404);
    expect(await models(handler, "?agent=grok")).toBe(404);
  });

  it("shares one ask between requests that overlap", async () => {
    const pending = Promise.withResolvers<AgentModels | null>();
    let calls = 0;
    const handler = createAgentModelsHandler(nowhere, () => { calls++; return pending.promise; });
    const both = Promise.all([ask(handler, "?agent=grok"), ask(handler, "?agent=grok&again=1")]);
    pending.resolve(listOf("one"));
    expect((await both).map((response) => response.status)).toEqual([200, 200]);
    expect(calls).toBe(1);
  });
});

// Executable Bun scripts with POSIX shebangs, not shell wrappers around the fake PID.
describe.skipIf(process.platform === "win32")("asking an installed agent", () => {
  let root: string, bin: string, log: string, fixture: string;
  const keys = ["HOME", "OVIS_MODEL_PROBE_FAKE_LOG", "OVIS_MODEL_PROBE_FAKE_RESULT"] as const;
  let previous: readonly (readonly [typeof keys[number], string | undefined])[];
  let handler: ReturnType<typeof createAgentModelsHandler>;
  const script = readFileSync(join(import.meta.dir, "agent-model-probe.fake.ts"), "utf8");
  const install = (name: string) => writeFileSync(join(bin, name), `#!${process.execPath}\n${script}`, { mode: 0o755 });
  const setResult = (result: object) => writeFileSync(fixture, JSON.stringify(result));
  const runs = (): { readonly pid: number; readonly cwd: string }[] => readFileSync(log, "utf8").trim().split("\n")
    .filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
  const reaped = (run: { readonly pid: number } | undefined) => {
    if (run === undefined) throw new Error("the agent did not start");
    expect(() => process.kill(run.pid, 0)).toThrow(/ESRCH/);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "agent-model-test-"));
    bin = join(root, "bin");
    log = join(root, "runs");
    fixture = join(root, "result.json");
    mkdirSync(bin);
    writeFileSync(log, "");
    previous = keys.map((key) => [key, process.env[key]]);
    Object.assign(process.env, { HOME: root, OVIS_MODEL_PROBE_FAKE_LOG: log, OVIS_MODEL_PROBE_FAKE_RESULT: fixture });
    handler = createAgentModelsHandler(async (_agent, binary) => existsSync(join(bin, binary)) ? join(bin, binary) : null);
  });

  afterEach(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("reads Codex's app server across pages with each model's efforts, from the home folder, and reaps it", async () => {
    install("codex");
    setResult({ pages: [
      { data: [{ id: "catalog-id", model: "fast", displayName: "Fast", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }], defaultReasoningEffort: "low" }, { model: "internal", hidden: true }], nextCursor: "page-1" },
      { data: [{ model: "deep", displayName: "Deep" }], nextCursor: null },
    ] });

    const response = await ask(handler, "?agent=codex");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      models: [{ id: "fast", label: "Fast", efforts: [{ id: "low", label: "low", default: true }, { id: "high", label: "high" }] }, { id: "deep", label: "Deep", efforts: [] }],
      efforts: [],
    });
    const [run] = runs();
    expect(run?.cwd).toBe(root);
    reaped(run);
  });

  it("reads a CLI's own model list and reaps it", async () => {
    install("grok");
    setResult({ cli: { output: "Default model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n" } });

    const response = await ask(handler, "?agent=grok");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ models: [{ id: "grok-4.6", label: "grok-4.6" }, { id: "grok-4.5", label: "grok-4.5" }], efforts: [] });
    reaped(runs()[0]);
  });

  it.each([
    { reason: "a failing exit status", output: "Available models:\n  * grok-4.6\n", status: 1, code: "no_model_list" },
    { reason: "an empty list", output: "Default model: grok-4.6\n", status: 0, code: "no_model_list" },
    { reason: "an empty list for want of a sign-in", output: "You are not authenticated.\n", status: 0, code: "agent_signed_out" },
    { reason: "over-limit stdout", output: `Available models:\n  * grok-4.6\n${" ".repeat(4 * 1024 * 1024)}`, status: 0, code: "no_model_list" },
  ])("answers 404 ($code) when the CLI gives $reason", async ({ output, status, code }) => {
    install("grok");
    setResult({ cli: { output, status } });

    const response = await ask(handler, "?agent=grok");

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(refusal(code));
  });

  it("answers 404 after the deadline and reaps an app server that ignores SIGTERM", async () => {
    install("codex");
    setResult({ stall: true });

    const response = await ask(handler, "?agent=codex");

    expect(response.status).toBe(404);
    expect(readFileSync(log, "utf8").trim().split("\n").at(-1)).toBe("waiting");
    reaped(runs()[0]);
  }, 22_000);

  it.each([
    { agent: "unknown-agent", code: "no_model_list" },
    { agent: "grok", code: "agent_not_installed" },
    { agent: "claude", code: "agent_not_installed" },
    { agent: "codex", code: "agent_not_installed" },
  ])("answers 404 ($code) and starts nothing when $agent has no list to ask for here", async ({ agent, code }) => {
    const response = await ask(handler, `?agent=${agent}`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(refusal(code));
    expect(runs()).toHaveLength(0);
  });

  it.each([
    { agent: "agy", binary: "agy", cli: { args: "models", output: "", stderr: recorded("agy-1.5.21-models-signed-out.stderr.txt"), status: 1 } },
    { agent: "pi", binary: "pi", cli: { args: "--list-models", output: recorded("pi-1.4.0-list-models-signed-out.txt") } },
  ])("says $agent asks for a sign-in when its CLI lists nothing for want of one", async ({ agent, binary, cli }) => {
    install(binary);
    setResult({ cli });

    const response = await ask(handler, `?agent=${agent}`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(refusal("agent_signed_out"));
    reaped(runs()[0]);
  });

  it("asks Claude Code with one initialize request on its input and no prompt", async () => {
    install("claude");
    setResult({ cli: {
      args: "-p --input-format stream-json --output-format stream-json --verbose --strict-mcp-config --settings {\"disableAllHooks\":true}",
      input: '{"type":"control_request","request_id":"ovis-models","request":{"subtype":"initialize"}}\n',
      output: recorded("claude-2.1.330-initialize-signed-out.jsonl"),
    } });

    const response = await ask(handler, "?agent=claude");

    expect(response.status).toBe(200);
    expect((await response.json()).models.map(({ id }: { id: string }) => id)).toEqual(["opus", "fable", "sonnet", "haiku"]);
    reaped(runs()[0]);
  });

});

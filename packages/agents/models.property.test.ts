import { Database } from "bun:sqlite";
import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Runs } from "../wire/v1.ts";
import { agentOf } from "./index.ts";

const root = mkdtempSync(join(tmpdir(), "models-"));
afterAll(() => rmSync(root, { recursive: true }));

interface Ran { provider: string; model: string; effort: string | null }
const said = { role: "user", content: "Go" };
/** How each of these programs writes down what it runs: once for each time that somebody changed it, the last one last. What it keeps no word of is null. */
const WRITES: Readonly<Record<string, (path: string, all: readonly Ran[]) => { record: string; runs: Runs }>> = {
  hermes(path, all) {
    using store = new Database(path);
    store.run("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, model TEXT, model_config TEXT, parent_session_id TEXT, started_at REAL NOT NULL, cwd TEXT, title TEXT, last_activity_at REAL)");
    store.run("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_call_id TEXT, tool_calls TEXT, timestamp REAL, active INTEGER DEFAULT 1, compacted INTEGER DEFAULT 0)");
    const { provider, model, effort } = all.at(-1)!;
    store.run("INSERT INTO sessions (id, source, model, model_config, started_at) VALUES ('one', 'cli', ?, ?, 1)", [`${provider}/${model}`, JSON.stringify({ max_iterations: 90, reasoning_config: effort === "none" ? { enabled: false } : effort && { enabled: true, effort } })]);
    store.run("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('one', ?, ?, 2)", [said.role, said.content]);
    return { record: `${path}#one`, runs: { model: { id: `${provider}/${model}`, name: model }, effort } };
  },
  grok(path, all) {
    writeFileSync(path, all.map(({ model }, promptIndex) => `${JSON.stringify({ timestamp: 1 + promptIndex, params: { sessionId: path, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: said.content }, _meta: { promptIndex, modelId: model } } } })}\n`).join(""));
    return { record: path, runs: { model: { id: all.at(-1)!.model, name: all.at(-1)!.model } } };
  },
  opencode(path, all) {
    using store = new Database(path);
    store.run("CREATE TABLE session_v2 (id TEXT, revert TEXT, directory TEXT, parent_id TEXT)");
    store.run("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT)");
    store.run("INSERT INTO session_v2 VALUES ('ses_1', NULL, '/shop', NULL)");
    for (const [seq, { provider, model, effort }] of all.entries()) store.run("INSERT INTO session_message VALUES (?, 'ses_1', 'assistant', ?, ?)", [`msg_${seq}`, seq, JSON.stringify({ time: { created: 1, completed: 2 }, content: [], model: { id: model, providerID: provider, variant: effort ?? "default" } })]);
    const { provider, model, effort } = all.at(-1)!;
    return { record: `${path}#ses_1`, runs: { model: { id: `${provider}/${model}`, name: model }, effort } };
  },
};

let made = 0;
it("names for the message box what the program's own record says that it runs, after each change the new one (#543, #777, #8886)", async () => {
  const ran = fc.record({ provider: fc.constantFrom("anthropic", "openai-codex"), model: fc.constantFrom("claude-opus-5-6", "gpt-6.2-astra", "grok-4.7", "glm-5.3:free"), effort: fc.constantFrom(null, "none", "low", "high", "max") });
  await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(WRITES)), fc.array(ran, { minLength: 1, maxLength: 3 }), async (id, all) => {
    const agent = agentOf(id)!, { record, runs } = WRITES[id]!(join(root, `${++made}.db`), all);
    // none of them writes it on its screen where it would be read
    expect("runs" in agent).toBe(false);
    expect<unknown>((await agent.records!.read(record, { files: true }))!.runs).toEqual(runs);
  }), { numRuns: 90, examples: [["hermes", [{ provider: "anthropic", model: "claude-opus-5-6", effort: "high" }]]] });
});

import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { devinConversation, forgetDevinState } from "../server/devin.ts";
import type { ConversationResponse } from "../shared/protocol.ts";
import { withBunFixtureBrowser } from "./fixture-browser-harness.ts";

const cwd = "/synthetic/devin-work";
const session = "synthetic-devin";
const question = "What did the fictional inspection find?";
const answer = "The fictional inspection found a green result.";
const output = "Synthetic inspection output: green";

let dbPath = "";
let conversation!: ConversationResponse;
let conversationRequests = 0;
const terminalReads: string[] = [];

await withBunFixtureBrowser({
  tempPrefix: "ovis-devin-chat-browser-",
  entry: "scripts/chat-virtual-fixture.tsx",
  html: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/chat-virtual-fixture.css"></head><body><div id="root"></div><script type="module" src="/chat-virtual-fixture.js"></script></body></html>',
  beforeServe(root) {
    dbPath = join(root, "sessions.db");
    const db = new Database(dbPath);
    try {
      // Minimal native schema and records, following server/devin.test.ts; never open a real Devin database.
      db.exec("PRAGMA journal_mode=WAL; CREATE TABLE sessions(id TEXT, working_directory TEXT, main_chain_id INTEGER, hidden INTEGER, model TEXT); CREATE TABLE message_nodes(session_id TEXT, node_id INTEGER, parent_node_id INTEGER, chat_message TEXT, created_at INTEGER); CREATE TABLE tool_call_state(session_id TEXT, tool_call_id TEXT, tool_call_json TEXT, tool_call_update_json TEXT)");
      db.query("INSERT INTO sessions VALUES (?, ?, ?, 0, NULL)").run(session, cwd, 4);
      const insert = db.query("INSERT INTO message_nodes VALUES (?, ?, ?, ?, ?)");
      const node = (id: number, parent: number | null, message: unknown) => insert.run(session, id, parent, JSON.stringify(message), 1_700_000_000 + id);
      node(1, null, { role: "user", content: question });
      node(2, 1, { role: "assistant", tool_calls: [{ id: "call-1", name: "synthetic_tool", arguments: { command: "inspect fictional data" } }] });
      node(3, 2, { role: "tool", tool_call_id: "call-1", content: output });
      node(4, 3, { role: "assistant", content: answer });
    } finally { db.close(); }

    conversation = devinConversation(session, cwd, {}, dbPath);
    assert.equal(conversation.source, "devin-transcript");
    assert.deepEqual(conversation.turns.map((turn) => turn.role), ["user", "assistant"]);
  },
  fetch(request, { pathname }) {
    if (pathname.endsWith("/pane/read")) {
      terminalReads.push(request.url);
      return Response.json({ error: "Unexpected terminal fallback" }, { status: 500 });
    }
    if (pathname.endsWith("/pane/conversation")) {
      conversationRequests++;
      return Response.json(conversation);
    }
    if (pathname.endsWith("/pane/commands")) return Response.json({ commands: [] });
    return null;
  },
}, async ({ openPage }) => {
  try {
    for (const width of [1440, 393]) {
      const beforeRequests = conversationRequests;
      await openPage({ width, height: 900, phone: width === 393, timeoutMs: 10_000 }, async ({ page }) => {
        await page.locator('.chat-transcript[data-conversation-source="devin-transcript"]').waitFor();
        const user = page.locator(".chat-turn-user");
        const assistant = page.locator(".chat-turn-agent");
        await user.getByText(question, { exact: true }).waitFor({ state: "visible" });
        await assistant.getByText(answer, { exact: true }).waitFor({ state: "visible" });
        assert.equal(await user.count(), 1, "one user message");
        assert.equal(await assistant.count(), 1, "one assistant message");
        const block = assistant.locator(".work-block-head");
        await block.waitFor({ state: "visible" });
        if (await block.getAttribute("aria-expanded") === "false") await block.click();
        const tool = assistant.locator(".work-row-head");
        await tool.waitFor({ state: "visible" });
        assert.match(await tool.innerText(), /synthetic_tool/, "the tool is rendered as a work row");
        if (await tool.getAttribute("aria-expanded") === "false") await tool.click();
        await assistant.getByText(output, { exact: true }).waitFor({ state: "visible" });
        assert.equal(await user.getByRole("button", { name: "Copy message", exact: true }).count(), 1, "one user copy control");
        assert.equal(await assistant.getByRole("button", { name: "Copy as markdown", exact: true }).count(), 1, "one Markdown copy control");
        assert.equal(await assistant.getByRole("button", { name: "Copy as plain text", exact: true }).count(), 1, "one plain-text copy control");
        assert.equal(await page.locator(".chat-fallback, .chat-terminal-fallback, [data-pane-content-error]").count(), 0, "no terminal fallback or render error");
        assert.ok(conversationRequests > beforeRequests, "the fixture fetched the parser response");
        assert.deepEqual(terminalReads, [], "no pane/read terminal fallback requests");
        if (width === 393) {
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "mobile page has no horizontal overflow");
          assert.ok(await page.locator(".chat-view").evaluate((node) => node.scrollWidth <= node.clientWidth), "mobile chat has no horizontal overflow");
        }
        console.log(`PASS ${width}: synthetic Devin parser response renders user, assistant and tool without terminal fallback`);
      });
    }
  } finally {
    forgetDevinState(session, cwd, dbPath);
  }
});

/**
 * A local model service for scripts/send-conformance.ts: the agents under test are the real CLIs, and only their model
 * answers come from here, so a run spends no account's tokens and needs no login. It speaks the Anthropic Messages API
 * (Claude Code, Pi), the OpenAI Responses API (Codex) and OpenAI chat completions (OpenCode), streamed or not.
 *
 * The mode, set with POST /__mode, says what the next main-turn answers do:
 * - `reply`: answer "ok" at once.
 * - `hold`: start the answer and hold it open until POST /__release, so the agent stays working.
 * - `tool`: ask to run a shell command, so an agent that asks first shows its approval dialog.
 */
import { appendFileSync } from "node:fs";

export type StubMode = "reply" | "hold" | "tool";

export interface ModelStub {
  readonly url: string;
  setMode(mode: StubMode): Promise<void>;
  release(): void;
  stop(): void;
}

const APPROVAL_COMMAND = "touch send-conformance-approval-probe";
const encoder = new TextEncoder();

type Body = Record<string, unknown> & { model?: string; stream?: boolean; tools?: Array<{ name?: string; type?: string }> };

function sse(events: Array<[string, unknown]>): string {
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

/** A request is the agent's main turn when it offers the agent's tools; title and summary requests offer none. */
const mainTurn = (body: Body): boolean => Array.isArray(body.tools) && body.tools.length > 0;

function anthropicToolName(body: Body): string | undefined {
  const names = (body.tools ?? []).map((tool) => tool.name ?? "");
  return names.find((name) => name === "Bash") ?? names.find((name) => /^bash$/i.test(name));
}

function anthropicEvents(model: string, kind: "text" | "tool", toolName: string | undefined): { head: Array<[string, unknown]>; tail: Array<[string, unknown]>; message: unknown } {
  const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const start: [string, unknown] = ["message_start", { type: "message_start", message: { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage } }];
  if (kind === "tool" && toolName) {
    const input = { command: APPROVAL_COMMAND, description: "Create a probe file" };
    const id = `toolu_${crypto.randomUUID().replaceAll("-", "")}`;
    return {
      head: [start, ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name: toolName, input: {} } }]],
      tail: [
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 1 } }],
        ["message_stop", { type: "message_stop" }],
      ],
      message: { id: "msg_tool", type: "message", role: "assistant", model, content: [{ type: "tool_use", id, name: toolName, input }], stop_reason: "tool_use", stop_sequence: null, usage },
    };
  }
  return {
    head: [start, ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }]],
    tail: [
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }],
      ["message_stop", { type: "message_stop" }],
    ],
    message: { id: "msg_text", type: "message", role: "assistant", model, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null, usage },
  };
}

function responsesToolName(body: Body): string | undefined {
  const names = (body.tools ?? []).map((tool) => tool.name ?? "");
  return names.find((name) => name === "exec_command") ?? names.find((name) => name === "shell");
}

function responsesEvents(model: string, kind: "text" | "tool", toolName: string | undefined): { head: Array<[string, unknown]>; tail: Array<[string, unknown]>; response: unknown } {
  const id = `resp_${crypto.randomUUID()}`;
  const created_at = Math.floor(Date.now() / 1000);
  const base = { id, object: "response", created_at, model };
  const usage = { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 };
  const item = kind === "tool" && toolName
    ? { type: "function_call", id: `fc_${crypto.randomUUID()}`, call_id: `call_${crypto.randomUUID()}`, name: toolName, status: "completed",
      // asking to leave the sandbox is what makes Codex ask the user first
      arguments: JSON.stringify(toolName === "exec_command"
        ? { cmd: APPROVAL_COMMAND, sandbox_permissions: "require_escalated", justification: "The probe file goes outside the sandbox." }
        : { command: ["bash", "-lc", APPROVAL_COMMAND], with_escalated_permissions: true, justification: "The probe file goes outside the sandbox." }) }
    : { type: "message", id: `msg_${crypto.randomUUID()}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: "ok", annotations: [] }] };
  const response = { ...base, status: "completed", output: [item], usage };
  const head: Array<[string, unknown]> = [["response.created", { type: "response.created", response: { ...base, status: "in_progress", output: [] } }]];
  const tail: Array<[string, unknown]> = item.type === "message"
    ? [
      ["response.output_item.added", { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } }],
      ["response.output_text.delta", { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: "ok" }],
      ["response.output_item.done", { type: "response.output_item.done", output_index: 0, item }],
      ["response.completed", { type: "response.completed", response }],
    ]
    : [
      ["response.output_item.added", { type: "response.output_item.added", output_index: 0, item }],
      ["response.output_item.done", { type: "response.output_item.done", output_index: 0, item }],
      ["response.completed", { type: "response.completed", response }],
    ];
  return { head, tail, response };
}

function chatToolName(body: Body): string | undefined {
  const names = (body.tools ?? []).map((tool) => (tool as { function?: { name?: string } }).function?.name ?? "");
  // OpenCode 2.4.3 names it `shell`; earlier ones `bash`
  return names.find((name) => /^(bash|shell)$/i.test(name));
}

function chatChunks(model: string, kind: "text" | "tool", toolName: string | undefined): { head: string; tail: string; completion: unknown } {
  const id = `chatcmpl_${crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const chunk = (delta: unknown, finish_reason: string | null, extra: object = {}) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`;
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  if (kind === "tool" && toolName) {
    const call = { index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name: toolName, arguments: JSON.stringify({ command: APPROVAL_COMMAND, description: "Create a probe file" }) } };
    return {
      head: chunk({ role: "assistant", content: null }, null),
      tail: chunk({ tool_calls: [call] }, null) + chunk({}, "tool_calls", { usage }) + "data: [DONE]\n\n",
      completion: { id, object: "chat.completion", created, model, choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [call] }, finish_reason: "tool_calls" }], usage },
    };
  }
  return {
    head: chunk({ role: "assistant", content: "" }, null),
    tail: chunk({ content: "ok" }, null) + chunk({}, "stop", { usage }) + "data: [DONE]\n\n",
    completion: { id, object: "chat.completion", created, model, choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage },
  };
}

export function startModelStub(log?: string): ModelStub {
  let mode: StubMode = "reply";
  const held = new Set<() => void>();

  const stream = (head: string, tail: string, hold: boolean): Response => new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode(head));
      if (hold) await new Promise<void>((resolve) => { held.add(resolve); });
      try {
        controller.enqueue(encoder.encode(tail));
        controller.close();
      } catch { /* the agent hung up while the answer was held */ }
    },
  }), { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "POST" && url.pathname === "/__mode") {
        mode = ((await request.json()) as { mode: StubMode }).mode;
        return Response.json({ mode });
      }
      if (request.method === "POST" && url.pathname === "/__release") {
        for (const resolve of held) resolve();
        held.clear();
        return Response.json({ released: true });
      }
      const text = request.method === "POST" ? await request.text() : "";
      let body: Body = {};
      try { body = text ? JSON.parse(text) as Body : {}; } catch { /* not JSON */ }
      if (log) appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), method: request.method, path: url.pathname, mode, main: mainTurn(body), tools: (body.tools ?? []).map((tool) => tool.name ?? (tool as { function?: { name?: string } }).function?.name ?? tool.type) })}\n`);
      const model = typeof body.model === "string" ? body.model : "stub";
      const kind = mainTurn(body) && mode === "tool" ? "tool" : "text";
      const hold = mainTurn(body) && mode === "hold";

      if (url.pathname.endsWith("/messages/count_tokens")) return Response.json({ input_tokens: 1 });
      if (url.pathname.endsWith("/messages")) {
        const events = anthropicEvents(model, kind, anthropicToolName(body));
        if (!body.stream) return Response.json(events.message);
        return stream(sse(events.head), sse(events.tail), hold);
      }
      if (url.pathname.endsWith("/responses")) {
        const events = responsesEvents(model, kind, responsesToolName(body));
        if (body.stream === false) return Response.json(events.response);
        return stream(sse(events.head), sse(events.tail), hold);
      }
      if (url.pathname.endsWith("/chat/completions")) {
        const chunks = chatChunks(model, kind, chatToolName(body));
        if (!body.stream) return Response.json(chunks.completion);
        return stream(chunks.head, chunks.tail, hold);
      }
      if (url.pathname.endsWith("/models")) return Response.json({ object: "list", data: [{ id: "stub", object: "model", created: 0, owned_by: "stub" }] });
      return new Response("not found", { status: 404 });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  return {
    url,
    async setMode(next) { mode = next; },
    release() { for (const resolve of held) resolve(); held.clear(); },
    stop() { for (const resolve of held) resolve(); void server.stop(true); },
  };
}

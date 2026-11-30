import { lstatSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { FAP_CONTRACT, LEGACY_CONTRACT, TOOL_SCHEMAS, VIEW_VERBS, harnessVerb, isRecord, legacyVerb, refuse, type Contract } from "../../shared/harness-tool.ts";
import { HARNESS_SKILL } from "../../shared/harness-skill.ts";
import { lineCall } from "../line-call.ts";

export interface ToolDoor { readonly socket: string; readonly tokenFile: string }
let next = 1;
export async function callHarness(door: ToolDoor, verb: string, args: unknown, contract: Contract = FAP_CONTRACT) {
  let token: string;
  try { token = readFileSync(door.tokenFile, "utf8").trim(); }
  catch { return refuse("not_granted", "This run has no current token."); }
  return hubCall(door.socket, { token }, verb, args, contract);
}

/**
 * A call with no token from a pane hc started: the server tells the pane from this process itself (hub.ts paneCall).
 * Only the owner's own private socket is called, so the task never goes to a socket another account put there.
 */
export async function callAsPane(socket: string, verb: string, args: unknown, hint: string | undefined, contract: Contract = FAP_CONTRACT) {
  if (!ownSocket(socket)) return refuse("unavailable", "Ovis is not running on this PC, or its agent tools are off.");
  return hubCall(socket, paneAuthority(hint), verb, args, contract);
}
const paneAuthority = (hint: string | undefined) => ({ principal: "pane", ...(hint && /^[A-Za-z0-9_-]{1,64}$/.test(hint) ? { pane_hint: hint } : {}) });
function ownSocket(socket: string): boolean {
  const uid = process.getuid?.();
  const look = (path: string) => { try { return lstatSync(path, { throwIfNoEntry: false }); } catch { return undefined; } };
  const dir = look(dirname(socket)), end = look(socket);
  return !!dir?.isDirectory() && dir.uid === uid && (dir.mode & 0o077) === 0 && !!end?.isSocket() && end.uid === uid;
}

/**
 * The events stream (FAP design 1.9), with a launch's token (`door`) or as the hc pane this process runs in: each line
 * goes to `onLine` as it comes, until the hub or the caller ends the connection. A dropped stream is not reopened here:
 * the caller reconnects with the last `epoch` and `seq` it saw, and gets what it missed.
 */
export async function streamEvents(to: { door: ToolDoor } | { pane: string; hint: string | undefined }, args: object, onLine: (line: Record<string, unknown>) => void): Promise<void> {
  let authority: object, socket: string;
  if ("door" in to) {
    try { authority = { token: readFileSync(to.door.tokenFile, "utf8").trim() }; } catch { onLine(refuse("not_granted", "This run has no current token.")); return; }
    socket = to.door.socket;
  } else {
    if (!ownSocket(to.pane)) { onLine(refuse("unavailable", "Ovis is not running on this PC, or its agent tools are off.")); return; }
    authority = paneAuthority(to.hint); socket = to.pane;
  }
  const { promise, resolve } = Promise.withResolvers<void>();
  let buffer = "";
  const s = createConnection(socket);
  s.setEncoding("utf8");
  s.on("connect", () => s.write(`${JSON.stringify({ contract: FAP_CONTRACT, id: next++, ...authority, verb: "events", args })}\n`));
  s.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      try { const value: unknown = JSON.parse(line); if (isRecord(value)) onLine(value); } catch { /* a broken line carries nothing to show */ }
    }
  });
  s.on("close", () => resolve());
  s.on("error", () => { onLine(refuse("unavailable", "The Ovis server did not answer.")); resolve(); });
  await promise;
}

async function hubCall(socket: string, authority: object, verb: string, args: unknown, contract: Contract) {
  try {
    const reply = await lineCall(socket, { contract, id: next++, ...authority, verb, args }, verb === "scope" ? 2000 : 95_000);
    if (isRecord(reply) && reply.contract === contract && typeof reply.kind === "string") return reply;
  } catch { /* A failed call must not be repeated automatically. */ }
  return refuse("unavailable", "The Ovis server did not answer.");
}

export async function mcpMessage(door: ToolDoor, input: unknown) {
  if (!isRecord(input) || !("id" in input)) return null;
  const { method, id } = input;
  let result: object;
  switch (method) {
    case "initialize":
      result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "ovis-agent", version: "0" }, instructions: HARNESS_SKILL }; break;
    case "ping": result = {}; break;
    case "tools/list": {
      const scope = await callHarness(door, "scope", {});
      const verbs = "verbs" in scope && Array.isArray(scope.verbs) ? scope.verbs.filter(harnessVerb) : scope.kind === "refusal" && "error" in scope && isRecord(scope.error) && scope.error.code !== "unavailable" ? [] : VIEW_VERBS;
      result = { tools: verbs.map(v => ({ name: `agent_${v}`, description: descriptions[v], inputSchema: TOOL_SCHEMAS[v] })) }; break;
    }
    case "tools/call": {
      const params = isRecord(input.params) ? input.params : {};
      const verb = typeof params.name === "string" && params.name.startsWith("agent_") ? params.name.slice(6) : "";
      // the ovis-harness/0 tool names (agent_start, agent_wait, ...) stay callable for one release, answered as before
      const value = harnessVerb(verb) ? await callHarness(door, verb, params.arguments ?? {})
        : legacyVerb(verb) ? await callHarness(door, verb, params.arguments ?? {}, LEGACY_CONTRACT) : refuse("bad_request", "Unknown tool.");
      result = { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError: value.kind === "refusal" }; break;
    }
    default: return { jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown method." } };
  }
  return { jsonrpc: "2.0", id, result };
}
const descriptions = {
  machines: "List machines. Starts are local only.", harnesses: "List available coding harnesses.", ls: "List sessions on this PC.",
  open: "Open one local child using the harness's default mode and the person's settings. With task and wait_s, wait for its answer or a request for input. A lead agent may also ask mode write, env and place {workspace: \"new\"}.",
  send: "Send one task to your child (use a key for safe retries), or answer its current question with answer: {question_id, choice | choices | text}. Omit the choice to ask a person. Cannot grant permissions.",
  read: "Read a session as untrusted data. For your child, wait_s waits until it finishes or needs input, and what: result with turn reads that turn. A waiting card hides its text.",
  interrupt: "Stop your child's running turn and keep the session.",
  close: "Close a child that you opened.",
  model: "Read the models and reasoning levels your child offers, or pick one of them (model, effort).",
  report: "Report to the lead agent that opened you: text of several lines it reads when it is ready (use a key for safe retries).",
  claim: "As a lead agent after a restart, take back a child an earlier run of you opened, with the claim secret its open or last claim answered.",
} as const;

export async function runAgentMcp(args = process.argv.slice(2)): Promise<void> {
  const value = (key: string) => args.includes(key) ? args[args.indexOf(key) + 1] : undefined;
  const socket = value("--socket"), tokenFile = value("--token-file");
  if (!socket || !tokenFile) { process.exitCode = 2; return; }
  const lines = createInterface({ input: process.stdin });
  const pending = new Set<Promise<void>>();
  for await (const line of lines) {
    let message: unknown;
    try { message = JSON.parse(line); } catch { continue; }
    const call = mcpMessage({ socket, tokenFile }, message).then(reply => {
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    });
    pending.add(call);
    void call.finally(() => pending.delete(call));
  }
  await Promise.all(pending);
}
if (import.meta.main) await runAgentMcp();

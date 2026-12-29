import { appendFileSync, existsSync, mkdirSync, readFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * A stand-in for Codex as Collie starts it: `codex app-server` with lines of JSON (packages/api/speaks-codex.ts). What it says and in
 * which order was written down from the real 0.180.0 on 28 December 2026, with a made-up model behind that; so were the lines of its
 * record. It has the tools that Ovis gives it, and `exec` beside them where ~/codex-extra is there. Signed out where
 * ~/codex-signed-out is; where ~/codex-provider is, it goes by a provider that asks for the variable named in there, and its settings have keys in them. What it hears goes into ~/stand-in.jsonl, as that of its brother (./collie.claude.ts).
 *
 * A word in brackets says what it is to do with a message: [run] wants to take the folder build away, [slow] to run what says
 * something, waits for ~/go-on and says more.
 */
interface Params { threadId?: string; turnId?: string; ephemeral?: boolean; input?: { text: string }[]; dynamicTools?: { name: string }[]; config?: { mcp_servers?: object; model_providers?: Record<string, { base_url: string }> } }
interface Line { id?: string | number; method?: string; params?: Params; result?: { success: boolean; contentItems: { text: string }[] } }

const HOME = homedir(), [first, second] = process.argv.slice(2), MODEL = "gpt-6.3-astra";
const note = (what: object): void => appendFileSync(join(HOME, "stand-in.jsonl"), `${JSON.stringify({ at: Date.now(), pid: process.pid, codex: true, ...what })}\n`);
if (first === "--version") { console.log("codex-cli 0.180.0"); process.exit(0); }
if (first === "login" && second === "status") process.exit(1);
const provider = join(HOME, "codex-provider"), needs = existsSync(provider) ? readFileSync(provider, "utf8").trim() : null;
if (first === "debug" && second === "models") { console.log(JSON.stringify({ models: [{ slug: MODEL, tool_mode: "code_mode_only" }] })); process.exit(0); }
if (first !== "app-server") { console.error("The stand-in is an app-server alone"); process.exit(2); }

const say = (line: object): void => { for (let rest = Buffer.from(`${JSON.stringify(line)}\n`); rest.length > 0;) rest = rest.subarray(writeSync(1, rest)); };
const day = new Date().toISOString().slice(0, 10), records = join(HOME, ".codex/sessions", ...day.split("-"));
/** Also of a thread that was begun on another day. */
const pathOf = (thread: string): string => { const root = join(HOME, ".codex/sessions"), [known] = existsSync(root) ? new Bun.Glob(`*/*/*/rollout-*-${thread}.jsonl`).scanSync(root) : []; return known ? join(root, known) : join(records, `rollout-${day}T00-00-00-${thread}.jsonl`); };
let ordinal = 0;
const keep = (type: string, payload: object): void => appendFileSync(pathOf(thread), `${JSON.stringify({ timestamp: new Date().toISOString(), ordinal: ordinal++, type, payload })}\n`);
const RULES = { model: MODEL, approvalPolicy: "untrusted", sandbox: { type: "readOnly", networkAccess: false }, activePermissionProfile: { id: "collie", extends: null } };
let thread = "", looks = "", counts: { url: string; tools: object[] } | undefined, turn: { id: string; stops: AbortController } | undefined, calls = 0;
const answers = new Map<string | number, (said: string) => void>();
const on = (method: string, params: object): void => say({ method, params: { threadId: thread, ...params } });

async function call(turnId: string, command: string): Promise<string> {
  const id = calls++, callId = `call_${crypto.randomUUID().slice(0, 8)}`, given = { command, why: command.startsWith("rm") ? "만든 것을 치우려고요" : "한 줄씩 말해 보기" }, { promise, resolve } = Promise.withResolvers<string>();
  keep("response_item", { type: "function_call", id: `fc_${callId}`, name: "run", arguments: JSON.stringify(given), call_id: callId });
  answers.set(id, resolve);
  say({ id, method: "item/tool/call", params: { threadId: thread, turnId, callId, namespace: null, tool: "run", arguments: given } });
  const said = await promise;
  keep("response_item", { type: "function_call_output", call_id: callId, output: said });
  return said;
}
async function takes(text: string): Promise<void> {
  const mine = turn = { id: crypto.randomUUID(), stops: new AbortController() }, stopped = new Promise<null>((resolve) => { mine.stops.signal.addEventListener("abort", () => resolve(null)); });
  note({ heard: text });
  on("turn/started", { turn: { id: mine.id } });
  keep("event_msg", { type: "task_started", turn_id: mine.id });
  keep("turn_context", { model: MODEL, effort: "low", cwd: process.cwd() });
  keep("response_item", { type: "message", role: "user", content: [{ type: "input_text", text }] });
  const command = text.includes("[run]") ? "rm -r build" : text.includes("[slow]") ? "echo 첫 줄; while [ ! -e ~/go-on ]; do sleep 0.1; done; echo 둘째 줄" : null;
  const came = command === null ? "" : await Promise.race([call(mine.id, command), stopped]);
  if (came !== null) {
    const id = `msg_${crypto.randomUUID().slice(0, 8)}`, words = command === null ? `코덱스가 들은 말: ${text}` : `명령의 답: ${came.trim() || "없음"}`;
    on("item/started", { item: { type: "agentMessage", id } });
    for (const delta of words.match(/\S+\s*/g) ?? []) on("item/agentMessage/delta", { itemId: id, delta });
    keep("response_item", { type: "message", id, role: "assistant", content: [{ type: "output_text", text: words }], phase: "final_answer" });
    on("item/completed", { item: { type: "agentMessage", id } });
  }
  keep("event_msg", came === null ? { type: "turn_aborted", turn_id: mine.id, reason: "interrupted" } : { type: "task_complete", turn_id: mine.id });
  on("turn/completed", { turn: { id: mine.id } });
}

for await (const line of console) {
  const { id, method, params = {}, result } = JSON.parse(line) as Line, tell = (result: object): void => say({ id, result });
  if (method === undefined) { answers.get(id!)?.(result?.contentItems[0]?.text ?? "No tool"); answers.delete(id!); continue; }
  if (method === "initialize") tell({ userAgent: "stand-in" });
  else if (method === "config/read") tell({ config: { mcp_servers: needs ? { "the shop": { command: "sh", env: { KEY: "MADE-UP-SECRET-1" } } } : {}, ...needs && { model_provider: "mine", model_providers: { other: { env_key: "NOT_THIS" }, mine: { name: "mi}ne", env_key: needs, experimental_bearer_token: "MADE-UP-SECRET-2" } } } } });
  else if (method === "account/read") tell({ account: !needs && !existsSync(join(HOME, "codex-signed-out")) ? { type: "chatgpt" } : null, requiresOpenaiAuth: !needs });
  else if (method === "thread/start" && params.ephemeral) {
    looks = crypto.randomUUID();
    counts = { url: params.config!.model_providers!["ovis_looks"]!.base_url, tools: params.dynamicTools ?? [] };
    tell({ thread: { id: looks }, ...RULES });
  } else if (method === "thread/start") {
    note({ servers: params.config?.mcp_servers, ...needs && { hasKey: Boolean(process.env[needs]) } });
    thread = crypto.randomUUID();
    mkdirSync(records, { recursive: true });
    keep("session_meta", { id: thread, session_id: thread, timestamp: new Date().toISOString(), cwd: process.cwd(), originator: "ovis", cli_version: "0.180.0", source: "vscode" });
    tell({ thread: { id: thread, path: pathOf(thread) }, ...RULES });
  } else if (method === "thread/resume") {
    if (!existsSync(pathOf(params.threadId!))) { say({ id, error: { code: -32600, message: `no rollout found for thread id ${params.threadId}` } }); continue; }
    thread = params.threadId!;
    ordinal = readFileSync(pathOf(thread), "utf8").split("\n").length;
    tell({ thread: { id: thread, path: pathOf(thread) }, ...RULES });
  } else if (method === "turn/start" && params.threadId === looks) {
    tell({ turn: { id: crypto.randomUUID() } });
    const tools = [{ type: "namespace", name: "message_user", tools: [{ name: "request_user_input" }] }, { type: "namespace", name: "functions", tools: [...counts!.tools, ...existsSync(join(HOME, "codex-extra")) ? [{ name: "exec" }] : []] }];
    void fetch(`${counts!.url}/responses`, { method: "POST", body: JSON.stringify({ model: MODEL, input: [{ type: "additional_tools", tools }] }) }).catch(() => {});
  } else if (method === "turn/start") {
    const text = params.input?.[0]?.text ?? "";
    void takes(text);
    tell({ turn: { id: turn!.id } });
  } else if (method === "turn/interrupt") { tell({}); turn?.stops.abort(); } else if (id !== undefined) say({ id, error: { code: -32601, message: `The stand-in knows no ${method}` } });
}

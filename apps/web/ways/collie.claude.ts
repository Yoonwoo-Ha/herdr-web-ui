import { appendFileSync, existsSync, mkdirSync, read, readFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

/**
 * A stand-in for Claude Code as Collie starts it: `claude -p` with stream-json in and out (apps/web/ways/collie.ts). What it says and in
 * which order was written down from the real 2.1.358 on 26 December 2026, with a made-up model behind that: the lines of an answer, of
 * one permission and of two at once, of a stop in either, of a line it cannot read (it ends), of `/clear`, and of nobody signed in (an answer like
 * any other, but for `is_error`). It keeps the conversation where the real one does, and goes on with it by --resume.
 *
 * A word in brackets says what it is to do with a message: [half] waits in the middle of its answer for ~/go-on, [long] talks for a
 * minute, [deaf] too and reads nothing before ~/hears is there, [dead] says half and does nothing any more, not even for a signal, [ask] asks for one permission, [look] for one to look at a folder, [two] for two at once, [die] asks and
 * ends once ~/die is there, [choose] asks two things of its own, [first] says what it was told first. What it hears and does goes
 * into ~/stand-in.jsonl.
 *
 * [note] looks at a folder and notes two things, [only] says something and notes one, [mull] thinks and notes one.
 *
 * [hand] hands work to another agent with the tool that Ovis offers. That one is this stand-in too, begun in a terminal with its work
 * as the last word: it is at it until ~/work-done is there, says two drafts are made, and stays.
 */
interface Given { behavior?: string; message?: string; updatedInput?: { answers?: Record<string, string> } }
/** A line that comes in, by its `type`. */
type Line =
  | { type: "user"; message: { content: string | { text?: string }[] } }
  | { type: "control_response"; response: { request_id: string; response?: Given & { mcp_response?: { result?: { isError?: boolean; content?: { text: string }[] } } } } }
  | { type: "control_request"; request_id: string; request: { subtype: string } };

const HOME = homedir(), args = process.argv.slice(2), after = (name: string): string | undefined => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const note = (what: object): void => appendFileSync(join(HOME, "stand-in.jsonl"), `${JSON.stringify({ at: Date.now(), pid: process.pid, ...what })}\n`);
const signedIn = (): boolean => !existsSync(join(HOME, "signed-out"));
note({ args });

if (args.includes("--version") || args.includes("-v")) { console.log("2.1.358 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") {
  if (args[1] === "status") console.log(JSON.stringify({ loggedIn: signedIn(), authMethod: signedIn() ? "claude.ai" : "none", apiProvider: "firstParty" }, null, 2));
  process.exit(signedIn() ? 0 : 1);
}
const isHired = !args.includes("-p");
if (!isHired && (after("--input-format") !== "stream-json" || after("--output-format") !== "stream-json")) { console.error("The stand-in speaks stream-json alone"); process.exit(2); }

const folder = process.cwd(), recordOf = (session: string): string => join(process.env["CLAUDE_CONFIG_DIR"] ?? join(HOME, ".claude"), "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"), `${session}.jsonl`);
let session = after("--resume") ?? after("-r") ?? after("--session-id") ?? crypto.randomUUID(), record = recordOf(session);
if ((after("--resume") ?? after("-r")) !== undefined && !existsSync(record)) { note({ lost: session }); console.error(`No conversation found with session ID: ${session}`); process.exit(1); }
mkdirSync(dirname(record), { recursive: true });
const before = existsSync(record) ? readFileSync(record, "utf8").split("\n").filter(Boolean) : [], told: string[] = before.flatMap((line) => { const one = JSON.parse(line) as Line; return one.type === "user" && typeof one.message.content === "string" ? [one.message.content] : []; });

let parent: string | null = null;
const put = (line: object): void => { for (let rest = Buffer.from(`${JSON.stringify({ ...line, session_id: session, uuid: crypto.randomUUID() })}\n`); rest.length > 0;) rest = rest.subarray(writeSync(1, rest)); };
const keep = (type: "user" | "assistant", message: object, more: object = {}): void => {
  const uuid = crypto.randomUUID();
  appendFileSync(record, `${JSON.stringify({ parentUuid: parent, isSidechain: false, type, message, uuid, timestamp: new Date().toISOString(), ...more, userType: "external", entrypoint: "sdk-cli", cwd: folder, sessionId: session, version: "2.1.358", gitBranch: "" })}\n`);
  parent = uuid;
};
if (isHired) {
  const work = args.at(-1) ?? "", pane_id = process.env["HERDR_PANE_ID"], socket = process.env["HERDR_SOCKET_PATH"];
  const report = async (state: "working" | "idle", more: object = {}): Promise<void> => {
    if (socket && pane_id) {
      const { promise, resolve, reject } = Promise.withResolvers<void>(), line = JSON.stringify({ id: "1", method: "pane.report_agent", params: { pane_id, source: "way", agent: "claude", state, ...more } });
      const connection = await Bun.connect({ unix: socket, socket: { open: (it) => { it.write(`${line}\n`); }, data: () => resolve(), error: (_, error) => reject(error), close: () => reject(new Error("herdr closed without an answer")) } });
      await promise;
      connection.end();
    }
    else process.stdout.write(`\x1b]7501;state=${state}:app=claude-code\x1b\\`);
  };
  note({ hired: work, folder });
  console.log(`❯ ${work}\n`);
  keep("user", { role: "user", content: work });
  await report("working");
  // the runtime hears which conversation it is only after a while, as with the real one
  await Bun.sleep(3_000);
  await report("working", { agent_session_id: session });
  while (!existsSync(join(HOME, "work-done"))) await Bun.sleep(50);
  console.log("● 초안 두 개를 만들었습니다.\n");
  keep("assistant", { id: "msg_hired", type: "message", role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text: "초안 두 개를 만들었습니다." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 5, output_tokens: 9 } });
  await report("idle", { agent_session_id: session });
  await Bun.sleep(600_000);
}
const event = (event: object): void => put({ type: "stream_event", event, parent_tool_use_id: null });
/** What it says in its record in the place of an answer that never came, once it goes on with the conversation. */
let owes = before.length > 0 && (JSON.parse(before.at(-1)!) as Line).type === "user";
/** One message of the assistant, whole, as the program and its record have it once its words are over. */
const assistant = (id: string, content: object, more: object = {}): void => {
  const message = { id, type: "message", role: "assistant", model: "claude-opus-5-6", content: [content], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } };
  put({ type: "assistant", message, parent_tool_use_id: null, ...more });
  keep("assistant", message);
};
const user = (content: object[], more: object = {}): void => { put({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, ...more }); keep("user", { role: "user", content }); };
const result = (text: string | null, more: object = {}): void => {
  put({ type: "result", subtype: text === null ? "error_during_execution" : "success", is_error: text === null, num_turns: 1, stop_reason: text === null ? null : "end_turn", result: text ?? undefined, total_cost_usd: 0, usage: { input_tokens: 5, output_tokens: 9 }, permission_denials: [], ...more });
  note({ result: text });
};

/** What waits for an answer, by the id of its request. */
const asking = new Map<string, (answer: Given | undefined) => void>();
const calling = new Map<string, (said: string) => void>();
let turn: AbortController | undefined, deaf = false;

const wait = async (over: AbortSignal, there: () => boolean, ms: number): Promise<void> => { for (const end = Date.now() + ms; !there() && !over.aborted && Date.now() < end;) await Bun.sleep(20); };
/** Says it word by word; false where it was stopped in the middle. `then` comes after `~/go-on` is there. */
async function say(words: string, over: AbortSignal, then = "", every = 30): Promise<boolean> {
  const id = `msg_${crypto.randomUUID().slice(0, 8)}`;
  let said = "";
  const tell = async (part: string): Promise<void> => {
    for (const word of part.match(/\S+\s*/g) ?? []) {
      if (over.aborted) return;
      event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: word } });
      said += word;
      await Bun.sleep(every);
    }
  };
  event({ type: "message_start", message: { id, type: "message", role: "assistant", content: [] } });
  event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  await tell(words);
  if (then) {
    note({ half: true });
    await wait(over, () => existsSync(join(HOME, "go-on")), 30_000);
    await tell(then);
  }
  if (over.aborted) {
    assistant(id, { type: "text", text: said }, { aborted: true });
    user([{ type: "text", text: "[Request interrupted by user]" }]);
    result(null, { terminal_reason: "aborted_streaming" });
    return false;
  }
  assistant(id, { type: "text", text: said });
  event({ type: "content_block_stop", index: 0 });
  event({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 9 } });
  event({ type: "message_stop" });
  return true;
}

/** Asks whether it may use each of these, all at once, and answers what it was told where it may; null where it was stopped meanwhile. */
async function ask(over: AbortSignal, tools: { name: string; input: object; description: string }[], calls?: (use: string) => Promise<string>): Promise<(Given | false)[] | null> {
  const id = `msg_${crypto.randomUUID().slice(0, 8)}`;
  event({ type: "message_start", message: { id, type: "message", role: "assistant", content: [] } });
  const asked = tools.map(({ name, input, description }, index) => {
    const use = `toolu_${crypto.randomUUID().slice(0, 8)}`, request_id = crypto.randomUUID(), { promise, resolve } = Promise.withResolvers<Given | undefined>();
    event({ type: "content_block_start", index, content_block: { type: "tool_use", id: use, name, input: {} } });
    assistant(id, { type: "tool_use", id: use, name, input });
    event({ type: "content_block_stop", index });
    asking.set(request_id, resolve);
    put({ type: "control_request", request_id, request: { subtype: "can_use_tool", tool_name: name, display_name: name, input, description, permission_suggestions: [], tool_use_id: use } });
    note({ asked: request_id, input });
    return { use, request_id, promise };
  });
  event({ type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null } });
  event({ type: "message_stop" });
  const stopped = new Promise<null>((done) => over.addEventListener("abort", () => done(null), { once: true }));
  const may = await Promise.all(asked.map(async ({ use, request_id, promise }) => {
    const answer = await Promise.race([promise, stopped]);
    asking.delete(request_id);
    if (answer === null) put({ type: "control_cancel_request", request_id });
    const allowed = answer?.behavior === "allow";
    const did = allowed ? await calls?.(use) ?? "(completed with no output)" : "";
    user([{ type: "tool_result", tool_use_id: use, content: allowed ? did : answer?.message ?? "The tool use was rejected.", is_error: !allowed }]);
    return allowed && answer;
  }));
  if (!over.aborted) return may;
  user([{ type: "text", text: "[Request interrupted by user for tool use]" }]);
  result(null, { terminal_reason: "aborted_tools" });
  return null;
}

const REMOVES = { name: "Bash", input: { command: "rm -r build", description: "Delete the build folder" }, description: "Delete the build folder" };
const HANDS = { name: "mcp__ovis__hand_on", input: { name: "홈페이지", agent: "claude", work: "가게 홈페이지 초안을 두 개 만들어 줘" }, description: "" };
/** Calls the tool as the real one does once it may: through the pipe, with the use that was said yes to. */
async function hands(use: string): Promise<string> {
  const request_id = crypto.randomUUID(), { promise, resolve } = Promise.withResolvers<string>();
  calling.set(request_id, resolve);
  put({ type: "control_request", request_id, request: { subtype: "mcp_message", server_name: "ovis", message: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "hand_on", arguments: HANDS.input, _meta: { "claudecode/toolUseId": use, progressToken: 2 } } } } });
  return promise;
}
const LOOKS = { name: "Bash", input: { command: "ls -la /usr", description: "폴더 보기" }, description: "폴더 보기" };
const reads = (which: string) => ({ name: "WebFetch", input: { url: `https://${which}.example/`, prompt: "read" }, description: `https://${which}.example/` });
const CHOICE = { name: "AskUserQuestion", description: "", input: { questions: [
  { question: "무슨 색으로 할까요?", header: "색", multiSelect: false, options: [{ label: "빨강", description: "눈에 잘 띄어요" }, { label: "파랑", description: "차분해요" }] },
  { question: "어디에 칠할까요?", header: "곳", multiSelect: true, options: [{ label: "문", description: "" }, { label: "벽", description: "" }, { label: "지붕", description: "" }] },
] } };
const ENDLESS = Array.from({ length: 600 }, (_, i) => `${i + 1}번째 말, `).join("");

async function answer(text: string, over: AbortSignal): Promise<void> {
  const does = (word: string): boolean => text.includes(`[${word}]`), clears = text === "/clear";
  if (clears) {
    put({ type: "conversation_reset", new_conversation_id: crypto.randomUUID(), trigger: "clear" });
    session = crypto.randomUUID();
    record = recordOf(session);
    parent = null;
    told.length = 0;
    keep("user", { role: "user", content: "<command-name>/clear</command-name>\n            <command-message>clear</command-message>\n            <command-args></command-args>" });
  }
  put({ type: "system", subtype: "init", cwd: folder, tools: ["Bash", "Read", "WebFetch"], mcp_servers: [], model: "claude-opus-5-6", permissionMode: after("--permission-mode") ?? "default", slash_commands: [], apiKeySource: "none" });
  if (clears) return result("", { num_turns: 0, stop_reason: null });
  if (!signedIn()) {
    assistant(crypto.randomUUID(), { type: "text", text: "Not logged in · Please run /login" }, { error: "authentication_failed", is_api_error_message: true, api_error: "no_credential" });
    return result("Not logged in · Please run /login", { is_error: true, stop_reason: "stop_sequence", terminal_reason: "api_error" });
  }
  let said = `들은 말은 이것입니다: ${text.slice(0, 60)}`;
  if (does("half")) { if (await say("첫 문장은 여기까지입니다. ", over, "둘째 문장으로 끝났습니다.")) result("첫 문장은 여기까지입니다. 둘째 문장으로 끝났습니다."); return; }
  if (does("dead")) {
    void say("첫 문장은 여기까지입니다. ", over, "둘째 문장으로 끝났습니다.");
    await wait(over, () => false, 1_000);
    note({ dead: true });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
  if (does("long") || does("deaf")) {
    if (does("deaf")) { deaf = true; note({ deaf: true }); void wait(over, () => existsSync(join(HOME, "hears")), 40_000).then(() => { deaf = false; note({ deaf: false }); }); }
    if (await say(ENDLESS, over, "", 100)) result("다 말했습니다.");
    return;
  }
  if (does("ask") || does("die")) {
    if (does("die")) void wait(over, () => existsSync(join(HOME, "die")), 60_000).then(() => { note({ died: true }); process.exit(1); });
    const may = await ask(over, [REMOVES]);
    if (!may) return;
    said = may[0] ? "허락을 받아 지웠습니다." : "허락하지 않아 그대로 두었습니다.";
  } else if (does("note")) {
    const memory = join(process.cwd(), "MEMORY.md"), may = await ask(over, [LOOKS, { name: "Edit", input: { file_path: memory, old_string: "", new_string: "- 우리 집 강아지 이름은 보리\n- 다음 주 목요일 예방접종\n" }, description: "" }]);
    if (!may) return;
    said = "강아지 이름과 병원 날짜를 적어 두었습니다.";
  } else if (does("only")) {
    // it says something, notes one thing, and says its last words
    if (!await say("먼저 적어 둘게요.", over)) return;
    const may = await ask(over, [{ name: "Edit", input: { file_path: join(process.cwd(), "MEMORY.md"), old_string: "", new_string: "- 산책은 저녁 여덟 시\n" }, description: "" }]);
    if (!may) return;
    said = "산책 시간을 적어 두었습니다.";
  } else if (does("mull")) {
    // it thinks, and does nothing but note
    keep("assistant", { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: "claude-opus-5-6", content: [{ type: "thinking", thinking: "비 오는 날은 어떻게 할지 생각해 봅니다.", signature: "x" }], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } });
    if (!await ask(over, [{ name: "Edit", input: { file_path: join(process.cwd(), "MEMORY.md"), old_string: "", new_string: "- 비 오는 날은 산책을 쉼\n" }, description: "" }])) return;
    said = "비 오는 날도 적어 두었습니다.";
  } else if (does("look")) {
    const may = await ask(over, [LOOKS]);
    if (!may) return;
    said = may[0] ? "폴더를 봤습니다." : "폴더를 못 봤습니다.";
  } else if (does("hand")) {
    let told = "";
    const may = await ask(over, [HANDS], async (use) => told = await hands(use));
    if (!may) return;
    said = may[0] ? `맡긴 결과는 이것입니다: ${told}` : "맡기지 않았습니다.";
  } else if (does("two")) {
    const may = await ask(over, [reads("one"), reads("two")]);
    if (!may) return;
    said = `첫째는 ${may[0] ? "읽었고" : "안 읽었고"} 둘째는 ${may[1] ? "읽었습니다." : "안 읽었습니다."}`;
  } else if (does("choose")) {
    const may = await ask(over, [CHOICE]);
    if (!may) return;
    said = `고른 것은 이것입니다: ${may[0] ? Object.values(may[0].updatedInput?.answers ?? {}).join(" 그리고 ") : "없습니다"}`;
  } else if (does("first")) said = `처음 들은 말은 이것입니다: ${told[0]}`;
  if (await say(said, over)) result(said);
}

const waiting: string[] = [];
let ended = false;
async function work(): Promise<void> {
  if (turn) return;
  for (let text = waiting.shift(); text !== undefined; text = waiting.shift()) {
    turn = new AbortController();
    if (text !== "/clear") {
      if (owes) keep("assistant", { model: "<synthetic>", role: "assistant", type: "message", stop_reason: "stop_sequence", content: [{ type: "text", text: "No response requested." }] });
      owes = false;
      told.push(text);
      keep("user", { role: "user", content: text });
    }
    await answer(text, turn.signal);
  }
  turn = undefined;
  if (ended) process.exit(0);
}

function hear(line: string): void {
  let said: Line;
  // the real one ends at a line that it cannot read
  try { said = JSON.parse(line) as Line; } catch { note({ broken: line.slice(0, 200), length: line.length }); console.error("Error parsing streaming input line"); process.exit(1); }
  if (said.type === "user") {
    const { content } = said.message, text = typeof content === "string" ? content : content.map((part) => part.text ?? "").join("\n");
    note({ heard: text.slice(0, 1_000), length: text.length });
    waiting.push(text);
    void work();
  } else if (said.type === "control_response") {
    const { request_id, response } = said.response;
    note({ answered: request_id, behavior: response?.behavior, input: response?.updatedInput });
    asking.get(request_id)?.(response);
    const told = response?.mcp_response?.result;
    if (told) calling.get(request_id)?.(`${told.isError ? "Error: " : ""}${told.content?.map(({ text }) => text).join("\n") ?? ""}`);
  } else {
    const { request_id, request: { subtype } } = said;
    if (subtype === "interrupt") { note({ stopped: "interrupt" }); turn?.abort(); }
    put({ type: "control_response", response: { subtype: "success", request_id, response: subtype === "interrupt" ? { still_queued: [] } : {} } });
  }
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { note({ stopped: signal }); process.exit(1); });

const some = Buffer.alloc(65_536), more = promisify(read);
let rest = Buffer.alloc(0);
for (;;) {
  while (deaf) await Bun.sleep(20);
  const { bytesRead } = await more(0, some, 0, some.length, null);
  if (bytesRead === 0) break;
  rest = Buffer.concat([rest, some.subarray(0, bytesRead)]);
  for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) { const line = rest.subarray(0, end).toString(); rest = rest.subarray(end + 1); if (line.trim()) hear(line); }
}
ended = true;
if (!turn) process.exit(0);

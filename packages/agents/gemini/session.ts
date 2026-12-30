import { stat } from "node:fs/promises";
import { type Json, type Line, newestOf, patched, picturesOf, planOf, reading, type Told } from "../jsonl.ts";
import { Work } from "../work.ts";

/**
 * Gemini CLI keeps a conversation in a file of JSON values, one per line, only ever added to: what it is called and when it
 * began, each message, whole again as often as something of it changes (a call, then its answer), and what became of those
 * before them. `$rewindTo` takes one out with all behind it, `$patch` takes some out by their ids, `$set` says something new.
 *
 * That is what its model is told, and not what a person saw: a turn that was stopped or failed is taken out, and a
 * summary takes the place of all before it, with the last messages written down once more under other names. So those stay
 * here, and only what somebody went back from is out.
 */
export interface Session {
  /** What it says of itself: `sessionId`, `startTime`, `kind`, `summary`. */
  readonly head: Json;
  /** What a person saw, oldest first, each message where it was written first. */
  readonly lines: readonly Line[];
  /** All that somebody sent, also what is out by now, as it was typed and as the model got it. */
  readonly sent: readonly Sent[];
  /** Another one whenever something that was told before is not so any more. */
  readonly epoch: string;
  /** How far the file was read. */
  readonly end: number;
  readonly work: Work;
}

export interface Sent { at: number; texts: string[] }

const partsOf = (content: unknown): Json[] => typeof content === "string" ? [{ text: content }] : Array.isArray(content) ? (content as unknown[]).map((part) => typeof part === "string" ? { text: part } : Object(part) as Json) : content ? [content as Json] : [];
const textOf = (content: unknown): string => partsOf(content).map(({ text, thought }) => typeof text === "string" && !thought ? text : "").join("");

const STOPPED = "Request cancelled.", GOES_ON = "Please continue.", INTERRUPTED = "[The previous response was interrupted before it completed.]";
/** What its model is made to say to a summary. */
const TAKEN = "Got it. Thanks for the additional context!";
/** What a person's command printed is told the model in their name. */
const RAN = /^I ran the following shell command:\n```sh\n([^]*?)\n```\n\nThis produced the following result:\n```\n([^]*)\n```$/;
/** What Gemini itself says to the model in the person's place: where it is, what their editor shows, that it goes round in circles. */
const OWN = /^\s*(?:<(?:loaded|hook)_context>|- \*\*Workspace Directories:\*\*|Here is (?:the user's editor context|a summary of changes in the user's editor context)|System: Potential loop detected)/;
/** A conversation that was read in again has that and the first message in one. */
const toldIn = (text: string): string => text.replace(/^\s*<session_context>[^]*?(?:<\/session_context>|$)/, "").trim();
const isOwn = (text: string): boolean => !toldIn(text) || OWN.test(toldIn(text));
const HINTED = /(?:^|\n)User (?:steering update|hints?):\n<user_input>\n([^]*?)\n<\/user_input>/, ENDED = /(?:^|\n)Background execution update:\n<background_output>\n([^]*?)\n<\/background_output>/;

/** As much of a message as is told: what its tools drew is many times as long as what they said. */
function slim({ id, timestamp, type, content, displayContent, thoughts, toolCalls, model, tokens }: Json): Json {
  const called: Json[] = Array.isArray(toolCalls) ? toolCalls as Json[]
    // one that was written down once more has its calls among its parts, and their answers in the next
    : type === "gemini" ? partsOf(content).flatMap(({ functionCall: call }) => call?.id ? [{ id: call.id, name: call.name, args: call.args, status: "scheduled" }] : []) : [];
  return {
    id, timestamp, type, content, displayContent, thoughts, model, tokens,
    toolCalls: called.map(({ id, name, args, status, result, timestamp, agentId, resultDisplay: drawn }) => ({ id, name, args, status, result, timestamp, agentId, drawn: typeof drawn === "string" && name === "ask_user" ? drawn : drawn?.filePath ? { filePath: drawn.filePath, fileDiff: drawn.fileDiff, isNewFile: drawn.isNewFile } : undefined })),
  };
}

class Replay implements Session {
  readonly head: Json = {};
  lines: Line[] = [];
  readonly sent: Sent[] = [];
  #epoch = 0;
  end = 0;
  size = 0;
  /** What the model is told now, by the names of the messages. */
  readonly #told = new Map<string, Line>();
  /** By its name, a call and the message that it stands in. */
  readonly #calls = new Map<string, { call: Json; line: Line }>();
  /** By the name of one that was written down once more, where it stood first. */
  readonly #first = new Map<string, Line>();
  #work: { end: number; work: Work } | undefined;
  constructor(readonly file: string) {}
  /** When its first line was written: another file under the same name has another one. */
  #began: string | undefined;
  get epoch(): string { return `${this.#epoch}-${this.#began}`; }

  take({ at, end, value }: Line): void {
    this.end = end;
    this.#began ??= String(Date.parse(value["startTime"] ?? value["timestamp"] ?? value["$set"]?.lastUpdated) || 0);
    const { $rewindTo: back, $patch: patch, $set: set } = value, meta = set ?? (typeof value["sessionId"] === "string" && value["id"] === undefined ? value : undefined);
    if (typeof back === "string") this.#back(back);
    else if (patch) this.#out(Array.isArray(patch.removeIds) ? patch.removeIds : []);
    else if (meta) {
      const { messages, ...more } = meta as Json;
      Object.assign(this.head, more);
      if (!Array.isArray(messages)) return;
      if (set) this.#anew();
      // each has more than a byte in the line
      for (const [index, message] of (messages as Json[]).entries()) if (typeof message?.["id"] === "string") this.#say(slim(message), at + index, end);
    } else if (typeof value["id"] === "string") this.#say(slim(value), at, end);
  }

  #say(message: Json, at: number, end: number): void {
    const known = this.#told.get(message["id"]), line: Line = known ?? { at, end, value: message }, { type, timestamp, content, displayContent } = message;
    Object.assign(line, { end, value: message });
    for (const call of message["toolCalls"] as Json[]) this.#calls.set(call["id"], { call, line });
    if (known) return;
    this.#told.set(message["id"], line);
    const answers = type === "user" ? partsOf(content).flatMap(({ functionResponse }) => functionResponse ? [functionResponse as Json] : []) : [], text = textOf(content);
    for (const answer of answers) {
      const asked = this.#calls.get(answer["id"]);
      if (!asked || ENDS.test(asked.call["status"])) continue;
      Object.assign(asked.call, { status: answer["response"]?.error ? "error" : "success", result: [{ functionResponse: answer }], timestamp });
      asked.line.end = end;
      // it says something else by now
      asked.line.value = { ...asked.line.value };
    }
    // what the model is told besides an answer is no word of a person, nor is it that it is to go on
    if (answers.length > 0 || (type === "user" && text.trim() === GOES_ON && displayContent?.length > 0)) return;
    if (type === "user" && !isOwn(text) && Date.parse(timestamp)) this.sent.push({ at: Date.parse(timestamp), texts: [...new Set([textOf(displayContent), RAN.exec(text)?.[1] ?? "", toldIn(text)].map((said) => said.trim()).filter(Boolean))] });
    this.lines.push(line);
  }

  #anew(): void { this.#told.clear(); this.lines = []; this.#epoch++; }

  #back(id: string): void {
    const ids = [...this.#told.keys()], from = ids.indexOf(id);
    if (from < 0) return this.#anew();
    const first = this.#first.get(id) ?? this.#told.get(id)!, out = ids.slice(from).map((id) => this.#told.get(id)!.value), last = out.at(-1)!;
    for (const id of ids.slice(from)) this.#told.delete(id);
    // Gemini itself does that with a turn that was stopped, or got no answer: it was said all the same
    if ((last["type"] === "info" && textOf(last["content"]) === STOPPED) || !out.some((message) => message["type"] === "gemini" || RAN.test(textOf(message["content"])))) return;
    this.lines = this.lines.filter(({ at }) => at < first.at);
    this.#epoch++;
  }

  #out(gone: readonly string[]): void {
    const ids = [...this.#told.keys()], out = gone.flatMap((id) => this.#told.get(id) ?? []), behind = ids.slice(Math.max(...gone.map((id) => ids.indexOf(id))) + 1);
    for (const id of gone) this.#told.delete(id);
    // what it told the model of itself, and its notes to the person, go without anything in their place
    if (behind.length === 0 || !out.some(({ value }) => value["type"] === "gemini" || (value["type"] === "user" && !isOwn(textOf(value["content"]))))) return;
    const anew = behind.map((id) => this.#told.get(id)!), texts = anew.slice(0, 2).map(({ value }) => textOf(value["content"]).trim());
    if (texts[1] === TAKEN) {
      // a summary, what the model says to it, and the last messages once more
      const said = out.filter(({ value }) => value["type"] === "user" || value["type"] === "gemini");
      const stood = (line: Line | undefined): Line => this.#first.get(line?.value["id"]) ?? line ?? anew[0]!;
      for (const [index, id] of behind.entries()) this.#first.set(id, stood(index < 2 ? said[0] : said.at(index - behind.length)));
      const { at, end, value } = anew[0]!;
      this.lines = [...this.lines.filter((line) => !anew.includes(line)), { at, end, value: { ...value, type: "summary" } }];
    // another conversation was read into this one
    } else if (texts[0]!.startsWith("<session_context>")) {
      this.lines = this.lines.filter((line) => anew.includes(line));
      // one that is to be made once more comes again
      for (const line of this.lines) if (line.value["toolCalls"].length > 0) line.value = { ...line.value, toolCalls: line.value["toolCalls"].filter((call: Json) => ENDS.test(call["status"])) };
    } else return;
    this.#epoch++;
  }

  get work(): Work {
    if (this.#work?.end !== this.end) {
      const work = new Work(true, false);
      for (const { value } of this.lines) for (const item of tell(value)) work.take(item);
      this.#work = { end: this.end, work };
    }
    return this.#work.work;
  }
}

/** So many are kept as they were read, and so much of all together. None that is longer than this is read: all of it is needed to know how it stands. */
const KEPT = 100, KEPT_BYTES = 64 * 1024 * 1024, LONGEST = 256 * 1024 * 1024;
const sizes = new Map<string, number>();
const kept = new Map<string, Promise<Replay>>();
/** The conversation as it stands now. Whoever asks meanwhile waits, as each line is read once. */
export function follow(record: string): Promise<Session> {
  const last = kept.get(record), now = (async () => {
    const before = await last?.catch(() => undefined), { dev, ino, size } = await stat(record), file = `${dev}:${ino}`;
    if (size > LONGEST) throw new Error("This is too long");
    const replay = before?.file === file && before.size <= size ? before : new Replay(file);
    if (replay.size === size && size > 0) return replay;
    for (const line of record.endsWith(".json") ? await inOne(record) : await newestOf(record, replay.end, () => true)) replay.take(line);
    replay.size = size;
    sizes.set(record, size);
    let all = 0, count = 0;
    for (const [other] of [...kept].reverse()) if (++count > KEPT || (all += sizes.get(other) ?? 0) > KEPT_BYTES && count > 1) { kept.delete(other); sizes.delete(other); }
    return replay;
  })();
  // the one asked for last stands last
  kept.delete(record);
  kept.set(record, now);
  return now;
}
/** Before it wrote line by line, Gemini kept all of it in one value. */
const inOne = (record: string): Promise<Line[]> => reading(record, async (file, size) => [{ at: 0, end: size, value: JSON.parse(await file.readFile("utf8")) as Json }]);

/** What the model of these reads at most, as Gemini has it. */
const windowOf = (model: string): number => model.startsWith("gemma") ? 256_000 : 1_048_576;

/** What a message says to a person. One of a shape that is not known says nothing, and keeps nobody from reading the others. */
export function tell(message: Json): Told[] {
  let said = told.get(message);
  if (!said) { try { said = saidBy(message); } catch { said = []; } told.set(message, said); }
  return said;
}
/** Each is told again for the chat, for what goes on and for the list, and most never change. */
const told = new WeakMap<Json, Told[]>();
function saidBy(message: Json): Told[] {
  const at = Date.parse(message["timestamp"]) || null, text = textOf(message["content"]).trim();
  switch (message["type"]) {
    case "user": return typed(message, toldIn(text), at);
    case "summary": return [{ type: "note", at, text: text.replace(/^<state_snapshot>\s*|\s*<\/state_snapshot>$/g, ""), of: "summary" }];
    case "gemini": {
      const calls = (message["toolCalls"] ?? []) as Json[], { model, tokens } = message;
      return [
        ...((message["thoughts"] ?? []) as Json[]).flatMap(({ subject, description }): Told[] => { const words = [subject && `**${subject}**`, description].filter(Boolean).join("\n\n"); return words ? [{ type: "thinking", at, text: words }] : []; }),
        ...text && text !== INTERRUPTED ? [{ type: "text" as const, at, text }] : [],
        ...calls.map(({ id, name, args }): Told => ({ type: "call", at, call: id, name, input: args ?? {}, purpose: purposeOf(name, args ?? {}) })),
        // behind all of them, so that each keeps its place
        ...calls.flatMap((call) => answerOf(call, at)),
        ...typeof model === "string" && model ? [{ type: "runs" as const, runs: { model: { id: model, name: model }, ...tokens?.input > 0 && { context: { used: tokens.input as number, window: windowOf(model) } } } }] : [],
        // a skill that a person asked for is noted as a call of the answer before
        ...text !== INTERRUPTED && (calls.length === 0 || (text && calls.every(({ id, name }) => name === "activate_skill" && /-\d{13}-[\da-f]+$/.test(id)))) ? [{ type: "over" as const }] : [],
      ];
    }
    case "error": return text ? [{ type: "note", at, text, failed: true }, { type: "over" }] : [];
    case "info": case "warning": return text === STOPPED ? [{ type: "note", at, text, of: "stop" }, { type: "over" }]
      // the error itself stands before that
      : text && !text.startsWith("This request failed. Press F12 for diagnostics") ? [{ type: "note", at, text }] : [];
    default: return [];
  }
}

/** A person's words, as they stand in the terminal: a command of their own and the files they name are written out for the model. */
function typed(message: Json, text: string, at: number | null): Told[] {
  const [, hint] = HINTED.exec(text) ?? [], [, output] = ENDED.exec(text) ?? [];
  if (hint !== undefined || output !== undefined) return [...output !== undefined ? [{ type: "note" as const, at, of: "task" as const, title: "Background command", text: output.trim() }] : [], ...hint !== undefined ? [{ type: "user" as const, at, text: hint.replace(/^- /gm, "").trim(), files: [], during: true as const }] : []];
  if (isOwn(text)) return [];
  const [, command, printed] = RAN.exec(text) ?? [], plain = (words: string): string => words.replace(/\\([\\`])/g, "$1");
  if (command !== undefined) return [{ type: "user", at, text: `! ${plain(command)}`, files: [], during: true }, ...printed!.trim() ? [{ type: "note" as const, at, text: plain(printed!).trim(), of: "output" as const }] : []];
  const said = (textOf(message["displayContent"]).trim() || text.replace(/\n*--- Content from referenced files ---[^]*$/, "")).replace(/<hook_context>[^]*?<\/hook_context>/g, "").trim();
  const held = drawnIn(partsOf(message["content"]));
  return said || held.pictures ? [{ type: "user", at, text: said, files: [], ...held }] : [];
}

const drawnIn = (parts: readonly Json[]): ReturnType<typeof picturesOf> => picturesOf(parts.flatMap(({ inlineData }) => inlineData ? [{ type: "image", ...inlineData }] : []));

/** Where the arguments do not say it by a name that all agents have for it. */
const purposeOf = (name: string, args: Json): string | undefined => {
  switch (name) {
    case "update_topic": return [args["title"], args["strategic_intent"]].filter(Boolean).join(": ");
    case "invoke_agent": return [args["agent_name"], args["prompt"]].filter(Boolean).join(": ");
    case "web_fetch": return args["prompt"];
    case "activate_skill": return args["name"];
    case "exit_plan_mode": return args["plan_filename"];
    case "enter_plan_mode": return args["reason"];
    default: return args["dir_path"];
  }
};
const ENDS = /^(?:success|error|cancelled)$/, ASKS = /^(?:ask_user|exit_plan_mode)$/;

function answerOf({ id, name, args, status, result, timestamp, drawn, agentId }: Json, at: number | null): Told[] {
  if (!ENDS.test(status)) return [];
  const input = (args ?? {}) as Json, parts = partsOf(result), response = parts.map((part) => part["functionResponse"]?.response).find(Boolean) as Json | undefined, raw = response?.["output"] ?? response?.["error"] ?? response ?? "";
  const said = (typeof raw === "string" ? raw : JSON.stringify(raw)).replace(/^<untrusted_context>\n([^]*)\n<\/untrusted_context>\s*$/, "$1");
  // under what a command printed stand its code and its group
  const [, printed = said, under = ""] = name === "run_shell_command" ? /^Output: ([^]*?)((?:\n(?:Error|Exit Code|Signal|Background PIDs|Process Group PGID): .*)*)$/.exec(said) ?? [] : [];
  const ok = status === "success" && !/\n(?:Exit Code: (?!0\b)|Signal: )/.test(under);
  return [{
    type: "answer", call: id, ok, text: typeof drawn === "string" ? drawn.replace(/^\*\*User answered:\*\*\n/, "") : printed + under.replace(/\nProcess Group PGID: .*/, ""),
    ...ASKS.test(name) && { at: Date.parse(timestamp) || null }, ...drawn?.filePath && { edits: patched(drawn.isNewFile ? "add" : "update", drawn.filePath, undefined, { patch: drawn.fileDiff }) },
    ...drawnIn(parts.flatMap((part) => [part, ...partsOf(part["functionResponse"]?.parts)])),
  },
  // which conversation a helper had is written down once it is over
  ...typeof agentId === "string" ? [{ type: "began" as const, at, tasks: [{ id: agentId, title: String(input["agent_name"] ?? agentId), kind: "helper" as const }] }, { type: "ended" as const, background: agentId, at: Date.parse(timestamp) || null, how: ok ? undefined : status === "cancelled" ? "cancelled" as const : "failed" as const }] : [],
  ...ok && name === "write_todos" ? planOf(at, input["todos"], "description") : []];
}

/** Whether a command goes on in the background, whose end nobody writes down. */
export const goesOn = ({ value }: Line, since: number): boolean => ((value["toolCalls"] ?? []) as Json[]).some(({ name, result, timestamp }) =>
  name === "run_shell_command" && Date.parse(timestamp) >= since && /^(?:<untrusted_context>\n)?Command moved to background \(PID: /.test(String(partsOf(result)[0]?.["functionResponse"]?.response?.output)));

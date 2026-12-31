/**
 * What a line of Claude's record tells of the scripts that it runs in its Code Mode (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`). A call of
 * `REPL` runs one and is answered by what that printed, or by `(dispatched #1)` where it runs on. Then its output comes by that number as
 * an event: in the answer to a `Poll`, which only waits for such, or in an attachment. It is told at the call that ran the script, also
 * what that prints later still, and a poll is told only where it brought something else.
 */
import type { Json, Told } from "../jsonl.ts";

/** What a script printed, by its number; or, of another `kind`, what else came with that. `at`: when, by which one that is told twice is known. */
interface Event { kind: string | undefined; n: string | undefined; at: string | undefined; ok: boolean; text: string }

const SIGNS: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', "#39": "'" };
/** The words of an element, in which nothing may look like one. */
const plain = (text: string): string => text.replace(/&(lt|gt|amp|quot|#39);/g, (_all, sign: string) => SIGNS[sign]!);
const valueIn = (tag: string, name: string): string | undefined => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1];
/** What is no text is told on lines of its own, as long as that is short. */
function inWords(value: unknown): string {
  const told = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  return told === value || told.length > 2_000 ? told : JSON.stringify(value, null, 2) ?? "";
}
/** One object may tell all of it. */
function objectIn(body: string): Json | null {
  if (!/^\s*\{/.test(body)) return null;
  try { const all: Json = JSON.parse(body); return ["eval", "log", "result", "error", "text"].some((key) => key in all) ? all : null; } catch { return null; }
}
const FAILED = /^(?:threw|error|failed|rejected|refused)$/;

/** What a script printed, and then what it gave back or why it failed: an element for each, or that object. */
function outputOf(tag: string, body: string): Pick<Event, "n" | "ok" | "text"> {
  const all = objectIn(body), failed = [valueIn(tag, "status"), all?.["status"]].some((status) => FAILED.test(String(status))), n = valueIn(tag, "eval") ?? (all?.["eval"] === undefined ? undefined : String(all["eval"]));
  if (all) {
    const end = inWords(all["error"] ?? all["result"] ?? all["text"]);
    return { n, ok: !failed && all["error"] === undefined, text: [...[all["log"] ?? []].flat().map(inWords), ...end ? [end] : []].join("\n") };
  }
  const parts = [...body.matchAll(/<(log|result|error|refused)(?:\s[^>]*?)?(?:\/>|>([^]*?)<\/\1>)/g)];
  return {
    n, ok: !failed && !parts.some(([, what]) => what === "error" || what === "refused"),
    text: parts.length === 0 ? plain(body.trim()) : parts.flatMap(([, what, words]) => words !== undefined ? [plain(words)] : what === "log" ? [""] : []).join("\n"),
  };
}

/** An event, from its tag to the last end of one. */
function eventIn(text: string): Event[] {
  const tag = /^<event nonce="[\w-]+"[^>]*>/.exec(text)?.[0];
  if (tag === undefined) return [];
  const end = text.lastIndexOf("</event"), body = text.slice(tag.length, end < 0 ? undefined : end), kind = valueIn(tag, "kind");
  return [{ kind, at: valueIn(tag, "at"), ...kind === "repl-eval" ? outputOf(tag, body) : { n: undefined, ok: true, text: plain(body.trim()) } }];
}
const POLLED = /<system>authentic event nonces for this delivery:/, NAMES = /<system>authentic event nonces for this delivery: ([\w-]+(?:, [\w-]+)*)/;
/** The events that a poll brought. What else looks like one is only quoted: it has none of the names that are told before them. */
function polledIn(text: string): Event[] {
  const names = NAMES.exec(text)?.[1]!.replaceAll(", ", "|");
  return names ? text.split(new RegExp(`^(?=<event nonce="(?:${names})")`, "m")).flatMap(eventIn) : [];
}

/** So many calls are kept in mind at most. */
const KEPT = 5_000;
/**
 * The calls that run a script, those that wait for what scripts print, and by the number of a script the call that ran it: the lines
 * that answer say no more of that. Where the call itself was not read they are told as any other answer, for which a page goes back.
 */
const repls = new Map<string, true>(), polls = new Map<string, true>(), scripts = new Map<string, string>();
function keep<Value>(all: Map<string, Value>, key: string, value: Value): void {
  all.delete(key);
  all.set(key, value);
  if (all.size > KEPT) all.delete(all.keys().next().value!);
}
/** Each conversation counts its own, and so does each of its helpers. */
const scriptOf = ({ sessionId, agentId }: Json, n: string): string => `script ${n} of ${sessionId} ${agentId ?? ""}`;
const timeOf = (line: Json): number | null => Date.parse(line["timestamp"]) || null;

/** Whether this call only waits for what scripts print. It is to be asked of each call that Claude's model made, and of none that a script did. */
export function isPoll({ name, id, input }: Json): boolean {
  if (name === "REPL") keep(repls, id, true);
  const waits = name === "Poll" && Object.keys(input ?? {}).length === 0;
  if (waits) keep(polls, id, true);
  return waits;
}

const printed = (line: Json, events: readonly Event[]): Told[] => events.flatMap(({ kind, n, at, ok, text }, i): Told[] =>
  kind !== "repl-eval" || n === undefined ? [] : [{ type: "answer", call: scripts.get(scriptOf(line, n)) ?? scriptOf(line, n), at: timeOf(line), ok, text, part: at ?? `${line["uuid"]}.${i}` }]);
/** What scripts printed that no poll waited for. */
export const delivered = (line: Json, envelopes: unknown): Told[] => printed(line, (Array.isArray(envelopes) ? envelopes : []).flatMap((one) => typeof one === "string" ? eventIn(one) : []));

/** What the answer to such a call tells; null for that to any other one, whatever it looks like. */
export function answeredBy(line: Json, call: string, ok: boolean, text: string): Told[] | null {
  const at = timeOf(line);
  if (polls.has(call)) {
    const events = polledIn(text), others = events.filter(({ kind }) => kind !== "repl-eval" && kind !== "repl-status"), row = others.length > 0 ? others.map(({ text }) => text).join("\n\n") : POLLED.test(text) ? null : text;
    return [...printed(line, events), ...row === null ? [] : [{ type: "call" as const, at, call, name: "Poll", input: {} }, { type: "answer" as const, call, at, ok, text: row }]];
  }
  if (!ok || !repls.has(call)) return null;
  const runs = /^\s*\(dispatched #(\d+)\)\s*$/.exec(text)?.[1], [, tag, body] = /^\s*(<repl-output\b[^>]*>)([^]*)<\/repl-output>\s*$/.exec(text) ?? [], own = tag === undefined ? null : outputOf(tag, body!), n = runs ?? own?.n;
  if (n !== undefined) keep(scripts, scriptOf(line, n), call);
  // one that runs on has printed nothing yet
  return runs !== undefined ? [] : own && [{ type: "answer", call, at, ok: own.ok, text: own.text, part: "" }];
}

/** What a step of a script answered: its line has that only as the tool itself gave it. */
export function answeredTo({ isVirtual, toolUseResult }: Json): string {
  const { stdout, stderr, returnCodeInterpretation: meant, file }: Json = isVirtual ? Object(toolUseResult) : {};
  return [[stdout, stderr].filter(Boolean).join("\n"), meant, file?.content].find((one): one is string => typeof one === "string" && one !== "") ?? "";
}

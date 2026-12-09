import { BROWSER_CALLS, FAP_CALL_SCHEMAS, FAP_STREAM_SCHEMAS, fapCallName, isRecord, type FapCallName } from "../../shared/harness-tool.ts";
import type { FapRequest, SessionRef, SessionState } from "../../shared/harness-contract.generated.ts";
import { LineStream } from "./connections.ts";
import { fail, fromRefusal, type Failure } from "./fap-errors.ts";
import { validArgs } from "./guards.ts";
import { schemaProblem, strictProblem } from "./json-schema.ts";
import { ContentMessage, MAX_MESSAGE_BYTES, messageTooLarge } from "./fap-content.ts";
import { questionRequest, requestRefusal } from "./fap-requests.ts";

/**
 * The FAP calls as the Sisyphus Labs FAP spec names them (docs/fap.md), each answered by Ovis's own fap/1 calls through
 * `exec`, with the spec's envelope: `{kind: "ok", ...}` or `{kind: "error", error: {code, message, next_action?, details?}}`.
 * What only Ovis knows (its session, state, receipts, trust on a result) rides along under `ovis`.
 */
type Json = Record<string, unknown>;
/** The caller's own child at a session, as a thread view names it. */
export interface FaceChild { readonly name: string; readonly created: number; readonly harness: string; readonly ref: SessionRef; readonly preset?: string; readonly model?: string;
  /** the turn ids of its messages still queued, oldest first */
  readonly queued?: readonly string[];
  /** the thread holds a json_schema */
  readonly structured?: boolean }
export type FaceExecOptions = { content: ContentMessage; defer?: boolean; request?: never }
  | { request: Json; content?: never; defer?: never };
export interface FacePort {
  /** one of Ovis's own fap/1 calls, answered in fap/1 */
  exec(verb: string, args: Json, options?: FaceExecOptions): Promise<Json>;
  /** A person's cards; an agent never sees a permission card, since only people answer permission requests. */
  cards?(session: string): Promise<FapRequest[]>;
  /** the session a thread selector names: an address, or the caller's own child by its name or a unique prefix */
  resolve(thread: string): string | Failure;
  child(session: string): FaceChild | null;
  /** the session this name already names: a session's address, or one of the caller's own children's names */
  named(name: string): string | null;
  rename(session: string, name: string): Failure | null;
  /** where a child's turn result and its events are written (hub.ts FapFiles); null for a session that is not the caller's */
  files(session: string, turn: string): { result_path: string; events_path: string } | null;
  /** the hub's events epoch, which `from_seq` and `replay` count in */
  epoch(): string;
  /** the hub's last event number now: an event at or below it is history to a stream opened now */
  seq?(): number;
  /** settles once a turn's result file is written (or failed to be) */
  settled?(session: string, turn: string): Promise<void>;
  /** the wire a new child of this harness would open on here (`wire` names one), or null */
  wire?(harness: string, wire: unknown): string | null;
  /** how a harness would answer a json_schema on the wire a create names (FAP structured_output), or null where it cannot open */
  structured?(harness: string, wire: unknown, resume?: boolean): { mode: "native" | "prompted"; strict: boolean } | null;
  content?(harness: string): readonly string[];
  /** opens the events stream of fap/1 (`session`, `after`) */
  stream?(args: Json): object;
  /** the turn id a queued turn id of the caller's own child was sent as; null while it waits, or for any other id */
  sentAs?(session: string, turn: string): string | null;
  /** why a queued turn of the caller's own child was never sent, or null */
  refusedQueued?(session: string, turn: string): string | null;
  /** the caller's own running child of a harness on this PC, whose agent can tell its models; null when there is none */
  childrenOf?(harness: string): string[];
  sessions?(params: Json): Json | Failure;
}

const ok = (body: Json): Json => ({ kind: "ok", ...body });
const isFailure = (value: unknown): value is Failure => isRecord(value) && value.kind === "error";
const refused = (reply: Json) => reply.kind === "refusal";
/** a fap/1 answer's own body, without its envelope */
const body = (reply: Json): Json => { const { contract: _contract, kind: _kind, ...rest } = reply; return rest; };

/** a turn's end as the spec's status: only an ordinary end is a success */
const STATUS: Readonly<Record<string, string>> = { end_turn: "success", cancelled: "interrupted" };
const statusOf = (stop: unknown) => STATUS[String(stop)] ?? "error";
const WORKING = new Set(["working", "waiting_human", "waiting_parent"]);
/** a child's pinned mode as the spec's preset: the write mode is full-access, a preset's own mode is that preset */
const presetOf = (mode: SessionRef["mode"]) => mode === "write" ? "full-access" : mode === "accept-edits" || mode === "auto" ? mode : "read-only";
const iso = (ms: number) => new Date(ms).toISOString();

function threadView(session: string, ref: Partial<SessionRef> | null, state: SessionState | null, child: FaceChild | null, last?: Json): Json {
  const harness = child?.harness ?? ref?.harness ?? "";
  return {
    thread: session, name: child?.name ?? session, harness,
    status: !state ? "idle" : state.state === "gone" ? "archived" : WORKING.has(state.state) ? "running" : "idle",
    model: child?.model || "default", permission_preset: child?.preset ?? presetOf(ref?.mode ?? child?.ref.mode),
    turns: state?.turn ?? 0, queued: child?.queued?.length ?? 0, requests: "wait",
    ...(child && { created_at: iso(child.created) }),
    ...(last && { last_turn: last }),
    // the spec's read-only declines every ask; Ovis's ordinary mode asks a person, so the mode itself is told here
    ovis: { session: child?.ref ?? ref, state, mode: child?.preset ?? ref?.mode ?? child?.ref.mode ?? "ordinary" },
  };
}

/** One of Ovis's results (kind `result`) as the spec's turn: its words stay marked as another agent's under `ovis`. */
export function turnView(result: Json, files: Json | null): Json {
  const message = isRecord(result.final_message) ? result.final_message : null;
  const usage = isRecord(result.usage) ? result.usage : null;
  const cost = usage && isRecord(usage.cost) && usage.cost.currency === "USD" ? usage.cost.amount : undefined;
  return {
    turn_id: result.turn_id, status: statusOf(result.stop_reason), ...files,
    ...(message && { response: message.text }),
    ...(result.error !== null && result.error !== undefined && { error: typeof result.error === "string" ? result.error : JSON.stringify(result.error) }),
    ...(typeof cost === "number" && { cost_usd: cost }),
    ...("structured_output" in result && { structured_output: result.structured_output }),
    ...(typeof result.structured_error === "string" && { structured_error: result.structured_error }),
    ovis: { stop_reason: result.stop_reason, end_from: result.end_from, answer_from: result.answer_from, turn_end: result.turn_end, fidelity: result.fidelity,
      usage, model: result.model ?? null, response: message },
  };
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
/**
 * A command that prints the turn's events and exits after its end: arm it as a monitor (spec: Receipts and watching).
 * OVIS_CLI: where a shell profile left `ovis` off the PATH (server/herdr-core/terminal-env.ts withTerminalCommand).
 */
export const watchCommand = (session: string, turn: string) =>
  `"\${OVIS_CLI:-ovis}" agent call events --params ${quote(JSON.stringify({ thread: session, until_idle: true, from_turn: turn }))}`;

/** a receipt names files and a watch only where this PC sees the turn end: never for a child on another PC, or a device's */
function receipt(port: FacePort, session: string, turn: string, delivery: string, ovis: Json): Json {
  const files = port.files(session, turn);
  return { address: session, thread: session, turn_id: turn, delivery, ...files && { ...files, watch_command: watchCommand(session, turn) }, ovis };
}

/** A fap/1 answer the hub gave before the face's own code ran (a refusal, `scope`) in the face's envelope; a stream as it is. */
export function faceAnswer(reply: object, device = false): object {
  if (reply instanceof LineStream || !isRecord(reply)) return reply;
  if (reply.kind === "refusal") return fromRefusal(reply);
  if (reply.kind === "scope") return ok({ calls: faceCalls(Array.isArray(reply.verbs) ? reply.verbs.map(String) : [], device), ...(Array.isArray(reply.verbs) && reply.verbs.includes("events") && { stream: ["events"] }) });
  return reply;
}

/** Ovis's fap/1 calls as the face's names (`scope`, and MCP's tool list). */
export function faceCalls(verbs: readonly string[], device = false): FapCallName[] {
  const has = (verb: string) => verbs.includes(verb);
  const names: FapCallName[] = [];
  if (has("harnesses")) names.push("harnesses");
  if (has("machines")) names.push("devices");
  if (has("ls")) names.push("thread_list");
  if (has("read")) names.push("thread_read");
  if (!device && has("ls")) names.push("sessions");
  if (has("open")) names.push("thread_create");
  if (has("send")) names.push("thread_send", "thread_rename");
  if (has("send") && !device) names.push("request_answer");
  if (has("interrupt")) names.push("thread_interrupt");
  if (has("close")) names.push("thread_close");
  if (has("model")) names.push("models", "thread_set_model", "thread_set_reasoning");
  if (has("report")) names.push("ovis_report");
  if (has("claim")) names.push("ovis_claim");
  return [...names, ...BROWSER_CALLS.filter(has)];
}

/** what a FAP agent is handed in its environment, as the spec lists them */
const PRESETS = ["full-access", "auto", "accept-edits", "read-only"];
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** the longest wait one of Ovis's calls takes (HARNESS_LIMITS.wait_seconds): a longer wait_ms is read again by the caller */
const WAIT_S = 45;

/** The spec's rule for every call (Schema): a parameter given as `null` counts as left out. */
export const givenArgs = (args: unknown): unknown => isRecord(args) ? Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null)) : args;

/**
 * Why a face call cannot run as asked, or null (spec: Schema): a call Ovis does not offer is `unsupported` with
 * `details.op`, a parameter the call does not take is `invalid_arguments` with `details.unknown` and `details.accepted`.
 */
export function callProblem(verb: unknown, args: unknown): Failure | null {
  const schema = verb === "events" ? FAP_STREAM_SCHEMAS.events : fapCallName(verb) ? FAP_CALL_SCHEMAS[verb] : null;
  if (!schema) return typeof verb === "string" && verb !== "" ? fail("unsupported", `Ovis does not offer ${verb}.`, "Call one of the calls scope lists.", { op: verb }) : fail("invalid_arguments", "Name a call.");
  if ((verb === "thread_create" || verb === "thread_send") && isRecord(args)) {
    const { content, ...rest } = args;
    if (validArgs(schema, rest)) {
      const choices = verb === "thread_create" ? [rest.prompt, content] : [rest.message, content, rest.answer];
      const count = choices.filter(value => value !== undefined).length;
      if (count > 1 || verb === "thread_send" && count === 0) return fail("invalid_arguments", `Send ${verb === "thread_create" ? "prompt or content" : "message, content or answer"}, not a combination.`);
      if (content === undefined) return null;
      const parsed = ContentMessage.parse(content);
      return parsed instanceof ContentMessage ? null : parsed;
    }
  }
  if (validArgs(schema, args)) return null;
  const accepted = Object.keys(schema.properties);
  const unknown = isRecord(args) ? Object.keys(args).filter(name => !accepted.includes(name)) : [];
  return unknown.length > 0 ? fail("invalid_arguments", `Unknown parameter: ${unknown.join(", ")}.`, "Leave out what the call does not take.", { unknown, accepted })
    : fail("invalid_arguments", "A parameter is missing, or has the wrong type or range.", "Check the call's parameters.", { accepted });
}

/** One call of the face, after its arguments were checked against `fap_calls` (shared/harness-contract.schema.json). */
export async function faceCall(name: FapCallName, params: Json, port: FacePort): Promise<Json | Failure> {
  const thread = typeof params.thread === "string" ? port.resolve(params.thread) : null;
  if (isFailure(thread)) return thread;
  const session = thread ?? "";
  switch (name) {
    case "harnesses": {
      const r = await port.exec("harnesses", {});
      if (refused(r)) return fromRefusal(r);
      const rows = (Array.isArray(r.harnesses) ? r.harnesses : []).filter(isRecord).map(h => {
        const caps = isRecord(h.capabilities) ? h.capabilities : {};
        const fap = isRecord(h.fap) ? h.fap : null;
        const external = fap ?? (isRecord(h.external) ? h.external : null);
        // what a json_schema meets on the wire a create with no wire opens on
        const structured = port.structured?.(String(h.kind), undefined) ?? { mode: "prompted", strict: false };
        return { id: h.kind, label: external?.label ?? h.kind, origin: external ? "external" : "builtin", ...(typeof external?.default_model === "string" && { default_model: external.default_model }), available: h.installed === true && h.tier !== null && h.tier !== undefined, binary: null, version: h.version ?? null, route: "local",
          capabilities: { steer: fap?.steer === true, resume: caps.resume === true, fork: h.fork === true, usage: external?.usage ?? "none", presets: Array.isArray(h.presets) ? h.presets : fap ? PRESETS : ["read-only"], reasoning: fap ? LEVELS : [],
            models: fap ? "free" : "listed", placement: "local", structured_output: structured.mode, ...(structured.strict && { strict_schema: true }),
            live_reconfigure: caps.model_switch === "session", content: port.content?.(String(h.kind)) ?? [],
            ovis_requests: { policy: "wait", parent_questions: Array.isArray(caps.drive) && caps.drive.includes("acp") } },
          ovis: { tier: h.tier ?? null, signed_in: h.signed_in ?? null, capabilities: caps } };
      });
      // the spec names a rejected spec file's `path`; Ovis's own `file` stays for its earlier callers
      return ok({ device: "local", harnesses: rows, rejected: (Array.isArray(r.rejected) ? r.rejected : []).map(row => isRecord(row) && typeof row.file === "string" ? { path: row.file, ...row } : row) });
    }
    case "devices": {
      const r = await port.exec("machines", {});
      if (refused(r)) return fromRefusal(r);
      return ok({ devices: (Array.isArray(r.machines) ? r.machines : []).filter(isRecord).map(m => ({ name: m.name, id: m.id, state: m.online ? "online" : "offline", local: m.reach === "local",
        ovis: { reach: m.reach, versions: m.versions } })) });
    }
    case "sessions":
      return port.sessions?.(params) ?? fail("unsupported", "This caller cannot list stored sessions.", undefined, { op: name });
    case "thread_create": {
      if (params.requests !== undefined && params.requests !== "wait") return fail("unsupported", "Ovis does not answer requests by preset or after a timeout.", "Use requests: \"wait\".", { param: "requests", reason: "request_fallback_unsupported" });
      if (typeof params.prompt === "string" && Buffer.byteLength(params.prompt) > MAX_MESSAGE_BYTES) return messageTooLarge(Buffer.byteLength(params.prompt));
      const content = params.content === undefined ? undefined : ContentMessage.parse(params.content);
      if (content && !(content instanceof ContentMessage)) return content;
      const preset = params.permission_preset;
      const resume = typeof params.session === "string" ? params.session : null;
      const on = typeof params.device === "string" && params.device !== "local" ? params.device : undefined;
      if (on && content) return fail("unsupported", "A start on another PC takes prompt, not content.", "Use prompt so the person can see the full first message before allowing it.", { op: name, param: "content" });
      if (resume && params.fork_from !== undefined) return fail("invalid_arguments", "Name session or fork_from, not both.");
      if (resume && (on || params.wire !== undefined && params.wire !== "terminal" || preset !== undefined && preset !== "read-only" || params.env !== undefined)) {
        return fail("unsupported", "A resume opens in a local terminal in its ordinary mode, without a launch environment.", undefined, { op: name, param: "session" });
      }
      const wire = resume ? "terminal" : params.wire;
      // an agent that speaks FAP itself takes model, reasoning and preset at launch, in its environment; a terminal
      // child's launch pins the agent's own mode for accept-edits and auto, where its harness lists them
      const native = !on && port.wire?.(String(params.harness), wire) === "fap";
      const ownMode = !native && (preset === "auto" || preset === "accept-edits");
      // a retry under the same key finds the thread it made, which already has the name
      if (typeof params.name === "string" && params.idempotency_key === undefined && port.named(params.name)) return fail("name_conflict", "That name already names a thread or session.", "Pick another name, or address that thread.");
      // Only a local start may defer its prompt. A remote first prompt must be on the approval card.
      const requestedSettings = params.model !== undefined || params.reasoning !== undefined;
      const settings = !on && !native && requestedSettings;
      const forkFrom = typeof params.fork_from === "string" ? port.resolve(params.fork_from) : null;
      if (isFailure(forkFrom)) return forkFrom;
      // a schema Ovis cannot hold, or one an agent that enforces it strictly cannot take, is refused as it is: never rewritten
      if (params.json_schema !== undefined) {
        const strict = port.structured?.(String(params.harness), wire, resume !== null)?.strict === true;
        const problem = schemaProblem(params.json_schema) ?? (strict ? strictProblem(params.json_schema) : null);
        if (problem) return fail("invalid_arguments", `json_schema at ${problem.path} needs ${problem.needs}.`, "Change the schema as the details say, then create the thread again.", { path: problem.path, needs: problem.needs });
      }
      const r = await port.exec("open", {
        harness: params.harness,
        ...(params.cwd !== undefined && { cwd: params.cwd }), ...(params.prompt !== undefined && !settings && { task: params.prompt }),
        ...(params.idempotency_key !== undefined && { key: params.idempotency_key }), ...(on && { on }), ...(forkFrom !== null && { fork_from: forkFrom }),
        ...(resume && { resume_session: resume }),
        ...(params.json_schema !== undefined && { json_schema: params.json_schema }),
        ...(wire !== undefined && { wire }), ...(params.place !== undefined && { place: params.place }), ...(params.env !== undefined && { env: params.env }),
        ...native ? { ...(params.model !== undefined && { model: params.model }), ...(params.reasoning !== undefined && { reasoning: params.reasoning }), ...(preset !== undefined && { permission_preset: preset }) }
          : preset === "full-access" ? { mode: "write" } : ownMode && { permission_preset: preset },
      }, content ? { content, defer: settings } : undefined);
      if (refused(r)) {
        const error = isRecord(r.error) ? r.error : null;
        if (resume && error?.code === "busy") return fromRefusal(r, "busy", "Close the pane running this session, then retry.");
        if (resume && error?.code === "not_owner") return fromRefusal(r, "scope_denied", "Use sessions to list the closed children this run can resume.");
        return fromRefusal(r);
      }
      const ref = isRecord(r.session) ? r.session as unknown as SessionRef : null;
      const opened = ref?.address ?? "";
      const warnings: string[] = [];
      if (on && requestedSettings) warnings.push("The thread started with the other PC's default model and reasoning.");
      const sendError = isRecord(r.send_error) ? r.send_error : null;
      if (sendError) warnings.push(`The thread started, but its prompt was not sent: ${String(sendError.message)}`);
      if (typeof params.name === "string") { const named = port.rename(opened, params.name); if (named) warnings.push(`The thread started, but its name was not set: ${named.error.message}`); }
      for (const [field, value] of [["model", params.model], ["effort", params.reasoning]] as const) {
        if (native || typeof value !== "string") continue;
        const set = await port.exec("model", { session: opened, [field]: value });
        if (refused(set)) warnings.push(`The thread started, but its ${field === "effort" ? "reasoning level" : "model"} was not set: ${String(isRecord(set.error) ? set.error.message : "refused")}`);
      }
      let sent = isRecord(r.sent) ? r.sent : null;
      if (settings && (typeof params.prompt === "string" || content) && opened) {
        const first = await port.exec("send", { session: opened, ...(typeof params.prompt === "string" && { task: params.prompt }), ...(params.idempotency_key !== undefined && { key: params.idempotency_key }) }, content ? { content } : undefined);
        if (refused(first)) warnings.push(`The thread started, but its prompt was not sent: ${String(isRecord(first.error) ? first.error.message : "refused")}`);
        else sent = first;
      }
      const child = port.child(opened);
      return ok({
        thread: threadView(opened, ref, isRecord(r.state) ? r.state as unknown as SessionState : null, child),
        ...(sent && typeof sent.turn_id === "string" && { prompt: receipt(port, opened, sent.turn_id, "new_turn", { key: sent.key ?? null, duplicate: sent.duplicate === true }) }),
        ...(warnings.length > 0 && { warning: warnings.join(" ") }),
        ovis: { receipt: r.receipt ?? null, ...(r.claim !== undefined && { claim: r.claim }), ...(sendError && { send_error: sendError }) },
      });
    }
    case "thread_send": {
      if (params.expected_turn_id !== undefined) return fail("unsupported", "Ovis sends no message into a turn named by its id.", "Leave expected_turn_id out.");
      if ([params.message, params.content, params.answer].filter(value => value !== undefined).length !== 1) return fail("invalid_arguments", "Send a message, content, or (Ovis) an answer to the child's question.");
      if (isRecord(params.answer)) {
        const r = await port.exec("send", { session, answer: params.answer });
        return refused(r) ? fromRefusal(r) : ok({ thread: session, answered: r.kind === "answered", ovis: body(r) });
      }
      const content = params.content === undefined ? undefined : ContentMessage.parse(params.content);
      if (content && !(content instanceof ContentMessage)) return content;
      const message = typeof params.message === "string" ? params.message : undefined;
      if (message !== undefined && Buffer.byteLength(message) > MAX_MESSAGE_BYTES) return messageTooLarge(Buffer.byteLength(message));
      const r = await port.exec("send", { session, ...(message !== undefined && { task: message }), ...(params.idempotency_key !== undefined && { key: params.idempotency_key }), delivery: params.delivery ?? "auto" }, content ? { content } : undefined);
      if (refused(r)) return fromRefusal(r);
      // the delivery is what the agent confirmed, or that the message waits behind the running turn; not what was asked
      const delivery = r.delivery === "steer" || r.delivery === "follow_up" ? r.delivery : "new_turn";
      return ok(receipt(port, session, String(r.turn_id), delivery, { key: r.key ?? null, duplicate: r.duplicate === true, receipt: r.receipt ?? null }));
    }
    case "request_answer": {
      const request_id = String(params.request_id);
      const r = await port.exec("send", { session, answer: { question_id: request_id } }, { request: params });
      if (isFailure(r)) return r;
      if (refused(r)) return requestRefusal(r, request_id);
      if (r.kind !== "answered") return fail("approval_unavailable", "The runner did not confirm an answer.", "Read the thread.", { request_id });
      return ok({ thread: session, request_id, outcome: "answered", ovis: body(r) });
    }
    case "thread_read": {
      const requests = async (reply: Json) => {
        const state = reply.kind === "state" && isRecord(reply.state) ? reply.state as unknown as SessionState : null;
        const pending = state?.question ? [questionRequest(state.question)] : state?.state === "waiting_human" ? await port.cards?.(session) ?? [] : [];
        return pending.length ? { requests: pending } : {};
      };
      const waitS = typeof params.wait_ms === "number" ? Math.min(WAIT_S, Math.ceil(params.wait_ms / 1000)) : undefined;
      if (params.what !== undefined) {
        const r = await port.exec("read", { session, what: params.what, ...(params.turn !== undefined && { turn: params.turn }), ...(params.cursor !== undefined && { cursor: params.cursor }),
          ...(waitS !== undefined && (params.what === "state" || params.what === "result") && { wait_s: waitS }) });
        return refused(r) ? fromRefusal(r) : ok({ thread: session, ...await requests(r), ovis: { kind: r.kind, ...body(r) } });
      }
      const began = Date.now();
      const child = port.child(session);
      // a turn still waiting in the queue has no result yet: it reads as queued; one that was never sent reads as its error
      if (typeof params.turn === "string" && child?.queued?.includes(params.turn)) {
        return ok({ address: session, thread: threadView(session, null, null, child, { turn_id: params.turn, status: "queued" }),
          ...await requests(await port.exec("read", { session, what: "state" })), items: [], truncated: false, turn: { turn_id: params.turn, status: "queued" } });
      }
      const refusedWhy = typeof params.turn === "string" ? port.refusedQueued?.(session, params.turn) ?? null : null;
      if (refusedWhy !== null) {
        const turn = { turn_id: params.turn, status: "error", error: refusedWhy, ...(child?.structured && { structured_error: "The message was never sent." }), ...port.files(session, String(params.turn)), ovis: { stop_reason: "refused" } };
        return ok({ address: session, thread: threadView(session, null, null, child, turn),
          ...await requests(await port.exec("read", { session, what: "state" })), items: [], truncated: false, turn });
      }
      const state = await port.exec("read", { session, what: "state", ...(waitS !== undefined && { wait_s: waitS }) });
      if (refused(state)) return fromRefusal(state);
      const now = isRecord(state.state) ? state.state as unknown as SessionState : null;
      // a person's own pane offers no result, and a child waiting on a person's card shows no text: both read as none
      const result = await port.exec("read", { session, what: "result", ...(params.turn !== undefined && { turn: params.turn }) });
      const transcript = await port.exec("read", { session, what: "transcript", ...(params.cursor !== undefined && { cursor: params.cursor }) });
      const ref = child ? null : (await port.exec("ls", {})).sessions;
      const found = Array.isArray(ref) ? ref.filter(isRecord).find(row => row.address === session) as Partial<SessionRef> | undefined : undefined;
      const viewed = result.kind === "result" ? turnView(result, typeof result.turn_id === "string" ? port.files(session, result.turn_id) : null)
        : now && WORKING.has(now.state) ? { status: "running" } : undefined;
      // a queued turn id keeps naming its turn after it ran; the id it was sent as is under ovis
      const sentAs = typeof params.turn === "string" ? port.sentAs?.(session, params.turn) ?? null : null;
      const turn = viewed && sentAs ? { ...viewed, turn_id: params.turn, ...port.files(session, String(params.turn)), ovis: { ...(isRecord(viewed.ovis) ? viewed.ovis : {}), sent_as: sentAs } } : viewed;
      const items = transcript.kind === "transcript" && Array.isArray(transcript.items) ? transcript.items.filter(isRecord).map((item, seq) => {
        const text = isRecord(item.text) ? item.text : {};
        const role = item.type === "user_message_chunk" ? "user" : String(item.type).startsWith("tool_call") ? "tool" : "assistant";
        return { seq, role, content: typeof text.text === "string" ? text.text : "", ovis: { type: item.type, untrusted: true, from: text.from ?? session } };
      }) : [];
      return ok({
        address: session, thread: threadView(session, found ?? null, now, child, turn), ...await requests(state), items, truncated: false,
        ...(transcript.kind === "transcript" && typeof transcript.next === "string" && { next_cursor: transcript.next }),
        ...(turn && { turn }),
        ...(waitS !== undefined && { wait: { waited_ms: Date.now() - began, ended: !now || !WORKING.has(now.state) } }),
      });
    }
    case "thread_interrupt": {
      const r = await port.exec("interrupt", { session, ...(params.turn_id !== undefined && { turn: params.turn_id }) });
      if (refused(r)) return fromRefusal(r);
      return ok({ thread: session, interrupted: r.outcome === "stopped" || r.outcome === "exited", ...(typeof r.turn_id === "string" && { turn_id: r.turn_id }),
        ovis: { outcome: r.outcome, receipt: r.receipt ?? null } });
    }
    case "thread_close": {
      // the caller's own child keeps a running turn unless the close says force; graceful waits for it first (spec: Thread
      // setup, Closing). The hub decides it in the child's own queue. A device, as a person, closes at once, as before
      const own = port.child(session) !== null, gentle = own && params.force !== true;
      if (params.graceful === true && !own) return fail("unsupported", "Ovis closes a thread at once, ending a running turn.", "Wait for the turn (thread_read with wait_ms), then close.");
      if (gentle && params.graceful === true) {
        // the wait only gives the turn time to end: close itself checks again, and says what stands in its way
        await port.exec("read", { session, what: "state", wait_s: Math.min(WAIT_S, Math.ceil((typeof params.wait_ms === "number" ? params.wait_ms : 30_000) / 1000)) });
      }
      const r = await port.exec("close", { session, ...(gentle && { unless_running: true }) });
      if (refused(r)) return fromRefusal(r);
      return r.closed === false ? ok({ thread: session, closed: false, reason: "turn_running", ovis: { state: r.state } })
        : ok({ thread: session, closed: true, reason: "closed", ovis: { receipt: r.receipt ?? null } });
    }
    case "thread_rename": {
      if (params.alias !== undefined) return fail("unsupported", "Ovis keeps one name per thread.", "Leave alias out.");
      if (typeof params.name !== "string") return fail("invalid_arguments", "name is required.");
      const named = port.rename(session, params.name);
      return named ?? ok({ thread: session, name: params.name });
    }
    case "models": {
      // Ovis learns a harness's models from its running agent, never from a list of its own
      const harness = String(params.harness), candidates = port.childrenOf?.(harness) ?? [];
      const unlisted = (why: string) => fail("unsupported", why, "Create a thread with this harness, then call models again; thread_create also takes the model name as is.", { reason: "models_unlisted", harness });
      if (candidates.length === 0) return unlisted("Ovis reads a harness's models from a running agent, and you run no child of this harness here.");
      // the newest child first; one that ended or offers nothing gives way to the next
      for (const from of candidates) {
        const r = await port.exec("model", { session: from });
        if (refused(r) || !Array.isArray(r.models)) continue;
        const current = isRecord(r.current) && typeof r.current.model === "string" ? r.current.model : undefined;
        return ok({ harness, ...(current && { default: current }), models: r.models.filter(isRecord).map(m => ({ id: m.id, label: m.label ?? m.id })), ovis: { from_thread: from, via: r.via ?? null } });
      }
      return unlisted("No running agent of this harness offers models to pick.");
    }
    case "thread_set_model": {
      const model = typeof params.provider === "string" ? `${params.provider}/${String(params.model)}` : String(params.model);
      const r = await port.exec("model", { session, model });
      if (refused(r)) return fromRefusal(r, isRecord(r.error) && r.error.code === "bad_request" ? "model_not_found" : undefined);
      return ok({ thread: session, model, ovis: body(r) });
    }
    case "thread_set_reasoning": {
      if (params.scope === "turn") return fail("unsupported", "A reasoning level holds for the session.", "Leave scope out.", { reason: "turn_scope_unsupported" });
      const r = await port.exec("model", { session, effort: params.level });
      if (refused(r)) return fromRefusal(r, isRecord(r.error) && r.error.code === "bad_request" ? "thinking_level_unsupported" : undefined);
      return ok({ thread: session, reasoning: params.level, ovis: body(r) });
    }
    case "thread_list": {
      const r = await port.exec("ls", {});
      if (refused(r)) return fromRefusal(r);
      const wanted = new Set(Array.isArray(params.state) ? params.state.map(String) : ["running", "idle"]);
      const threads = (Array.isArray(r.sessions) ? r.sessions : []).filter(isRecord).map(row => {
        const { state, ...ref } = row;
        const address = String(row.address);
        return threadView(address, ref as Partial<SessionRef>, isRecord(state) ? state as unknown as SessionState : null, port.child(address));
      }).filter(view => wanted.has(String(view.status)));
      return ok({ threads });
    }
    case "ovis_report": {
      const r = await port.exec("report", params);
      return refused(r) ? fromRefusal(r) : ok({ ovis: body(r) });
    }
    case "ovis_claim": {
      const r = await port.exec("claim", { session, secret: params.secret });
      return refused(r) ? fromRefusal(r) : ok({ thread: session, ovis: body(r) });
    }
    // an agent's calls, for the pane it runs in (hub.ts browse): a person's device has its own way to the browser
    default: return fail("unsupported", `Ovis does not offer ${name} here.`, "Use the browser in Ovis's right panel.", { op: name });
  }
}

/** One line of Ovis's events stream as the face's (`kind` is the event's type); what only Ovis tells stays under `ovis`. */
export function eventLine(line: Json): Json | Failure {
  if (line.kind === "refusal") return fromRefusal(line);
  if (line.kind !== "event") { const { contract: _contract, kind, ...rest } = line; return { kind, ovis: rest }; }
  const { contract: _contract, kind: _kind, type, session, seq, at, turn_id, ...rest } = line;
  return { kind: type, thread: session, seq, at, ...(turn_id !== undefined && { turn_id }), ...(type === "turn_ended" && { status: statusOf(rest.stop_reason) }), ovis: rest };
}

/**
 * `events` (spec: Events): Ovis's stream for one thread or all of the caller's, as the face's lines. With `until_idle`
 * it ends with `idle` once the thread's turn (`from_turn`, else whatever runs) has ended, also when the turn ended
 * before the stream began, or when the child waits on a person or on its parent: that wakes the caller too.
 */
export async function faceEvents(params: Json, port: FacePort): Promise<LineStream | Failure> {
  const thread = typeof params.thread === "string" ? port.resolve(params.thread) : null;
  if (isFailure(thread)) return thread;
  if ((params.until_idle === true || params.from_turn !== undefined) && thread === null) return fail("invalid_arguments", "until_idle and from_turn need a thread.");
  // `from_seq` names the first event to tell; Ovis's `after` names the last one already seen
  const after = typeof params.from_seq === "number" ? { epoch: port.epoch(), seq: Math.max(0, params.from_seq - 1) } : params.replay === true ? { epoch: port.epoch(), seq: 0 } : undefined;
  const inner = port.stream?.({ ...(thread !== null && { session: thread }), ...(after && { after }) });
  if (!(inner instanceof LineStream)) return inner && isRecord(inner) ? fromRefusal(inner) : fail("unsupported", "Events reach this caller another way.");
  const turn = typeof params.from_turn === "string" ? params.from_turn : null;
  // what the stream replays (from_seq, replay) is history: only what comes after it ends the watch
  const since = after ? port.seq?.() ?? 0 : 0;
  return new LineStream(async (write, signal) => {
    const stop = new AbortController();
    const end = () => stop.abort();
    signal.addEventListener("abort", end, { once: true });
    let done = false, checked = false;
    const idle = (state?: unknown) => {
      if (done) return;
      done = true;
      write({ kind: "idle", thread, ...(state !== undefined && { ovis: { state } }) });
      end();
    };
    // a turn's end reaches the caller once its result file is written
    const ended = (at: string) => { void (port.settled?.(thread ?? "", at) ?? Promise.resolve()).then(() => idle()); };
    const waits = (state: Json | null) => state !== null && (state.state === "waiting_human" || state.state === "waiting_parent");
    // read once the stream listens, so no end falls between the two: the turn that already ended, or the thread at rest
    const check = async () => {
      if (!thread) return;
      // a queued turn that was never sent has ended already, as an error
      if (turn && port.refusedQueued?.(thread, turn) != null) {
        write(eventLine({ kind: "event", type: "turn_ended", session: thread, turn_id: turn, stop_reason: "refused" }));
        ended(turn);
        return;
      }
      const r = await port.exec("read", { session: thread, what: turn ? "result" : "state", ...(turn && { turn }) });
      if (done) return;
      const state = isRecord(r.state) ? r.state : null;
      if (turn && r.kind === "result") {
        write(eventLine({ kind: "event", type: "turn_ended", session: thread, turn_id: turn, stop_reason: r.stop_reason, end_from: r.end_from, turn_end: r.turn_end }));
        ended(turn);
      } else if (state && (waits(state) || !turn && r.kind === "state" && state.state !== "working")) idle(state);
    };
    await (inner as LineStream).run(line => {
      if (done) return;
      write(eventLine(line as Json));
      if (params.until_idle !== true) return;
      if (!checked) { checked = true; void check().catch(() => undefined); }
      const l = line as Json;
      if (l.kind === "missed") {
        const mine = (Array.isArray(l.sessions) ? l.sessions : []).filter(isRecord).find(s => s.session === thread);
        const state = mine && isRecord(mine.state) ? mine.state : null;
        if (waits(state) || !turn && (!state || state.state !== "working")) idle(state ?? undefined);
      }
      if (l.kind !== "event" || l.session !== thread || typeof l.seq === "number" && l.seq <= since) return;
      const state = isRecord(l.state) ? l.state : null;
      // a queued turn ends under the turn id it was sent as, or under its own when it could not be sent
      if (l.type === "turn_ended" && (!turn || l.turn_id === turn || l.turn_id === port.sentAs?.(thread ?? "", turn))) ended(String(l.turn_id));
      else if (l.type === "session_closed") idle();
      else if (l.type === "state" && (waits(state) || !turn && state && state.state !== "working")) idle(state);
    }, stop.signal);
  });
}

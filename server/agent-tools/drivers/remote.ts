import { answer, isRecord, refuse } from "../../../shared/harness-tool.ts";
import type { SessionRef, SessionState } from "../../../shared/harness-contract.generated.ts";
import { readCappedJson } from "../../remote-json.ts";
import type { ToolChild } from "../ledger.ts";
import { PANE_RUN } from "../runs.ts";
import type { Interrupted, Launch, Refusal, SessionDriver } from "./driver.ts";

/** the most of one answer from another PC's FAP: a result carries at most 64 KiB of the child's words */
const ANSWER_MAX = 1024 * 1024;
/** a call there may wait 45 s for its child, as one here may */
const CALL_MS = 50_000;

export interface RemoteDriverOptions {
  /** how this PC reaches that PC's own Ovis now (machines.ts endpoint), or undefined while it is not connected */
  readonly reach: (machine: string) => { url: string; token: string } | undefined;
  readonly now: () => number;
  readonly fetch?: typeof fetch;
}

/**
 * A child another PC's own Ovis runs (FAP stage 5): the driver there, on the PC that has the agent's files and hooks,
 * keeps its turns and every rule of its wire; this one carries the five calls there for the run that opened it, as the
 * `pc` principal (`caller`), with this PC's access to that one. Its session is `<PC id>/<address there>` here. What
 * that PC answers comes back as it is, its receipts included, with its addresses written as this PC's.
 */
export class RemoteDriver implements SessionDriver {
  readonly wire = "terminal" as const;
  /** what that PC answered each open, until the hub takes it: its first send and state are part of it */
  private readonly opened = new Map<string, Record<string, unknown>>();
  constructor(private readonly options: RemoteDriverOptions) {}
  opens(): boolean { return false; }
  takeOpened(session: string): Record<string, unknown> | undefined { const out = this.opened.get(session); this.opened.delete(session); return out; }

  /** One FAP call on `machine` for `run`; a PC that does not answer, or answers no FAP, is a refusal that says so. */
  async call(machine: string, run: string, verb: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const endpoint = this.options.reach(machine);
    if (!endpoint) return refuse("unavailable", "That PC is not connected now.");
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${endpoint.url}/api/fap`, {
        method: "POST", headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
        body: JSON.stringify({ contract: "fap/1", verb, args, caller: { run } }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(CALL_MS)]) : AbortSignal.timeout(CALL_MS),
      });
    } catch { return refuse("unavailable", "That PC did not answer: it may or may not have acted. Read before trying again."); }
    // an Ovis older than FAP, or one where agent tools do not run, has no such route
    if (response.status === 404) { await response.body?.cancel(); return refuse("unsupported", "That PC's Ovis does not take agent calls: update it, or open the agent there yourself."); }
    let body: unknown;
    try { body = await readCappedJson(response, ANSWER_MAX); } catch { return refuse("unavailable", "That PC's answer could not be read: it may or may not have acted. Read before trying again."); }
    if (!isRecord(body)) return refuse("unavailable", "That PC's answer could not be read.");
    return here(machine, body);
  }

  async open({ run, kind, cwd, args }: Launch): Promise<ToolChild | Refusal> {
    const machine = String(args.on);
    // the card's id is the key there (`args.key`): that PC starts at most once for one card
    const opened = await this.call(machine, run.id, "open", {
      harness: kind, ...(cwd && { cwd }), ...(typeof args.task === "string" && { task: args.task }), ...(typeof args.wire === "string" && { wire: args.wire }), key: String(args.key),
    });
    if (opened.kind !== "session" || !isRecord(opened.session)) return isRefusal(opened) ? opened : refuse("start_failed", "That PC did not start the agent.");
    const ref = opened.session as unknown as SessionRef;
    this.opened.set(ref.address, opened);
    const there = ref.address.slice(machine.length + 1);
    return { id: ref.uid ?? there, terminal: ref.address, harness: kind, ...(ref.version && { version: ref.version }), parent: run.self, starter: run.id, run: "",
      created: this.options.now(), held: false, turns: [], drive: ref.drive, principal: run.harness === PANE_RUN ? "pane" : "agent", machine, remote: { ...ref, address: there } };
  }
  async ready(row: ToolChild, signal: AbortSignal): Promise<boolean> {
    const read = await this.call(row.machine!, row.starter, "read", { session: there(row), what: "state" }, signal);
    return !(isRecord(read.state) && read.state.state === "gone") && !(isRefusal(read) && read.error.code === "unknown_session");
  }
  ref(row: ToolChild): SessionRef {
    return { ...row.remote!, address: row.terminal, machine: row.machine!, parent: row.parent, started_by: "agent", owner: "agent" };
  }
  async state(row: ToolChild): Promise<SessionState> {
    const read = await this.call(row.machine!, row.starter, "read", { session: there(row), what: "state" });
    return isRecord(read.state) ? read.state as unknown as SessionState : { state: "gone", turn: null };
  }
  send(row: ToolChild, args: Record<string, unknown>): Promise<object> { return this.forward(row, "send", args); }
  async answer(): Promise<object> { return refuse("unsupported", "A child on another PC is answered by a person there."); }
  wait(row: ToolChild, ms: number, signal: AbortSignal): Promise<object> {
    return this.forward(row, "read", { what: "state", wait_s: Math.max(1, Math.min(45, Math.round(ms / 1000))) }, signal);
  }
  result(row: ToolChild, turn: unknown): Promise<object> { return this.forward(row, "read", { what: "result", ...(turn !== undefined && { turn }) }); }
  async interrupt(row: ToolChild, turn: unknown): Promise<Interrupted | Refusal> {
    const out = await this.forward(row, "interrupt", turn === undefined ? {} : { turn });
    return isRefusal(out) ? out : { outcome: out.outcome as Interrupted["outcome"], turn_id: typeof out.turn_id === "string" ? out.turn_id : null };
  }
  async close(row: ToolChild, signal: AbortSignal): Promise<Refusal | null> {
    const out = await this.forward(row, "close", {}, signal);
    // gone there already: nothing is left to close
    return isRefusal(out) && out.error.code !== "unknown_session" ? out : null;
  }
  /** One of the five calls on the child, with its session written as that PC's, and the answer as this one's. */
  forward(row: ToolChild, verb: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.call(row.machine!, row.starter, verb, { ...args, session: there(row) }, signal);
  }
}

const isRefusal = (value: Record<string, unknown>): value is Refusal => value.kind === "refusal" && isRecord(value.error);
const there = (row: ToolChild) => row.remote!.address;

/** That PC's answer with each address it names written as this PC's (`<PC id>/<address>`), its own machine named. */
function here(machine: string, body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  if (typeof out.session === "string") out.session = `${machine}/${out.session}`;
  if (isRecord(out.session)) out.session = { ...out.session, address: `${machine}/${String(out.session.address)}`, machine, parent: null };
  if (isRecord(out.receipt)) out.receipt = { ...out.receipt, session: `${machine}/${String(out.receipt.session)}` };
  for (const field of ["final_message", "error"] as const) {
    const words = out[field];
    if (isRecord(words) && typeof words.from === "string") out[field] = { ...words, from: `${machine}/${words.from}` };
  }
  return out.kind === "refusal" || out.kind === undefined ? out : answer(String(out.kind), (({ contract: _c, kind: _k, ...rest }) => rest)(out));
}

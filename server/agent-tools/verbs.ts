import { LEGACY_CONTRACT, type HarnessVerb, type LegacyVerb } from "../../shared/harness-tool.ts";

/** One call in fap/1 terms. `legacy` names the ovis-harness/0 verb it came from, which decides the answer's shape. */
export interface FapCall { readonly verb: HarnessVerb | "scope"; readonly args: Record<string, unknown>; readonly legacy?: LegacyVerb; readonly request?: Record<string, unknown> }

const pick = (args: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.filter(k => args[k] !== undefined).map(k => [k, args[k]]));
/**
 * The ovis-harness/0 verb table: every /0 request is answered by the fap/1 code. `ask` is `open` with `wait_s`, `wait` and
 * `result` are `read`, `answer` is the second body of `send`, `stop` is `close`. A /0 wait or ask without a time waits 30 s.
 */
export function fromLegacy(verb: LegacyVerb, args: Record<string, unknown>): FapCall {
  switch (verb) {
    case "start": return { verb: "open", args, legacy: verb };
    case "ask": return { verb: "open", args: { ...pick(args, ["harness", "cwd", "task", "key", "on"]), wait_s: args.timeout_s ?? 30 }, legacy: verb };
    case "wait": return { verb: "read", args: { ...pick(args, ["session", "turn"]), what: "state", wait_s: args.timeout_s ?? 30 }, legacy: verb };
    case "result": return { verb: "read", args: { ...pick(args, ["session", "turn"]), what: "result" }, legacy: verb };
    case "answer": return { verb: "send", args: { session: args.session, answer: pick(args, ["question_id", "choice", "choices", "text"]) }, legacy: verb };
    case "stop": return { verb: "close", args, legacy: verb };
    default: return { verb, args, legacy: verb };
  }
}

/** A fap/1 answer as the /0 verb answered it: the old envelope and kind tags, without the fields /0 never had. */
export function toLegacy(verb: unknown, reply: object): object {
  const { receipt: _receipt, ...body } = reply as Record<string, unknown>;
  const out: Record<string, unknown> = { ...body, contract: LEGACY_CONTRACT };
  if (verb === "stop" && out.kind === "closed") return { contract: LEGACY_CONTRACT, kind: "stopped", session: out.session, stopped: true };
  if (verb === "ask" && out.kind === "session" && !("send_error" in out)) {
    return { contract: LEGACY_CONTRACT, kind: "ask", session: out.session, state: out.state, sent: out.sent, result: out.result ?? null };
  }
  return out;
}

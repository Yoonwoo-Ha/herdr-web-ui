/**
 * A plain pi terminal's model and thinking level, through the web UI's pi extension (apps/host/integrations/pi-ask.ts) on the
 * pane's one foreground pi's own socket (pi.ts piForegroundBridge): `GET /v2/model` to read and `POST /v2/model` to
 * change, which pi applies with its own `setModel` and `setThinkingLevel`. An extension from before the model routes
 * answers 404 there, and its pane keeps no control. A model is named `<provider>/<id>`.
 */
import { connect } from "node:net";
import { PI_BRIDGE_MODEL_VERSION, type PiBridgeModelChange, type PiBridgeModelError, type PiBridgeModelState } from "../../../packages/protocol/pi-ask-bridge.ts";
import type { PaneModelState } from "../../../packages/protocol/pane-model.ts";
import { fetchPiBridge, piBridgeConnection, type PiForegroundBridge } from "../agents/pi/pi.ts";
import { ModelChangeFailed, type MayWrite, type ModelChange, type ModelControl } from "../agents/common/model-control.ts";

const READ_MS = 1_000;
/** pi confirms a model switch after it saved its settings */
const CHANGE_MS = 5_000;
const REPLY_MAX_BYTES = 256 * 1024;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => typeof value === "string" && value !== "" ? value : null;

/** Ovis's own words for pi's refusals: the extension's message is not shown. */
const REFUSALS: Record<PiBridgeModelError, string> = {
  invalid_request: "pi refused the change",
  wrong_process: "Another pi answers in this pane now; try again",
  not_offered: "pi no longer offers this model",
  unknown_model: "pi does not know this model",
  no_login: "pi has no login for this model's provider: sign in with /login in its terminal",
  unsupported_effort: "pi's current model does not offer this thinking level",
};

/** The JSON the socket answered; "late" when it gave none in time, null when it could not be asked or its answer was too long or not JSON. */
async function ask(socket: string, ms: number, platform: NodeJS.Platform): Promise<{ status: number; body: unknown } | "late" | null> {
  try {
    const response = await fetchPiBridge(socket, "/v2/model", { signal: AbortSignal.timeout(ms) }, platform);
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (let chunk = await reader?.read(); chunk && !chunk.done; chunk = await reader!.read()) {
      size += chunk.value.byteLength;
      if (size > REPLY_MAX_BYTES) { await reader!.cancel(); return null; }
      chunks.push(chunk.value);
    }
    return { status: response.status, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch (error) {
    return error instanceof DOMException && error.name === "TimeoutError" ? "late" : null;
  }
}

/** The status and JSON body of a whole HTTP answer read off the line, or null when it is not one. */
function answerOf(reply: Buffer): { status: number; body: unknown } | null {
  const text = reply.toString("utf8");
  const status = /^HTTP\/1\.[01] (\d{3})/u.exec(text)?.[1];
  const head = text.indexOf("\r\n\r\n");
  if (status === undefined || head < 0) return null;
  try { return { status: Number(status), body: JSON.parse(text.slice(head + 4)) }; } catch { return null; }
}

/**
 * A change POSTed to the extension on a connection of its own, as omo-control.ts sends a control request: `mayWrite`
 * is asked once the connection opened, right before the request's bytes go. `unsent` when nothing went (no connection,
 * or `mayWrite` said no); after it went, "late" when no whole answer came in time, null when the line broke first or
 * the answer was too long or not JSON. HTTP/1.0 with `Connection: close`: the answer ends where the line does.
 */
async function post(
  socket: string,
  ms: number,
  change: PiBridgeModelChange,
  mayWrite: MayWrite,
  platform: NodeJS.Platform,
): Promise<{ status: number; body: unknown } | "unsent" | "late" | null> {
  const target = await piBridgeConnection(socket, platform);
  if (target === null) return "unsent";
  const body = JSON.stringify(change);
  const authorization = target.authorization === null ? "" : `Authorization: ${target.authorization}\r\n`;
  return await new Promise((resolve) => {
    let sent = false;
    let size = 0;
    const chunks: Buffer[] = [];
    const done = (answer: { status: number; body: unknown } | "unsent" | "late" | null): void => {
      clearTimeout(timer);
      client.destroy();
      resolve(answer);
    };
    const timer = setTimeout(() => done(sent ? "late" : "unsent"), ms);
    const client = connect(target.options, () => {
      if (!mayWrite()) return done("unsent");
      sent = true;
      client.write(`POST /v2/model HTTP/1.0\r\nHost: localhost\r\n${authorization}Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    });
    client.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > REPLY_MAX_BYTES + 64 * 1024) return done(null);
      chunks.push(chunk);
    });
    client.on("end", () => done(sent ? answerOf(Buffer.concat(chunks)) : "unsent"));
    client.on("error", () => done(sent ? null : "unsent"));
  });
}

/** The extension's model state for process `pid`, or null when it is not one. */
function modelState(body: unknown, pid: number): PiBridgeModelState | null {
  if (!isObject(body) || body["version"] !== PI_BRIDGE_MODEL_VERSION || body["pid"] !== pid || !Array.isArray(body["models"])) return null;
  const models = body["models"].flatMap((model): PiBridgeModelState["models"] => {
    if (!isObject(model)) return [];
    const id = text(model["id"]);
    if (id === null || !id.includes("/")) return [];
    const levels = Array.isArray(model["levels"]) ? model["levels"].filter((level): level is string => typeof level === "string") : [];
    return [{ id, label: text(model["label"]) ?? id, levels }];
  });
  return { version: PI_BRIDGE_MODEL_VERSION, pid, models, current: text(body["current"]), thinkingLevel: text(body["thinkingLevel"]) };
}

/** The pane's lists, or null when pi leaves nothing to choose; the read that confirms a change reports what pi runs either way. */
function paneState(state: PiBridgeModelState, confirming: boolean): PaneModelState | null {
  const levels = state.models.find((model) => model.id === state.current)?.levels ?? [];
  // a model without reasoning offers only "off"
  const efforts = levels.length > 1 ? levels.map((level) => ({ id: level, label: level })) : [];
  if (!confirming && state.models.length < 2 && efforts.length === 0) return null;
  return {
    via: "pi",
    models: state.models.map(({ id, label }) => ({ id, label })),
    efforts,
    current: { model: state.current, effort: state.thinkingLevel },
  };
}

/**
 * The pi process each pane's lists were last read from. The pill reads and changes in separate requests, each with a
 * control of its own: a change picked from one pi's lists must not go to a pi that took its place in between.
 */
const readFrom = new Map<string, number>();
const READ_FROM_MAX = 1_000;

/**
 * The model controls of a plain pi terminal, whose bridge `target` finds again before every read and change: the pane's
 * foreground pi may have changed since. The first read that answers binds the control to that pi process: a change is
 * sent only to it, after its choices were read, and only when the pane's lists were last read from it too; a pi that
 * took its place reads as no control. A change asks `mayWrite` right before its request goes.
 */
export function piModelControl(
  paneId: string,
  target: () => Promise<PiForegroundBridge | null>,
  changeMs = CHANGE_MS,
  mayWrite: MayWrite = () => true,
  platform: NodeJS.Platform = process.platform,
): ModelControl {
  const shown = readFrom.get(paneId);
  let bound: number | null = null;
  let confirming = false;
  const front = async (): Promise<PiForegroundBridge | null> => {
    const pi = await target();
    return pi !== null && (bound === null || pi.pid === bound) ? pi : null;
  };
  return {
    read: async () => {
      const confirm = confirming;
      confirming = false;
      const pi = await front();
      if (pi === null) return null;
      const answer = await ask(pi.socket, READ_MS, platform);
      const state = answer !== "late" && answer?.status === 200 ? modelState(answer.body, pi.pid) : null;
      if (state === null || !await pi.still()) return null;
      bound = pi.pid;
      readFrom.delete(paneId);
      readFrom.set(paneId, pi.pid);
      if (readFrom.size > READ_FROM_MAX) readFrom.delete(readFrom.keys().next().value!);
      return paneState(state, confirm);
    },
    change: async (change: ModelChange) => {
      const pi = bound === null ? null : await front();
      // asked again right before the write: the request carries the pid, which the extension checks as well
      if (pi === null || !await pi.still()) throw new ModelChangeFailed("pi is no longer the one program in this pane");
      if (shown !== undefined && shown !== pi.pid) {
        // the read this change ran first showed nothing: the same pick sent again is refused too, until the pane reads anew
        readFrom.set(paneId, shown);
        throw new ModelChangeFailed("Another pi runs in this pane now: pick again from its list");
      }
      const answer = await post(pi.socket, changeMs, { pid: pi.pid, ...change }, mayWrite, platform);
      if (answer === "unsent") throw new ModelChangeFailed("pi's extension could not be reached; nothing was sent");
      // pi sets the model before it awaits other extensions' model_select hooks, and answers after them: the read
      // that follows tells whether it took the change
      if (answer === "late") { confirming = true; return; }
      if (answer === null) throw new ModelChangeFailed("pi did not answer the change; check its terminal");
      const reply = answer.body;
      if (!isObject(reply) || reply["version"] !== PI_BRIDGE_MODEL_VERSION || reply["pid"] !== pi.pid) {
        throw new ModelChangeFailed("pi did not answer the change; check its terminal");
      }
      if (reply["ok"] === true && answer.status === 200) { confirming = true; return; }
      const error = reply["error"] as PiBridgeModelError;
      throw new ModelChangeFailed(Object.hasOwn(REFUSALS, error) ? REFUSALS[error] : REFUSALS.invalid_request);
    },
  };
}

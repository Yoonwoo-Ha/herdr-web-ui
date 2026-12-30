/**
 * The other PCs of this one, for the new Ovis (next/): what they are called, and the way to `/v1` of each. How a PC is
 * reached is known here and nowhere else in what the new Ovis uses. Who may ask for what is decided before, by the same
 * rules as for this PC itself (nextPath in ../access/auth.ts): the other PC only sees this one, which drives it.
 */
import { LOCAL_MACHINE, pcServerId } from "../../../../packages/protocol/machines.ts";
import type { Host, Until } from "../../../../packages/api/index.ts";
import type { Wired } from "../../../../packages/api/terminals.ts";
import { hasScreens } from "../../../../packages/wire/renew.ts";
import { type OtherPc, OWN_CHROME, ViewerWord } from "../../../../packages/wire/v1.ts";
import { jsonResponse } from "../../platform/http.ts";
import { authenticatedWebSocket } from "../../platform/remote-websocket.ts";
import { socketHandler } from "../../platform/socket-handler.ts";
import { FILE_POLICY } from "../files/file-view.ts";
import { INPUT_HARD_BYTES, MESSAGE_BYTES, PERSON_HEADER } from "./address-pc.ts";
import type { MachineManager } from "./machines.ts";

const fail = (status: number, code: string, message: string): Response => jsonResponse({ error: { code, message } }, status);

/** What a request says to the other PC, and what is told of its answer: nothing else crosses, no cookie, no key and no word of who asks. */
const ASKED = ["content-type", "range", "if-match", "if-none-match"];
const ANSWERED = ["content-type", "content-range", "content-disposition", "accept-ranges", "etag", "allow", "retry-after"];

/** An answer that is still not there; the browser's own connection would end after 60 seconds without a word. */
const ANSWER_MS = 55_000;

/** So long the end of an access is still told of a request that may be under way there without an answer here: a message waits there for its pane, and the first one of a new agent for its line. */
const LISTENS_MS = 10 * 60_000;

/** The other PCs as today's list names and orders them. */
const nextPcs = (machines: Pick<MachineManager, "list">): OtherPc[] =>
  machines.list().filter(({ id }) => id !== LOCAL_MACHINE).map((machine) => {
    const { id, name, kind, enabled, updating, ovis_update, update_error, ssh } = machine, trouble = machine.state === "connected" ? undefined : ssh?.trouble;
    return { id, name, server: pcServerId(machine), way: kind, update: updating ? "runs" : ovis_update?.updatable ? update_error ? "failed" : "offered" : undefined, brings: ovis_update?.updatable && hasScreens(ovis_update.latest_version) ? true : undefined, cut: enabled ? undefined : true, why: trouble?.failure, command: trouble?.command };
  });

/** What the new Ovis is told of them, and how it asks one itself. */
export const nextHost = (machines: MachineManager | null): Pick<Host, "server" | "others" | "ask" | "onBack"> => ({
  server: () => machines?.list().find(({ id }) => id === LOCAL_MACHINE)?.server_id,
  others: () => machines ? nextPcs(machines) : [],
  ask: async (pc, path, signal, waits) => machines ? passOn(machines, pc, path, new Request(`http://pc${path}`, { signal }), !waits) : fail(404, "not_found", "There is no such PC here"),
  onBack(listener) {
    const on = new Set<string>();
    machines?.subscribe((event) => {
      if (event.type !== "machines") return;
      for (const { id, state } of event.machines) {
        if (state !== "connected") on.delete(id);
        else if (!on.has(id)) { on.add(id); listener(id); }
      }
    }, { internal: true });
  },
});

/** What a program says to another PC. Undefined where only a person says that, of a Chrome of their own: a PC that the relay reaches takes each request for a person's. */
async function byProgram(request: Request, path: string): Promise<Request["body"] | string | undefined> {
  const [at = ""] = path.split("?");
  if (at === "/v1/chromes") return undefined;
  if (!/^\/v1\/panes\/[^/]+\/answer$/.test(at)) return request.body;
  const said = await request.json().catch(() => null) as { question?: unknown } | null;
  return String(said?.question).startsWith(OWN_CHROME) ? undefined : JSON.stringify(said);
}

/** Tells a PC that who asked for the request of that name has no access any more: at once, and as long as it did not hear it with each news of the PCs in which it is connected. One from before this answers that it does not know it. */
function tellEnded(machines: Pick<MachineManager, "endpoint" | "stateOf" | "subscribe">, id: string, name: string): void {
  let isTelling = false, isDue = false, isOver = false, leave = (): void => {};
  const late = setTimeout(() => { isOver = true; leave(); }, LISTENS_MS).unref();
  const tell = async (): Promise<void> => {
    isTelling = true;
    while (isDue && !isOver) {
      isDue = false;
      const there = machines.endpoint(id);
      const answer = there && await fetch(`${there.url}/v1/access/ended?access=${name}`, { method: "POST", headers: { authorization: `Bearer ${there.token}` }, redirect: "error", signal: AbortSignal.timeout(OPENS_MS) }).catch(() => null);
      await answer?.body?.cancel().catch(() => {});
      if (answer && answer.status < 500) { isOver = true; clearTimeout(late); leave(); }
    }
    isTelling = false;
  };
  // it says at once how they are
  leave = machines.subscribe(({ type }) => {
    if (type !== "machines" || machines.stateOf(id) !== "connected") return;
    isDue = true;
    if (!isTelling) void tell();
  }, { internal: true });
}

/** The path with the name of the request, and never one that who asks has given it. */
function named(path: string, name: string | null): string {
  const [at = "", query = ""] = path.split(/\?(.*)/s), asked = new URLSearchParams(query);
  if (name === null && !asked.has("access")) return path;
  asked.delete("access");
  if (name !== null) asked.set("access", name);
  return asked.size > 0 ? `${at}?${asked}` : at;
}

/** Passes a request on to `path` (`/v1/…`, with its query) of a PC, `until` the right to it ends. `watches`: who asks may only watch, and does not hurry a PC that is off. `person`: they are a person for sure. */
export async function passOn(machines: Pick<MachineManager, "endpoint" | "kindOf" | "stateOf" | "retryNow" | "subscribe">, id: string, path: string, request: Request, watches: boolean, until?: Until, person = false): Promise<Response> {
  if (machines.kindOf(id) === undefined) return fail(404, "not_found", "There is no such PC here");
  const there = machines.endpoint(id);
  if (!there) {
    if (!watches) machines.retryNow(id);
    return machines.stateOf(id) === "error" ? refused() : fail(503, "machine_offline", "This PC is disconnected");
  }
  const headers = pick(request.headers, ASKED);
  headers.set("authorization", `Bearer ${there.token}`);
  if (person) headers.set(PERSON_HEADER, "1");
  // a stream of events and a file go on as long as somebody reads them, and a side question has a longer limit of its own there (packages/api/aside.ts)
  const lasts = (request.method === "GET" ? /^\/v1\/(?:events|files|panes\/[^/]+\/writing)(?:\?|$)/ : /^\/v1\/panes\/[^/]+\/aside$/).test(path);
  // what only reads ends with its connection. Anything else is done there also without one
  const name = until && request.method !== "GET" ? crypto.randomUUID() : null;
  const access = new AbortController(), over = until?.(() => {
    if (name !== null) tellEnded(machines, id, name);
    access.abort();
  }) ?? (() => {});
  const listens = (): void => { if (name === null || access.signal.aborted) over(); else setTimeout(over, LISTENS_MS).unref(); };
  // a new agent is told its first message after the answer
  const answered = /^\/v1\/layout(?:\?|$)/.test(path) ? listens : over;
  try {
    const body = request.method === "GET" ? null : person ? request.body : await byProgram(request, path);
    if (body === undefined) {
      over();
      return fail(403, "person_only", "Only a person says that, in a window of Ovis");
    }
    const answer = await fetch(there.url + named(path, name), {
      method: request.method, headers, body, redirect: "error",
      signal: AbortSignal.any([request.signal, access.signal, ...lasts ? [] : [AbortSignal.timeout(ANSWER_MS)]]),
    });
    const passed = pick(answer.headers, ANSWERED), type = passed.get("content-type") ?? "";
    // an Ovis from before /v1 answers a path it does not know with its page; and a 401 is about this PC's key, not about who asks here
    const instead = answer.ok && type.startsWith("text/html") ? fail(409, "pc_update_required", "Update Ovis on that PC to see it here.")
      : answer.status === 401 ? refused() : null;
    if (instead || !answer.body) {
      answered();
      await answer.body?.cancel();
      if (instead) return instead;
    }
    // it opens as a page of this origin, whatever the other PC says it is
    passed.set("cache-control", "no-store");
    passed.set("x-content-type-options", "nosniff");
    passed.set("cross-origin-resource-policy", "same-origin");
    if (type !== "application/pdf") passed.set("content-security-policy", FILE_POLICY);
    if (type.startsWith("text/event-stream")) passed.set("x-accel-buffering", "no");
    return new Response(answer.body && ending(answer.body, answered, listens), { status: answer.status, headers: passed });
  } catch (error) {
    listens();
    return error instanceof DOMException && error.name === "TimeoutError" ? fail(504, "machine_timeout", "The PC did not answer in time")
      : fail(502, "machine_unavailable", "The connection to the PC was interrupted");
  }
}

/** The same body, and `over` once it came to its end, or `cut` once it broke or is not wanted any more. */
function ending(body: ReadableStream<Uint8Array>, over: () => void, cut: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream({
    async pull(stream) {
      try {
        const { done, value } = await reader.read();
        if (!done) return stream.enqueue(value);
        over();
        stream.close();
      } catch (error) { cut(); stream.error(error); }
    },
    cancel(why) { cut(); return reader.cancel(why); },
  }, { highWaterMark: 0 });
}

/** That PC took back what it once gave this one, which is no reason to sign in here. */
const refused = (): Response => fail(502, "machine_refused", "That PC does not let this one in any more");

const pick = (headers: Headers, names: readonly string[]): Headers => new Headers(names.flatMap((name) => {
  const value = headers.get(name);
  return value === null ? [] : [[name, value] as [string, string]];
}));

/** What a connection is closed with that its viewer is done with, and one that was lost: the viewer opens it again. */
const DONE = 1000, LOST = 4000, AGAIN = 1012;
/** So long the other PC has for its first word. */
const OPENS_MS = 15_000;

/**
 * The WebSocket of a terminal on another PC, or of the page beside one, or null while that PC is off. Who `watches` types
 * nothing there, takes it from nobody and does not size it. One that does not come to its first word, or on which far too
 * much waits for that PC, is lost with all that waits: the viewer opens it again, and a terminal says then what was typed.
 */
export function passOnSocket(machines: Pick<MachineManager, "endpoint">, id: string, path: string, watches: boolean, opensMs = OPENS_MS): Wired | null {
  const there = machines.endpoint(id);
  if (!there) return null;
  const url = new URL(there.url.replace(/^http/, "ws") + path);
  if (watches) {
    for (const right of ["fit", "take"]) url.searchParams.delete(right);
    url.searchParams.set("watches", "1");
    // there all who come from here may type: under the name of one who does, it would go on in their place
    url.searchParams.set("viewer", `watches ${url.searchParams.get("viewer")}`);
  }
  let far: WebSocket & { terminate(): void } | undefined, opening: ReturnType<typeof setTimeout> | undefined, lost = (): void => undefined;
  /** What came before the other end was open, and how much that is. */
  let early: (string | Uint8Array<ArrayBuffer>)[] = [], waits = 0;
  return {
    bind(wire) {
      lost = () => {
        clearTimeout(opening);
        early = [];
        wire.close(AGAIN);
        // `close` would keep what waits until that PC has taken all of it
        far?.terminate();
      };
      opening = setTimeout(lost, opensMs);
      far = authenticatedWebSocket(url.href, there.token) as WebSocket & { terminate(): void };
      far.binaryType = "arraybuffer";
      far.onopen = socketHandler(() => { for (const message of early.splice(0)) far!.send(message); }, lost);
      far.onmessage = socketHandler(({ data }: MessageEvent<string | ArrayBuffer>) => {
        clearTimeout(opening);
        wire.send(typeof data === "string" ? data : new Uint8Array(data));
      }, lost);
      far.onclose = socketHandler(({ code }: CloseEvent) => {
        clearTimeout(opening);
        wire.close(code === DONE ? DONE : AGAIN);
      }, lost);
    },
    message(message) {
      if (watches && !looks(message)) return;
      const opens = far?.readyState === WebSocket.CONNECTING;
      if (!far || (!opens && far.readyState !== WebSocket.OPEN)) return;
      if ((opens ? waits : far.bufferedAmount) > INPUT_HARD_BYTES) return lost();
      // the connection it came on may write its next message over this one; `slice` of a Buffer is no copy
      const own = typeof message === "string" ? message : new Uint8Array(message);
      if (!opens) return far.send(own);
      early.push(own);
      waits += own.length + MESSAGE_BYTES;
    },
    close(code) {
      clearTimeout(opening);
      far?.close(code === undefined ? LOST : DONE);
    },
  };
}

/** Whether a message only says how much was shown, or asks whether the line still carries. */
function looks(message: string | Uint8Array): boolean {
  if (typeof message !== "string") return false;
  try { return ["seen", "there"].includes(ViewerWord.parse(JSON.parse(message)).type); } catch { return false; }
}

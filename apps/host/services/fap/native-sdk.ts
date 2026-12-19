import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Delivered, FapError, Hello, Json, JsonObject, Result, StopSignal, SubscribeParams } from "../../../../packages/fap-link/link.ts";
import { AGENT_HELLO_MS } from "../../../../packages/protocol/agent-link.ts";
import type { Bridge, BridgeState, HostCallOptions } from "./bridge.ts";
import { childEnv } from "./link-serve.ts";
import { RETRY } from "./ops.ts";
import { LinkError, preflight } from "./pipe-link.ts";

/** Native loading is an explicit trust decision. A custom command always owns its own environment. */
export const nativeEnabled = (env = process.env) =>
  env["OVIS_FAP_NATIVE"] === "1" && env["OVIS_FAP_LINK_COMMAND"] === undefined;

export interface LocalSdk {
  call(op: string, params: JsonObject): Promise<Result>;
  subscribe(params: SubscribeParams): AsyncIterable<Delivered>;
  close(): Promise<void>;
}
export type NativeConnect = (options: { workspace: string; env: ReturnType<typeof childEnv>; handed_env: Record<string, never> }) => LocalSdk;

/** The three external entry points are fixed by the host. Requests never supply module paths. */
export async function loadNativeModule(file: "sdk" | "borrow" | "hc"): Promise<unknown> {
  if (!nativeEnabled() || !["sdk", "borrow", "hc"].includes(file)) throw new Error("Native SDK unavailable");
  const root = join(homedir(), ".agents", "skills", "fap-drivers", "scripts");
  return import(pathToFileURL(join(root, file + ".ts")).href);
}

export async function localSdk(workspace = process.env["FAP_DRIVERS_WORKSPACE"] || process.env["PI_SESSION_CWD"] || homedir()) {
  const mod = await loadNativeModule("sdk") as { connect: NativeConnect };
  return mod.connect({ workspace, env: childEnv(), handed_env: {} });
}

const failure = (reason: string, sent = false): FapError => ({
  code: "device_unavailable", message: sent ? "Delivery was not confirmed. Check the agent before sending again." : "The local agent SDK is unavailable.",
  details: { reason, ...(sent && { prior_effect: true }), link: { phase: sent ? "unanswered" : "not_reached", route: "local" } },
});
const refused = (error: FapError): Result => ({ kind: "error", error });
const unavailable = () => new LinkError(failure("hello_failed"));
const snapshot = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function bounded<T>(pending: Promise<T>, ms: number, signal?: StopSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => { done(); reject(unavailable()); };
    const timer = setTimeout(stop, ms);
    const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", stop); };
    pending.then(value => { done(); resolve(value); }, error => { done(); reject(error); });
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
  });
}

/** The browser still uses the permission-filtered socket. Only the local SDK call replaces the pipe. */
export function nativeBridge(open: () => Promise<LocalSdk> = localSdk): Bridge {
  let current: Promise<LocalSdk> | undefined;
  let state: BridgeState = { state: "none" };
  const lifetime = new AbortController();
  const get = () => {
    if (lifetime.signal.aborted) throw unavailable();
    if (!current) {
      state = { state: "starting" };
      current = open().catch(() => { current = undefined; throw unavailable(); });
    }
    return current;
  };
  const greet = async (client: LocalSdk): Promise<Hello> => {
    const result = await client.call("hello", {});
    if (result.kind !== "ok" || result["link"] !== 1 || !Array.isArray(result["ops"]) || !result["ops"].every(op => typeof op === "string")
      || typeof result["host_id"] !== "string" || !result["host_id"] || typeof result["access"] !== "string" || !["read", "operate", "full"].includes(result["access"])
      || typeof result["preset_ceiling"] !== "string" || !["read-only", "accept-edits", "auto", "full-access"].includes(result["preset_ceiling"])) throw unavailable();
    const { kind: _kind, ...hello } = result;
    return snapshot(hello) as unknown as Hello;
  };
  const hello = async (): Promise<Hello> => {
    try {
      const result = await bounded(get().then(greet), AGENT_HELLO_MS, lifetime.signal);
      state = { state: "ready" };
      return result;
    } catch {
      state = { state: "failed", reason: "hello_failed" };
      throw unavailable();
    }
  };
  const invoke = async (hostId: string | undefined, op: string, params: Json, options: HostCallOptions = {}): Promise<Result> => {
    const checked = preflight(params);
    if ("error" in checked) return refused(checked.error);
    const { signal, allowed } = options;
    if (signal?.aborted || lifetime.signal.aborted) return refused(failure("aborted"));
    let sent = false;
    try {
      const host = await bounded(hello(), AGENT_HELLO_MS, signal);
      const client = await get();
      if (hostId !== undefined && hostId !== host.host_id) return refused(failure("host_changed"));
      if (!Object.hasOwn(RETRY, op) || !host.ops.includes(op)) return refused({ code: "unsupported", message: "Unknown agent operation." });
      if (signal?.aborted || lifetime.signal.aborted || allowed?.() === false) return refused(failure("aborted"));
      options.onDispatch?.();
      sent = true;
      const wait = checked.params["wait_ms"];
      const ms = Math.max(120_000, typeof wait === "number" ? wait + 5000 : 0);
      const result = snapshot(await bounded(client.call(op, checked.params), ms, signal));
      if (result.kind === "ok" || (result.kind === "error" && typeof result.error?.code === "string" && typeof result.error.message === "string")) return result;
    } catch {
      if (!sent && signal?.aborted) return refused(failure("aborted"));
      // Never replay an SDK invocation, even on a lost write receipt.
    }
    return refused(sent && RETRY[op] === "write" ? failure("delivery_unknown", true) : failure(sent ? "host_error" : "hello_failed", sent));
  };
  return {
    status: () => state,
    hello,
    call: (op, params, options) => invoke(undefined, op, params, options),
    callOnHost: invoke,
    subscribe(params) {
      const { signal, ...fields } = params;
      const input = snapshot(fields);
      return {
        [Symbol.asyncIterator]() {
          const stop = new AbortController();
          const cancel = () => stop.abort();
          signal?.addEventListener("abort", cancel, { once: true });
          if (signal?.aborted) cancel();
          const active = AbortSignal.any([stop.signal, lifetime.signal]);
          let reader: AsyncIterator<Delivered> | undefined;
          const finish = () => { cancel(); signal?.removeEventListener("abort", cancel); };
          return {
            async next() {
              try {
                if (active.aborted) { finish(); return { done: true, value: undefined }; }
                if (!reader) {
                  const client = await bounded(get(), AGENT_HELLO_MS, active);
                  if (active.aborted) { finish(); return { done: true, value: undefined }; }
                  reader = client.subscribe({ ...input, signal: active })[Symbol.asyncIterator]();
                }
                const next = await reader.next();
                if (active.aborted || next.done) { finish(); return { done: true, value: undefined }; }
                return { done: false, value: snapshot(next.value) };
              } catch {
                const cancelled = active.aborted;
                finish();
                if (cancelled) return { done: true, value: undefined };
                throw new LinkError(failure("host_error", true));
              }
            },
            async return() {
              finish();
              await reader?.return?.();
              return { done: true, value: undefined };
            },
          };
        },
      };
    },
    async close() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      state = { state: "none" };
      await (await current?.catch(() => undefined))?.close();
    },
  };
}

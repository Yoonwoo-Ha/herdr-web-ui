import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PI_ASK_BRIDGE_DIRECTORY,
  PI_ASK_BRIDGE_VERSION,
  PI_ASK_EVENTS,
  PI_ASK_SOCKET_PATH_MAX,
  PI_ASK_SUBMIT_TIMEOUT_MS,
  PI_BRIDGE_MODEL_VERSION,
  piAskOpenCalls,
  type PiAskBridgeState,
  type PiAskFlow,
  type PiAskSubmitReply,
  type PiBridgeCommand,
  type PiBridgeCommands,
  type PiBridgeModel,
  type PiBridgeModelError,
  type PiBridgeModelReply,
  type PiBridgeModelState,
  type PiBridgeWindowsEndpoint,
} from "../../../packages/protocol/pi-ask-bridge.ts";

export interface PiEventBus {
  on(channel: string, handler: (data: unknown) => void): () => void;
  emit(channel: string, data: unknown): void;
}

export interface PiSessionContext {
  hasUI?: boolean;
  sessionManager?: { getSessionFile(): unknown; getBranch?(): unknown };
  /** pi's live session state (ExtensionContext): the current model, the scoped ones and the registry */
  model?: unknown;
  scopedModels?: readonly unknown[];
  modelRegistry?: { find(provider: string, modelId: string): unknown };
  /** pi's UI (ExtensionUIContext); interactive pi builds a factory widget with its TUI, RPC pi ignores one */
  ui?: { setWidget?(key: string, content: PiWidgetFactory | undefined, options?: { placement?: "aboveEditor" | "belowEditor" }): void };
}

/** pi-tui's TUI and Component, as far as the bridge uses them */
export type PiWidgetFactory = (tui: { requestRender(): void }, theme: unknown) => { render(width: number): string[]; invalidate(): void };

export interface PiExtensionAPI {
  events: PiEventBus;
  /** pi 1.3.0+: the commands `prompt` can run in this session, extension ones first */
  getCommands?(): unknown;
  getThinkingLevel?(): unknown;
  setModel?(model: unknown): Promise<boolean>;
  setThinkingLevel?(level: string): void;
  on(event: "session_start" | "session_shutdown" | "session_tree", handler: (event: unknown, context: PiSessionContext) => unknown): void;
}

export interface PiAskBridgeOptions {
  events: PiEventBus;
  socketPath: string;
  pid?: number;
  platform?: NodeJS.Platform;
  submitTimeoutMs?: number;
  /** pi's own command list (`pi.getCommands()`), read at each request: a /reload changes it */
  commands?: () => unknown;
  /** pi's model calls; without them the model routes are not served */
  models?: PiModelHost;
}

/** What the model routes ask of pi (ExtensionAPI and pi-ai), injected so the bridge loads outside pi. */
export interface PiModelHost {
  getThinkingLevel(): unknown;
  /** false: no login for the model's provider */
  setModel(model: unknown): Promise<boolean>;
  setThinkingLevel(level: string): void;
  /** pi-ai's getSupportedThinkingLevels */
  levels(model: unknown): Promise<readonly unknown[]> | readonly unknown[];
}

export interface PiAskBridge {
  start(context: PiSessionContext): Promise<void>;
  stop(): Promise<void>;
}

const MAX_BODY_BYTES = 256 * 1024;
const RENDER_WIDGET = "herdr-web-ui-render";

/** pi's own rule (config.js getAgentDir, utils/paths.js normalizePath): PI_CODING_AGENT_DIR with `~` and file: URLs expanded, else ~/.pi/agent. */
export function piAgentDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const dir = env["PI_CODING_AGENT_DIR"];
  if (!dir) return join(home, ".pi", "agent");
  if (dir === "~") return home;
  if (dir.startsWith("~/")) return join(home, dir.slice(2));
  return resolve(/^file:\/\//.test(dir) ? fileURLToPath(dir) : dir);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `<provider>/<id>` of a pi model, or null when it is not one. */
function qualifiedId(model: unknown): string | null {
  return isRecord(model) && typeof model["provider"] === "string" && typeof model["id"] === "string" && model["provider"] && model["id"]
    ? `${model["provider"]}/${model["id"]}`
    : null;
}

const MODEL_REFUSALS: Record<PiBridgeModelError, string> = {
  invalid_request: "A pid and one model or effort are required.",
  wrong_process: "Another pi process answers on this socket.",
  not_offered: "pi does not offer this model.",
  unknown_model: "pi does not know this model.",
  no_login: "pi has no login for this model's provider.",
  unsupported_effort: "The current model does not support this thinking level.",
};

function isSocket(path: string): boolean {
  try { return lstatSync(path).isSocket(); } catch { return false; }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function readBody(request: IncomingMessage): Promise<string | null> {
  return new Promise((done) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { done(null); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on("end", () => done(Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => done(null));
  });
}

let cachedWindowsUserSid: string | undefined;

function windowsSystem32(): string {
  return join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32");
}

function windowsCurrentUserSid(): string | null {
  if (cachedWindowsUserSid !== undefined) return cachedWindowsUserSid;
  if (process.platform !== "win32") return null;
  const result = spawnSync(join(windowsSystem32(), "whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
    windowsHide: true,
    timeout: 5_000,
    encoding: "utf8",
  });
  if (result.status !== 0 || typeof result.stdout !== "string") return null;
  const match = /"(S-1-[0-9-]+)"\s*$/m.exec(result.stdout);
  if (!match) return null;
  return cachedWindowsUserSid = match[1]!;
}

/** Strips inherited ACEs and grants FullControl only to the current user, SYSTEM, and Administrators. */
function lockWindowsPrivateAcl(targetPath: string, as: "directory" | "file"): boolean {
  if (process.platform !== "win32") return true;
  const userSid = windowsCurrentUserSid();
  if (userSid === null) return false;
  const perm = as === "directory" ? "(OI)(CI)F" : "F";
  const result = spawnSync(
    join(windowsSystem32(), "icacls.exe"),
    [targetPath, "/inheritance:r", "/grant:r", `*${userSid}:${perm}`, `*S-1-5-18:${perm}`, `*S-1-5-32-544:${perm}`],
    { windowsHide: true, timeout: 5_000, stdio: "ignore" },
  );
  return result.status === 0;
}

/** Nothing here reads or types into the terminal; a pi without a UI serves nothing. */
export function createPiAskBridge(options: PiAskBridgeOptions): PiAskBridge {
  const { events, socketPath } = options;
  const pid = options.pid ?? process.pid;
  const platform = options.platform ?? process.platform;
  const submitTimeoutMs = options.submitTimeoutMs ?? PI_ASK_SUBMIT_TIMEOUT_MS;
  const flows = new Map<string, PiAskFlow>();
  const submitting = new WeakSet<PiAskFlow>();
  let generation = randomUUID();
  let previousLeaf: string | undefined;
  let context: PiSessionContext | undefined;
  let repaint: (() => void) | undefined;
  let server: Server | null = null;
  // the start still waiting for its listener, and how many stops there were: a stop meanwhile leaves nothing listening
  let starting: Promise<void> | null = null;
  let stops = 0;
  let publishedEndpoint: string | null = null;

  events.on(PI_ASK_EVENTS.started, (data) => {
    if (!isRecord(data) || data["version"] !== 1 || typeof data["flowId"] !== "string") return;
    const { version: _version, ...flow } = data;
    flows.set(data["flowId"], flow as unknown as PiAskFlow);
  });
  events.on(PI_ASK_EVENTS.completed, (data) => {
    if (isRecord(data) && typeof data["flowId"] === "string") flows.delete(data["flowId"]);
  });

  const sessionFile = (): string | null => {
    try {
      const file = context?.sessionManager?.getSessionFile();
      return typeof file === "string" && file.length > 0 ? file : null;
    } catch { return null; }
  };

  /** The entries pi itself records as a session starts (its model and thinking level), before anything is said. */
  const isSetupEntry = (entry: unknown): boolean => isRecord(entry) && (entry["type"] === "model_change" || entry["type"] === "thinking_level_change");

  /** pi-ask's own rule, on the branch pi is on now: what it reopens on resume and what /tree changes. */
  const branchState = () => {
    try {
      const branch = context?.sessionManager?.getBranch?.();
      if (Array.isArray(branch)) {
        const last: unknown = branch.at(-1);
        const leaf = isRecord(last) ? last["id"] : null;
        // An append retains the previous leaf in its ancestry. A sibling or
        // rewind seen before Pi announces navigation must invalidate old actions too.
        if (previousLeaf && !branch.some((entry: unknown) => isRecord(entry) && entry["id"] === previousLeaf)) {
          generation = randomUUID();
          flows.clear();
        }
        previousLeaf = typeof leaf === "string" ? leaf : undefined;
        const hasMessage = branch.some((entry: unknown) => isRecord(entry) && entry["type"] === "message");
        const selection = hasMessage && typeof leaf === "string" && leaf ? { generation, leaf } : null;
        return { openCalls: branch.reduce<string[]>(piAskOpenCalls, []), selection, fresh: branch.every(isSetupEntry), generation };
      }
    } catch { return { openCalls: null, selection: null, fresh: false, generation }; }
    return { openCalls: null, selection: null, fresh: false, generation };
  };

  /** The extension commands in pi's list, or null when pi cannot say (it throws before its runtime is bound). */
  const extensionCommands = (): PiBridgeCommand[] | null => {
    try {
      const all = options.commands?.();
      if (!Array.isArray(all)) return null;
      return all.flatMap((command: unknown): PiBridgeCommand[] => {
        if (!isRecord(command) || command["source"] !== "extension" || typeof command["name"] !== "string") return [];
        const info = isRecord(command["sourceInfo"]) ? command["sourceInfo"] : {};
        return [{
          name: command["name"],
          ...(typeof command["description"] === "string" ? { description: command["description"] } : {}),
          ...(typeof info["scope"] === "string" ? { scope: info["scope"] } : {}),
          ...(typeof info["origin"] === "string" ? { origin: info["origin"] } : {}),
        }];
      });
    } catch { return null; }
  };

  /** pi's scoped models in its order, then its current one, each once, with the levels pi supports. */
  const modelState = async (host: PiModelHost): Promise<{ state: PiBridgeModelState; offered: Map<string, unknown> }> => {
    const offered = new Map<string, unknown>();
    const offer = (model: unknown): void => {
      const id = qualifiedId(model);
      if (id !== null && !offered.has(id)) offered.set(id, model);
    };
    for (const scoped of context?.scopedModels ?? []) if (isRecord(scoped)) offer(scoped["model"]);
    const current = context?.model;
    offer(current);
    const models: PiBridgeModel[] = [];
    for (const [id, model] of offered) {
      const name = isRecord(model) && typeof model["name"] === "string" && model["name"] ? model["name"] : id.slice(id.indexOf("/") + 1);
      const levels = (await host.levels(model)).filter((level): level is string => typeof level === "string");
      models.push({ id, label: name, levels });
    }
    const level = host.getThinkingLevel();
    return {
      offered,
      state: { version: PI_BRIDGE_MODEL_VERSION, pid, models, current: qualifiedId(current), thinkingLevel: typeof level === "string" ? level : null },
    };
  };

  /** Applies a change only to a model pi offers, or a level its current model supports, and answers from a reread. */
  const changeModel = async (host: PiModelHost, body: unknown): Promise<{ status: number; reply: PiBridgeModelReply }> => {
    const refuse = (status: number, error: PiBridgeModelError) =>
      ({ status, reply: { version: PI_BRIDGE_MODEL_VERSION, pid, ok: false, error, message: MODEL_REFUSALS[error] } as const });
    const model = isRecord(body) ? body["model"] : undefined;
    const effort = isRecord(body) ? body["effort"] : undefined;
    if (!isRecord(body) || typeof body["pid"] !== "number" || (typeof model === "string") === (typeof effort === "string")
      || (model !== undefined && typeof model !== "string") || (effort !== undefined && typeof effort !== "string")) {
      return refuse(400, "invalid_request");
    }
    if (body["pid"] !== pid) return refuse(409, "wrong_process");
    const { state, offered } = await modelState(host);
    if (typeof model === "string") {
      if (!offered.has(model)) return refuse(200, "not_offered");
      const slash = model.indexOf("/");
      const resolved = context?.modelRegistry?.find(model.slice(0, slash), model.slice(slash + 1));
      if (qualifiedId(resolved) !== model) return refuse(200, "unknown_model");
      if (await host.setModel(resolved) !== true) return refuse(200, "no_login");
    } else {
      const levels = state.models.find((entry) => entry.id === state.current)?.levels ?? [];
      if (!levels.includes(effort as string)) return refuse(200, "unsupported_effort");
      host.setThinkingLevel(effort as string);
    }
    repaint?.();
    return { status: 200, reply: { version: PI_BRIDGE_MODEL_VERSION, pid, ok: true, state: (await modelState(host)).state } };
  };

  const submit = async (body: unknown): Promise<{ status: number; reply: PiAskSubmitReply }> => {
    if (!isRecord(body) || typeof body["flowId"] !== "string" || typeof body["createdAt"] !== "number" || typeof body["sessionFile"] !== "string" || !isRecord(body["response"])) {
      return { status: 400, reply: { ok: false, error: "invalid_request", message: "flowId, createdAt, sessionFile and response are required." } };
    }
    const flowId = body["flowId"];
    // checked in the same turn as the emit below: pi-ask reopens a call's form under the same flowId,
    // and an answer read for one form must never reach the next
    const flow = flows.get(flowId);
    const branch = branchState();
    if (!flow || submitting.has(flow) || flow.createdAt !== body["createdAt"] || sessionFile() !== body["sessionFile"]
      || (body["generation"] !== undefined && (body["generation"] !== generation || !branch.selection
        || !flow.toolCallId || !branch.openCalls?.includes(flow.toolCallId)))
      || (body["generation"] === undefined && (flow.source === "tool" || flow.toolCallId))) {
      return { status: 200, reply: { ok: false, error: "flow_not_found", message: "Ask flow is not active." } };
    }
    const requestId = `herdr-web-ui-${randomUUID()}`;
    const submitted = generation;
    submitting.add(flow);
    let stopListening = (): void => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = new Promise<{ status: number; reply: PiAskSubmitReply }>((done) => {
      stopListening = events.on(PI_ASK_EVENTS.submitResult, (data) => {
        if (!isRecord(data) || data["requestId"] !== requestId || !submitting.delete(flow)) return;
        if (submitted !== generation || sessionFile() !== body["sessionFile"]) {
          done({ status: 200, reply: { ok: false, error: "flow_not_found", message: "Ask flow is not active." } });
          return;
        }
        // Either outcome closes this form even if pi-ask never emits a completed event.
        if ((data["ok"] === true || data["error"] === "flow_not_found") && flows.get(flowId) === flow) flows.delete(flowId);
        done({
          status: 200,
          reply: data["ok"] === true
            ? { ok: true }
            : { ok: false, error: (["flow_not_found", "invalid_request", "invalid_answer"].includes(data["error"] as string) ? data["error"] : "invalid_request") as "invalid_request", message: typeof data["message"] === "string" ? data["message"] : "pi-ask refused the answer." },
        });
      });
      timer = setTimeout(() => {
        if (flows.get(flowId) === flow) flows.delete(flowId);
        done({ status: 504, reply: { ok: false, error: "timeout", message: "pi-ask did not confirm the answer." } });
      }, submitTimeoutMs);
    });
    try {
      events.emit(PI_ASK_EVENTS.submit, { version: 1, requestId, flowId, response: body["response"] });
      return await settled;
    } finally {
      stopListening();
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const handle = async (request: IncomingMessage, response: ServerResponse, requiredAuth: Buffer | null): Promise<void> => {
    try {
      if (requiredAuth !== null) {
        const rawAuth = request.headers.authorization;
        const actualAuth = typeof rawAuth === "string" ? Buffer.from(rawAuth, "utf8") : null;
        if (actualAuth === null || actualAuth.length !== requiredAuth.length || !timingSafeEqual(actualAuth, requiredAuth)) {
          send(response, 401, { ok: false, error: "unauthorized" });
          return;
        }
      }
      if (request.url === "/v1/state" && request.method === "GET") {
        const { openCalls, selection, fresh, generation: freshGeneration } = branchState();
        send(response, 200, { version: PI_ASK_BRIDGE_VERSION, pid, sessionFile: sessionFile(), flows: [...flows.values()], openCalls,
          ...(request.headers["x-ovis-branch"] === "1" ? { selection, ...(fresh ? { fresh: true, freshGeneration } : {}) } : {}) } satisfies PiAskBridgeState);
        return;
      }
      if (request.url === "/v1/commands" && request.method === "GET") {
        send(response, 200, { version: PI_ASK_BRIDGE_VERSION, pid, commands: extensionCommands() } satisfies PiBridgeCommands);
        return;
      }
      if (request.url === "/v1/submit" && request.method === "POST") {
        const text = await readBody(request);
        let body: unknown = null;
        try { body = text === null ? null : JSON.parse(text); } catch {}
        const { status, reply } = await submit(body);
        send(response, status, reply);
        return;
      }
      const host = options.models;
      if (request.url === "/v2/model" && host !== undefined) {
        if (request.method === "GET") {
          send(response, 200, (await modelState(host)).state);
          return;
        }
        if (request.method === "POST") {
          const text = await readBody(request);
          let body: unknown = null;
          try { body = text === null ? null : JSON.parse(text); } catch {}
          const { status, reply } = await changeModel(host, body);
          send(response, status, reply);
          return;
        }
      }
      send(response, 404, { ok: false, error: "not_found" });
    } catch {
      if (!response.headersSent) send(response, 500, { ok: false, error: "internal" });
    }
  };

  /** pi does not repaint after an extension sets its model or level (its footer shows the change on its next render),
   * and only a widget factory is handed its TUI: an empty one, below the editor where it adds no spacer. */
  const holdRenderer = (session: PiSessionContext): void => {
    try {
      session.ui?.setWidget?.(RENDER_WIDGET, (tui) => {
        repaint = () => tui.requestRender();
        return { render: () => [], invalidate: () => {} };
      }, { placement: "belowEditor" });
    } catch {}
  };

  const removeSocket = (): void => {
    if (isSocket(socketPath)) {
      try { unlinkSync(socketPath); } catch {}
    }
  };

  /** Removes a regular non-symlink endpoint file on Windows (when matching `onlyMatching`, if given); false when occupied by a non-file/link. */
  const removeWindowsEndpoint = (onlyMatching: string | null): boolean => {
    const stat = lstatSync(socketPath, { throwIfNoEntry: false });
    if (stat === undefined) return true;
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    if (onlyMatching !== null) {
      try {
        if (readFileSync(socketPath, "utf8") !== onlyMatching) return true;
      } catch { return true; }
    }
    try { unlinkSync(socketPath); } catch {}
    return true;
  };

  const start = async (next: PiSessionContext): Promise<void> => {
    if (next?.hasUI !== true) return;
    generation = randomUUID();
    previousLeaf = undefined;
    flows.clear();
    context = next;
    repaint = undefined;
    holdRenderer(next);
    const opened = stops;
    // a start still waiting for its listener goes first, and this one goes by what it left
    while (starting !== null) await starting;
    if (stops !== opened || server !== null || (platform !== "win32" && Buffer.byteLength(socketPath) > PI_ASK_SOCKET_PATH_MAX)) return;
    const run = listen(opened);
    starting = run;
    try { await run; } finally { if (starting === run) starting = null; }
  };

  const listen = async (opened: number): Promise<void> => {
    const directory = dirname(socketPath);
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const info = lstatSync(directory);
      if (!info.isDirectory() || info.isSymbolicLink()) return;
      if (platform === "win32") {
        if (!lockWindowsPrivateAcl(directory, "directory")) return;
        if (!removeWindowsEndpoint(null)) return;
        const token = randomBytes(32).toString("hex");
        const auth = Buffer.from(`Bearer ${token}`, "utf8");
        const listening = createServer((request, response) => { void handle(request, response, auth); });
        await new Promise<void>((done, fail) => {
          listening.once("error", fail);
          listening.listen(0, "127.0.0.1", () => { listening.off("error", fail); done(); });
        });
        const address = listening.address();
        if (stops !== opened || typeof address !== "object" || address === null || typeof address.port !== "number") {
          await new Promise<void>((done) => listening.close(() => done()));
          return;
        }
        const record = `${JSON.stringify({ version: PI_ASK_BRIDGE_VERSION, pid, port: address.port, token } satisfies PiBridgeWindowsEndpoint)}\n`;
        const temporary = `${socketPath}.${pid}.${randomUUID()}.tmp`;
        try {
          writeFileSync(temporary, record, { flag: "wx", mode: 0o600 });
          if (!lockWindowsPrivateAcl(temporary, "file")) throw new Error("Could not lock Windows endpoint ACL");
          renameSync(temporary, socketPath);
        } catch (error) {
          try { unlinkSync(temporary); } catch {}
          await new Promise<void>((done) => listening.close(() => done()));
          throw error;
        }
        publishedEndpoint = record;
        listening.unref();
        server = listening;
        return;
      }
      chmodSync(directory, 0o700);
      // only this pid's socket: a crashed earlier process with the same pid left it, nobody listens
      removeSocket();
      const listening = createServer((request, response) => { void handle(request, response, null); });
      await new Promise<void>((done, fail) => {
        listening.once("error", fail);
        listening.listen(socketPath, () => { listening.off("error", fail); done(); });
      });
      if (stops !== opened) {
        await new Promise<void>((done) => listening.close(() => done()));
        removeSocket();
        return;
      }
      chmodSync(socketPath, 0o600);
      publishedEndpoint = null;
      listening.unref();
      server = listening;
    } catch {
      publishedEndpoint = null;
      server = null;
    }
  };

  const stop = async (): Promise<void> => {
    stops++;
    const closing = server;
    const record = publishedEndpoint;
    server = null;
    publishedEndpoint = null;
    context = undefined;
    repaint = undefined;
    flows.clear();
    if (closing === null) {
      // a start still waiting for its listener closes it itself on seeing this stop: done before pi may exit
      if (starting !== null) await starting;
      return;
    }
    await new Promise<void>((done) => closing.close(() => done()));
    if (platform === "win32") removeWindowsEndpoint(record);
    else removeSocket();
  };

  return { start, stop };
}

export default function piAskBridgeExtension(pi: PiExtensionAPI): void {
  const bridge = createPiAskBridge({
    events: pi.events,
    socketPath: join(piAgentDir(), PI_ASK_BRIDGE_DIRECTORY, `${process.pid}.sock`),
    commands: () => pi.getCommands?.(),
    ...(pi.getThinkingLevel && pi.setModel && pi.setThinkingLevel
      ? {
        models: {
          getThinkingLevel: () => pi.getThinkingLevel!(),
          setModel: (model) => pi.setModel!(model),
          setThinkingLevel: (level) => pi.setThinkingLevel!(level),
          // pi's own package, mapped by its extension loader: imported only when asked, so the
          // bridge still loads where pi-ai is not installed
          levels: async (model) => (await import("@earendil-works/pi-ai")).getSupportedThinkingLevels(model as never),
        },
      }
      : {}),
  });
  pi.on("session_start", (_event, context) => bridge.start(context));
  pi.on("session_tree", (_event, context) => bridge.start(context));
  pi.on("session_shutdown", () => bridge.stop());
}

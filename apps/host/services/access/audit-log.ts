/**
 * The remote action log (docs/remote-audit.md): one JSON line, in this PC's state folder, for each action another party
 * takes on this PC: a device (a phone, a browser on another machine, a relay viewer), another PC's Ovis, and an MCP or
 * SDK client. The owner at this PC's own screen is not logged; a program on this PC is logged once it names itself
 * (`x-ovis-client`, which the Ovis SDK, `ovis sdk` and `ovis mcp` send).
 *
 * A line holds when, who, what, the target and the outcome. Never the text typed, pasted or sent to an agent, a file's
 * contents, environment, tokens or a page's contents: a target keeps only named ids, paths and a command's first word.
 * The file is the owner's alone (0600 in the 0700 state folder), rotated at FILE_BYTES with FILES kept, and is never
 * sent anywhere. A write that fails never changes an answer: its error is kept beside the file for `ovis audit`.
 */
import { readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Json, Link, Result } from "../../../../packages/fap-link/link.ts";
import type { ClientMessage } from "../../../../packages/protocol/protocol.ts";
import { errorCode, JsonlFile, writePrivateFile } from "../../platform/jsonl-file.ts";
import type { Access } from "./access.ts";

export const AUDIT_FILE = "remote-actions.jsonl";
const ERROR_FILE = "remote-actions.error.json";
const FILE_BYTES = 1024 * 1024;
const FILES = 3;
/** a connection that keeps typing into one pane is one line per pause this long */
const TYPING_GAP_MS = 60_000;
const BODY_BYTES = 64 * 1024;

export type AuditWho =
  | { readonly via: "relay" | "device"; readonly device: string; readonly label: string; readonly pc?: true }
  | { readonly via: "tailscale"; readonly login: string; readonly node?: string }
  | { readonly via: "portal"; readonly user: string }
  | { readonly via: "token" | "open"; readonly address?: string }
  /** the connection server of another PC that manages this one (its bridge token or channel) */
  | { readonly via: "bridge" }
  /** a program on this PC that named itself */
  | { readonly via: "local" };

/** Who a request or a connection is; null for the owner at this PC's own screen, and for nobody signed in. */
export interface AuditActor {
  readonly who: AuditWho;
  /** the program's own name for itself (`x-ovis-client`): `mcp:<client>`, `ovis-sdk`, or what an SDK caller set */
  readonly client?: string;
  /** the MCP or SDK tool it was running (`x-ovis-tool`) */
  readonly tool?: string;
}

export interface AuditEntry extends AuditActor {
  readonly what: string;
  readonly target?: Readonly<Record<string, string>>;
  /** `handled`: a frame its handler took without an error, which may still have answered with a refusal of its own */
  readonly outcome: "ok" | "handled" | "refused" | "failed";
  readonly status?: number;
}

const NAME = /^[A-Za-z0-9._:/@+-]{1,64}$/;
const named = (value: string | null): string | undefined => value !== null && NAME.test(value) ? value : undefined;

export function auditActor(facts: {
  readonly access: Access;
  readonly ownWindow: boolean;
  /** the request carries another PC's bridge token, or came through its protected channel */
  readonly bridge: boolean;
  /** a relay row this PC vouched for as one of the owner's PCs */
  readonly vouchedPeer: boolean;
  readonly address: string | null;
  readonly node: string | null;
  readonly headers: Headers;
}): AuditActor | null {
  const client = named(facts.headers.get("x-ovis-client"));
  const tool = named(facts.headers.get("x-ovis-tool"));
  const labels = { ...(client === undefined ? {} : { client }), ...(tool === undefined ? {} : { tool }) };
  if (facts.bridge) return { who: { via: "bridge" }, ...labels };
  const { access } = facts;
  if (access.level !== "full") return null;
  if (facts.ownWindow) return client === undefined ? null : { who: { via: "local" }, ...labels };
  const address = facts.address === null ? {} : { address: facts.address };
  switch (access.via) {
    case "relay":
    case "device":
      return access.device === undefined ? { who: { via: "token", ...address }, ...labels }
        : { who: { via: access.via, device: access.device.id, label: access.device.label, ...(facts.vouchedPeer ? { pc: true as const } : {}) }, ...labels };
    case "tailscale": return { who: { via: "tailscale", login: access.login ?? "", ...(facts.node === null ? {} : { node: facts.node }) }, ...labels };
    case "portal": return { who: { via: "portal", user: access.portal?.user ?? "" }, ...labels };
    case "local":
    case "token":
    case "open":
      return { who: { via: access.via === "open" ? "open" : "token", ...address }, ...labels };
  }
}

/** `text` without its control characters, so a value never breaks a line or a terminal that shows it. */
const printable = (text: string): string => Array.from(text).filter((char) => { const code = char.codePointAt(0)!; return code >= 0x20 && code !== 0x7f; }).join("");

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** env's options that take the next word (`-u NAME`, `-C DIR`) */
const ENV_TAKES_ONE = new Set(["-u", "--unset", "-C", "--chdir"]);

/**
 * `command`'s words as a shell splits them: a quoted run stays in its word with its quotes, so a quoted assignment
 * (`PASSWORD='my secret phrase'`) is one word to skip, never words of its own. Null for a quote left open.
 */
function shellWords(command: string): string[] | null {
  const words: string[] = [];
  let word: string | null = null;
  let quote: string | null = null;
  for (const char of command) {
    if (quote !== null) {
      word += char;
      if (char === quote) quote = null;
    } else if (/\s/.test(char)) {
      if (word !== null) words.push(word);
      word = null;
    } else {
      if (char === "'" || char === '"') quote = char;
      word = (word ?? "") + char;
    }
  }
  if (quote !== null) return null;
  if (word !== null) words.push(word);
  return words;
}
const TOKEN_PREFIX = /^(?:gh[pousr]_|github_pat_|glpat-|sk-|xox[abprs]-|AKIA|ASIA|eyJ)/;
/**
 * A word that may be a secret: a known token's prefix, an assignment, or a long run of letters mixed with digits that is
 * no path. Over-redacting a long program name is the safe side.
 */
const tokenShaped = (word: string): boolean => TOKEN_PREFIX.test(word) || word.includes("=")
  || (word.length >= 24 && !/^[/.~]/.test(word) && /[0-9]/.test(word) && /[A-Za-z]/.test(word));

/**
 * A command as the log keeps it: its program's name, without the folder it was run from, past any leading `env` and
 * NAME=value assignments (which may hold a token); a word that looks like a secret is "[redacted]".
 */
export function firstWord(command: string): string | undefined {
  const words = shellWords(command);
  if (words === null) return undefined;
  let index = 0;
  if (words[0] === "env") {
    index = 1;
    while (index < words.length && (words[index]!.startsWith("-") || ASSIGNMENT.test(words[index]!))) index += ENV_TAKES_ONE.has(words[index]!) ? 2 : 1;
  }
  while (index < words.length && ASSIGNMENT.test(words[index]!)) index += 1;
  const word = words[index] ?? "";
  if (word === "") return undefined;
  if (tokenShaped(word)) return "[redacted]";
  const bare = word.startsWith("/") && !word.slice(1).includes("/") ? word : word.split(/[\\/]/).pop() ?? "";
  if (bare === "") return undefined;
  return tokenShaped(bare) ? "[redacted]" : printable(bare).slice(0, 64);
}

/** The body and query fields a line names its target by; nothing else of a request is read. */
const TARGET_FIELDS: Readonly<Record<string, string>> = {
  pane_id: "pane", target_pane_id: "to_pane", tab_id: "tab", workspace_id: "workspace", path: "path", cwd: "cwd",
  machine_id: "pc", plugin_id: "plugin", action_id: "action", thread: "thread",
};

function targetOf(fields: Record<string, unknown>, into: Record<string, string>): void {
  for (const [field, key] of Object.entries(TARGET_FIELDS)) {
    const value = fields[field];
    if (typeof value === "string" && value.trim() !== "" && into[key] === undefined) {
      into[key] = printable(value).slice(0, key === "path" || key === "cwd" ? 1024 : 256);
    }
  }
  // the option an approval chose, by its index or id: never the text typed with it (custom_text, comment)
  const index = fields["option_index"];
  const indices = fields["option_indices"];
  const id = fields["option_id"];
  if (typeof index === "number" && Number.isSafeInteger(index)) into["option"] = String(index);
  else if (Array.isArray(indices) && indices.length > 0 && indices.length <= 32 && indices.every((value) => typeof value === "number" && Number.isSafeInteger(value))) into["option"] = indices.join(",");
  else if (typeof id === "string" && id !== "") into["option"] = NAME.test(id) && !tokenShaped(id) ? id : "[redacted]";
  const agent = fields["agent"];
  const command = typeof fields["command"] === "string" ? fields["command"]
    : typeof agent === "object" && agent !== null && typeof (agent as { kind?: unknown }).kind === "string" ? (agent as { kind: string }).kind : undefined;
  const word = command === undefined ? undefined : firstWord(command);
  if (word !== undefined) into["command"] = word;
}

/** Requests that change nothing but the asking client's own bookkeeping, or only where a pane's view is scrolled to. */
const QUIET = new Set(["/api/telemetry", "/api/connection-diagnostics", "/api/seen", "/api/devices/joins/seen", "/api/usage/peer", "/api/usage/statusline", "/api/pane/scroll"]);
/** Reads of a file's or a change's contents, logged like an action. */
const READS = new Set(["/api/fs/file", "/api/fs/text", "/api/workspace/diff/file", "/api/workspace/git/show", "/ws", "/ws/fap"]);
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const BROWSER_PANEL = /^\/api\/browser-panels\/([^/]+)/;

/** The frames of a connection that act on a pane; the typing ones are logged once per pause. */
const TYPING = new Set(["input", "keys", "insert"]);
const FRAMES = new Set([...TYPING, "submit", "secret", "take-over", "pending-action"]);
/** the frames a connection that may only watch (observe mode) is refused at once (core/input.ts) */
const OBSERVE_REFUSES = new Set([...TYPING, "submit", "secret"]);
/** the panes a connection's typing is remembered for, the least recently typed let go first */
const TYPING_PANES = 256;

export interface AuditStatus {
  readonly path: string;
  /** the files kept, the current one with its rotations */
  readonly files: number;
  readonly bytes: number;
  readonly limit_bytes: number;
  readonly last_write_at: string | null;
  readonly last_error: { readonly code: string; readonly at: string } | null;
}

export function auditStatus(stateDir: string, limits: { fileBytes?: number; files?: number } = {}): AuditStatus {
  const path = join(stateDir, AUDIT_FILE);
  const fileAt = (name: string) => { try { const stat = statSync(name); return stat.isFile() ? stat : null; } catch { return null; } };
  let files = 0;
  let bytes = 0;
  for (let index = 0; index < (limits.files ?? FILES); index++) {
    const stat = fileAt(index === 0 ? path : `${path}.${index}`);
    if (stat === null) continue;
    bytes += stat.size;
    files += 1;
  }
  const lastWrite = fileAt(path)?.mtime.toISOString() ?? null;
  let lastError: AuditStatus["last_error"] = null;
  try {
    const error = JSON.parse(readFileSync(join(stateDir, ERROR_FILE), "utf8")) as { code?: unknown; at?: unknown };
    if (typeof error.code === "string" && typeof error.at === "string") lastError = { code: error.code, at: error.at };
  } catch { /* no write has failed */ }
  return { path, files, bytes, limit_bytes: (limits.fileBytes ?? FILE_BYTES) * (limits.files ?? FILES), last_write_at: lastWrite, last_error: lastError };
}

/** The last `count` lines, oldest first, across the rotation. */
export function auditTail(stateDir: string, count: number, files = FILES): string[] {
  const path = join(stateDir, AUDIT_FILE);
  const kept: string[] = [];
  for (let index = 0; index < files && kept.length < count; index++) {
    let text: string;
    try { text = readFileSync(index === 0 ? path : `${path}.${index}`, "utf8"); } catch { continue; }
    kept.unshift(...text.split("\n").filter((line) => line !== "").slice(-(count - kept.length)));
  }
  return kept;
}

/**
 * At most BODY_BYTES of a copy of a request's body, read as the route reads its own; `stop` ends the read where it is,
 * for a body the route left unread. Never more is buffered for the log, and a body past the bound gives null.
 */
function peekBody(body: ReadableStream<Uint8Array>): { readonly text: Promise<string | null>; stop(): void } {
  const reader = body.getReader();
  const stop = () => { reader.cancel().catch(() => undefined); };
  const text = (async () => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks).toString("utf8");
        size += value.byteLength;
        if (size > BODY_BYTES) return null;
        chunks.push(value);
      }
    } catch {
      return null;
    } finally {
      stop();
    }
  })();
  return { text, stop };
}

function jsonObject(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const body: unknown = JSON.parse(text);
    return typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** A path segment as the route was asked it: decoded where it decodes, else as it came. */
function segment(raw: string): string {
  try { return printable(decodeURIComponent(raw)).slice(0, 256); } catch { return printable(raw).slice(0, 256); }
}

export class AuditLog {
  readonly path: string;
  private readonly file: JsonlFile;
  private readonly fileBytes: number;
  private readonly files: number;
  private readonly now: () => number;
  /** the last write failed: warned once, and the error file says so until a write succeeds */
  private failing = false;
  /** a write succeeded since the start or since the last failure, so no error file stands */
  private healthy = false;
  private closed = false;

  constructor(private readonly stateDir: string, options: { fileBytes?: number; files?: number; now?: () => number } = {}) {
    this.path = join(stateDir, AUDIT_FILE);
    this.fileBytes = options.fileBytes ?? FILE_BYTES;
    this.files = options.files ?? FILES;
    this.file = new JsonlFile(this.path, { fileBytes: this.fileBytes, files: this.files });
    this.now = options.now ?? Date.now;
  }

  status(): AuditStatus {
    return auditStatus(this.stateDir, { fileBytes: this.fileBytes, files: this.files });
  }

  write(entry: AuditEntry): void {
    if (this.closed) return;
    const at = new Date(this.now()).toISOString();
    const errorFile = join(this.stateDir, ERROR_FILE);
    try {
      this.file.append(Buffer.from(`${JSON.stringify({ at, ...entry })}\n`));
    } catch (error) {
      this.file.close();
      this.healthy = false;
      const code = errorCode(error);
      try { writePrivateFile(errorFile, JSON.stringify({ code, at })); } catch { /* the folder itself cannot be written: the warning says it */ }
      if (this.failing) return;
      this.failing = true;
      try { console.warn(`Remote action log not written: ${AUDIT_FILE} (${code})`); } catch { /* a diagnostic failure must not change an answer */ }
      return;
    }
    this.failing = false;
    if (this.healthy) return;
    this.healthy = true;
    try { rmSync(errorFile, { force: true }); } catch { /* an error file that stays says less than the log that is written */ }
  }

  /** Writes nothing more: the server stops. */
  close(): void {
    this.closed = true;
    this.file.close();
  }

  /**
   * The line an admitted HTTP request leaves once answered (`end`), or null when it leaves none: the owner's own, a read
   * of no file, the client's own bookkeeping. A JSON body's target fields come from a copy read alongside the route, at
   * most BODY_BYTES of it (peekBody); the answer never waits for the line, and nothing here changes it.
   */
  beginRequest(actor: AuditActor | null, request: Request, url: URL): { end(route: string, status: number): Promise<void> } | null {
    if (actor === null || QUIET.has(url.pathname)) return null;
    const { method } = request;
    if (!MUTATING.has(method) && !READS.has(url.pathname)) return null;
    const type = request.headers.get("content-type") ?? "";
    const copy = MUTATING.has(method) && request.body !== null && (type === "" || /json|text\/plain/i.test(type)) ? request.clone().body : null;
    const peek = copy === null ? null : peekBody(copy);
    const line = (route: string, status: number, body: Record<string, unknown> | null) => {
      const target: Record<string, string> = {};
      targetOf(Object.fromEntries(url.searchParams), target);
      const panel = BROWSER_PANEL.exec(url.pathname)?.[1];
      if (panel !== undefined) target["browser"] = segment(panel);
      if (body !== null) targetOf(body, target);
      this.write({
        ...actor, what: `${method} ${route === "unmatched" ? printable(url.pathname).slice(0, 256) : route}`,
        ...(Object.keys(target).length === 0 ? {} : { target }),
        outcome: status < 400 ? "ok" : status < 500 ? "refused" : "failed", status,
      });
    };
    return {
      end: (route, status) => {
        if (peek === null) {
          line(route, status, null);
          return Promise.resolve();
        }
        // a body the route left unread gets nothing more read for the log
        if (!request.bodyUsed) peek.stop();
        return peek.text.then((text) => line(route, status, jsonObject(text)));
      },
    };
  }

  /**
   * What a connection of `actor` records of each frame it handled: `failed` when its handler threw, `observing` when the
   * connection could only watch as it came. A connection names no tool: the one it was opened under is not the one each
   * frame is sent for.
   */
  frames(actor: AuditActor): FrameRecorder {
    const connection = withoutTool(actor);
    const typedAt = new Map<string, number>();
    return (message, failed, observing = false) => {
      const { type } = message;
      if (typeof type !== "string" || !FRAMES.has(type)) return;
      const target: Record<string, string> = {};
      targetOf(message as unknown as Record<string, unknown>, target);
      if (TYPING.has(type)) {
        const pane = target["pane"] ?? "";
        const last = typedAt.get(pane);
        const now = this.now();
        typedAt.delete(pane);
        typedAt.set(pane, now);
        if (typedAt.size > TYPING_PANES) typedAt.delete(typedAt.keys().next().value!);
        if (last !== undefined && now - last < TYPING_GAP_MS) return;
      }
      if (message.type === "submit" && typeof message.text === "string" && message.text.trim().startsWith("/")) {
        // the command's name, never a word that is all that was sent: `/hunter2` may be a password typed by mistake
        const text = message.text.trim();
        const word = firstWord(text);
        target["command"] = word === undefined || word === text ? "[slash command]" : word;
      }
      const outcome = failed ? "failed" : observing && OBSERVE_REFUSES.has(type) ? "refused" : "handled";
      this.write({ ...connection, what: `ws ${type}`, ...(Object.keys(target).length === 0 ? {} : { target }), outcome });
    };
  }
}

type FrameRecorder = (message: ClientMessage, failed: boolean, observing?: boolean) => void;

const withoutTool = ({ tool: _tool, ...actor }: AuditActor): AuditActor => actor;
/** The recorder of each terminal connection another party opened, by the data object its upgrade passed. */
const connectionRecorders = new WeakMap<object, FrameRecorder>();

/** `data`, a connection's upgrade data, recorded by `log` as `actor`'s; the owner's own (null) records nothing. */
export function auditConnection<D extends object>(data: D, log: AuditLog, actor: AuditActor | null): D {
  if (actor !== null) connectionRecorders.set(data, log.frames(actor));
  return data;
}

/** What records the frames of the connection whose data this is (core/socket.ts), if another party opened it. */
export const connectionAudit = (data: object): FrameRecorder | undefined => connectionRecorders.get(data);

/**
 * The agent link's ops that change nothing: every other op, one added upstream later included, is logged. Whether an op
 * may be retried (fap/ops.ts RETRY) says nothing of this: `thread_config_set` is retried like a read, and turns on a
 * thread's auto-approve or takes off its sandbox.
 */
const FAP_READS: ReadonlySet<string> = new Set(["thread_list", "thread_read", "thread_config_get", "sessions", "harnesses", "models", "fleet", "devices"]);

/**
 * The values a thread's config option is logged with: the options harnesses offer for sandbox, approval and permission
 * modes and reasoning effort, and on/off words. Any other value may be free text a caller sent (a key, a password), and
 * is "[redacted]".
 */
const CONFIG_VALUES: ReadonlySet<string> = new Set([
  "read-only", "workspace-write", "danger-full-access", "untrusted", "on-failure", "on-request", "never",
  "default", "acceptEdits", "plan", "bypassPermissions", "dontAsk", "auto",
  "none", "minimal", "low", "medium", "high", "xhigh", "max",
  "on", "off", "enabled", "disabled", "allow", "deny", "ask",
]);
const configValue = (value: unknown): string => typeof value === "boolean" || value === null ? String(value)
  : typeof value === "string" && CONFIG_VALUES.has(value) ? value : "[redacted]";

/** `link` as an agent-link socket of `actor` uses it: each op that changes something is logged by its op and thread. */
export function auditedLink(link: Link, log: AuditLog, opener: AuditActor): Link {
  // one link serves every tool of its client: the tool it was opened under names none of the later calls
  const actor = withoutTool(opener);
  const record = (op: string, params: Json, outcome: AuditEntry["outcome"]) => {
    const target: Record<string, string> = {};
    if (typeof params === "object" && params !== null && !Array.isArray(params)) {
      const fields = params as Record<string, unknown>;
      targetOf(fields, target);
      const harness = typeof fields["harness"] === "string" ? firstWord(fields["harness"]) : undefined;
      if (harness !== undefined) target["command"] = harness;
      // a config change names its setting, and its value only where it is a flag or one of the known options
      const config = fields["config_id"];
      if (typeof config === "string" && config !== "") {
        target["config"] = tokenShaped(config) ? "[redacted]" : printable(config).slice(0, 64);
        if (Object.hasOwn(fields, "value")) target["value"] = configValue(fields["value"]);
      }
    }
    log.write({ ...actor, what: `fap ${op}`, ...(Object.keys(target).length === 0 ? {} : { target }), outcome });
  };
  return {
    hello: () => link.hello(),
    subscribe: (params) => link.subscribe(params),
    close: () => link.close(),
    async call(op: string, params: Json, limits?: Parameters<Link["call"]>[2]): Promise<Result> {
      if (FAP_READS.has(op)) return link.call(op, params, limits);
      let result: Result;
      try {
        result = await link.call(op, params, limits);
      } catch (error) {
        record(op, params, "failed");
        throw error;
      }
      record(op, params, result.kind === "ok" ? "ok" : "failed");
      return result;
    },
  };
}

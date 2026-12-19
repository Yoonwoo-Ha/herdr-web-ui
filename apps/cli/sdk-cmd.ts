/**
 * `ovis sdk` CLI: declarative command-line interface over `@ovis/sdk`'s `OVIS_SDK_SURFACE`.
 * Connects strictly to an existing Ovis host URL (never spawns host processes).
 */
import { parseArgs } from "node:util";
import { DEFAULT_PORT } from "../../packages/protocol/protocol.ts";
import {
  createSurface,
  filterSurfaceEntries,
  OvisError,
  createHttpTransport,
  createOvisClient,
  getSurfaceEntry,
  isSurfaceEntryReadOnly,
  toOvisError,
  toSafeErrorPayload,
  type HttpTransportOptions,
  type OvisClient,
  type OvisClientHttpOptions,
  type OvisSurfaceEntry,
  type OvisWebSocketLike,
} from "../../packages/sdk/index.ts";
import type { commandServer } from "./plugin-port.ts";
import sdkGuide from "../../skills/ovis-workspace/references/sdk.md" with { type: "text" };
import agentsGuide from "../../skills/ovis-workspace/references/agents.md" with { type: "text" };
import machinesGuide from "../../skills/ovis-workspace/references/machines.md" with { type: "text" };
import orchestrationGuide from "../../skills/ovis-workspace/references/orchestration.md" with { type: "text" };
import browserGuide from "../../skills/ovis-workspace/references/browser.md" with { type: "text" };
import recoveryGuide from "../../skills/ovis-workspace/references/recovery.md" with { type: "text" };

const guides = new Map([
  ["sdk", sdkGuide],
  ["agents", agentsGuide],
  ["machines", machinesGuide],
  ["orchestration", orchestrationGuide],
  ["browser", browserGuide],
  ["recovery", recoveryGuide],
]);


export const DEFAULT_OVIS_URL = `http://127.0.0.1:${DEFAULT_PORT}`;

export type CliEnv = Readonly<Record<string, string | undefined>>;

export interface SdkCommandDeps {
  readonly env?: CliEnv;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
  readonly createClient?: (options: OvisClientHttpOptions) => OvisClient;
  readonly signal?: AbortSignal;
  /** The Ovis this command belongs to (apps/cli/plugin-port.ts commandServer), asked when neither --url nor OVIS_URL names one. */
  readonly ownHost?: () => ReturnType<typeof commandServer>;
}

/**
 * The client of a command. With neither --url nor OVIS_URL, its host is its own Ovis (`ownHost`, as `ovis status` finds
 * it); where a host is named, nothing local is looked up, so a settings file that cannot be read never stops it, and the
 * ambient host stays OVIS_URL or the loopback default. A desktop app's own command checks before each request that the
 * app's listener is still the one it found, on the same port, and sends with no proxy and no redirect, as `ovis approve`
 * does: a request after the app closed or restarted fails with desktop_listener_changed. Any other host a command found
 * (PORT, the port a start kept, the default) is sent the environment's token only after it answered as an Ovis, asked as
 * `ovis status` asks it (bridgeHealth) with no token, no proxy and no redirect, and the requests then go to it the same
 * direct way. It is asked before the client is handed out and, while it has not answered so, again before each request
 * and each link (a socket, which waits for that answer): a command starts with Ovis down, and its requests fail until
 * Ovis answers, with host_unverified (a link's call with device_unavailable). A request that fails to reach it, and a link
 * to it that closes or fails, has it asked again. A shape check, not a proof: it keeps the token from another program on
 * a port named by mistake, not from one that answers as an Ovis, nor from one that took the port between two requests.
 */
export async function commandClient(flags: ConnectionFlagInput, deps: SdkCommandDeps, readOnly?: boolean, caller?: HttpTransportOptions["client"]): Promise<OvisClient> {
  const env = deps.env ?? process.env;
  const named = flags.url !== undefined || (env["OVIS_URL"]?.trim() ?? "") !== "";
  const host = named ? undefined : await deps.ownHost?.();
  // the name the host's remote action log records for this command (docs/remote-audit.md)
  const connection = { ...resolveOvisConnection(flags, env, host?.origin), ...(caller === undefined ? {} : { client: caller }) };
  const mode = readOnly ? { fapMode: "read" as const } : {};
  const desktop = host?.desktop ?? null;
  const given = flags.token !== undefined || flags.tokenEnv !== undefined || flags.deviceToken !== undefined || flags.deviceTokenEnv !== undefined;
  const found = !named && desktop === null && !given && (connection.token !== undefined || connection.deviceToken !== undefined);
  if (desktop === null && !found) return (deps.createClient ?? createOvisClient)({ ...connection, ...mode });

  // built first, so a URL the transport refuses (plaintext off this PC) is refused before anything is asked of it
  const transport = createHttpTransport(connection);
  const direct = (init?: RequestInit) => ({ ...init, proxy: false, redirect: "error" as const });
  let listener: { now(): Promise<void>; open(path: string): OvisWebSocketLike; lost(): void };
  if (desktop === null) {
    const { bridgeHealth } = await import("./plugin-server.ts");
    const unverified = () => new OvisError({
      kind: "unreachable",
      code: "host_unverified",
      message: `Nothing answered as an Ovis at ${transport.baseUrl}, so the token was not sent there.`,
      hint: "Start or update Ovis, or name its host with --url or OVIS_URL.",
    });
    let verified = false;
    let asking: Promise<boolean> | null = null;
    const ask = (): Promise<boolean> => {
      if (asking !== null) return asking;
      const asked = bridgeHealth(transport.baseUrl, direct()).then((health) => {
        if (asking === asked) {
          verified = health !== null;
          if (!verified) asking = null;
        }
        return health !== null;
      });
      return asking = asked;
    };
    const lost = () => { verified = false; asking = null; };
    // answered before the client is handed out, so its first link does not wait; no answer is no failure here: the first
    // request asks again, so a command still starts while Ovis is down
    await ask();
    listener = {
      now: async () => { if (!verified && !await ask()) throw unverified(); },
      open: (path) => socketOnceAnswered(verified ? Promise.resolve(true) : ask(), () => transport.openSocket(path), lost),
      lost,
    };
  } else {
    const { record, identity } = desktop;
    const { desktopCommandListener, desktopCommandListenerSync } = await import("../../packages/protocol/desktop-command-listener.ts");
    const checkListener = (current: ReturnType<typeof desktopCommandListenerSync>) => {
      if (current === null || current.identity !== identity || `http://127.0.0.1:${current.port}` !== connection.url) {
        throw new OvisError({
          kind: "conflict",
          code: "desktop_listener_changed",
          message: "The Ovis desktop server closed or changed.",
          hint: "Open the Ovis app and restart the command.",
        });
      }
    };
    listener = {
      now: async () => checkListener(await desktopCommandListener(record)),
      open: (path) => {
        checkListener(desktopCommandListenerSync(record));
        return transport.openSocket(path);
      },
      lost: () => {},
    };
  }
  return createOvisClient({
    ...mode,
    transport: {
      baseUrl: connection.url,
      async fetch(path, init) {
        await listener.now();
        try {
          return await transport.fetch(path, direct(init));
        } catch (error) {
          listener.lost();
          throw error;
        }
      },
      openSocket(path) {
        return listener.open(path);
      },
    },
  });
}

/**
 * A socket to a found host that opens only once `answered` says the host answered as an Ovis: CONNECTING until then, and
 * closed without opening where it did not. `ended` is told when it closes or fails, whether it opened or not.
 */
function socketOnceAnswered(answered: Promise<boolean>, open: () => OvisWebSocketLike, ended: () => void): OvisWebSocketLike {
  let real: OvisWebSocketLike | undefined;
  let closed = false;
  const shut = (reason: string) => {
    if (closed) return;
    closed = true;
    ended();
    socket.onclose?.({ code: 1006, reason });
  };
  const socket: OvisWebSocketLike = {
    CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3,
    get readyState() { return real?.readyState ?? (closed ? 3 : 0); },
    onopen: null, onmessage: null, onclose: null, onerror: null,
    send(data) { real?.send(data); },
    close(code, reason) {
      if (real !== undefined) real.close(code, reason);
      else shut(reason ?? "closed");
    },
  };
  void answered.then((yes) => {
    if (closed) return;
    if (!yes) return shut("host_unverified");
    try {
      real = open();
    } catch {
      return shut("socket_open_failed");
    }
    real.onopen = (event) => socket.onopen?.(event);
    real.onmessage = (event) => socket.onmessage?.(event);
    real.onerror = (event) => { ended(); socket.onerror?.(event); };
    real.onclose = (event) => { closed = true; ended(); socket.onclose?.(event); };
    if (real.readyState === real.OPEN) socket.onopen?.(undefined);
  });
  return socket;
}

export interface ResolvedOvisConnection {
  readonly url: string;
  readonly token?: string;
  readonly deviceToken?: string;
}

export interface ConnectionFlagInput {
  readonly url?: string;
  readonly token?: string;
  readonly tokenEnv?: string;
  readonly deviceToken?: string;
  readonly deviceTokenEnv?: string;
}

function readRequiredEnvVar(env: CliEnv, name: string, flagName: string): string {
  const trimmedName = name.trim();
  if (trimmedName.length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${flagName} requires a non-empty environment variable name.`,
    });
  }
  const value = env[trimmedName];
  if (value === undefined || value.trim().length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "missing_env_token",
      message: `Environment variable "${trimmedName}" referenced by ${flagName} is unset or empty.`,
      hint: `Export ${trimmedName} with a non-empty token before running this command.`,
      details: { envVar: trimmedName, flag: flagName },
    });
  }
  return value;
}

function tryParseOrigin(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return undefined;
  }
}

/**
 * Resolves Ovis host connection settings from explicit flags -> environment (`OVIS_URL`, `OVIS_TOKEN`, `OVIS_DEVICE_TOKEN`)
 * -> `ownHost`, the command's own Ovis (`commandClient`; loopback default `http://127.0.0.1:7317`), where null means
 * it is not running. Never spawns host processes.
 * When `--url` explicitly overrides the ambient URL with a different origin, ambient `OVIS_TOKEN` / `OVIS_DEVICE_TOKEN`
 * are NOT inherited (explicit credential flags/env are required).
 */
export function resolveOvisConnection(
  flags: ConnectionFlagInput,
  env: CliEnv = process.env,
  ownHost: string | null = DEFAULT_OVIS_URL,
): ResolvedOvisConnection {
  if (flags.token !== undefined && flags.tokenEnv !== undefined) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_auth",
      message: "Specify at most one of --token or --token-env.",
    });
  }
  if (flags.deviceToken !== undefined && flags.deviceTokenEnv !== undefined) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_auth",
      message: "Specify at most one of --device-token or --device-token-env.",
    });
  }

  let explicitToken: string | undefined;
  if (flags.token !== undefined) {
    if (flags.token.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: "--token must not be empty.",
      });
    }
    explicitToken = flags.token;
  } else if (flags.tokenEnv !== undefined) {
    explicitToken = readRequiredEnvVar(env, flags.tokenEnv, "--token-env");
  }

  let explicitDeviceToken: string | undefined;
  if (flags.deviceToken !== undefined) {
    if (flags.deviceToken.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: "--device-token must not be empty.",
      });
    }
    explicitDeviceToken = flags.deviceToken;
  } else if (flags.deviceTokenEnv !== undefined) {
    explicitDeviceToken = readRequiredEnvVar(env, flags.deviceTokenEnv, "--device-token-env");
  }

  if (explicitToken !== undefined && explicitDeviceToken !== undefined) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_auth",
      message: "Specify at most one of bearer token or device token.",
    });
  }

  const envUrlRaw = env["OVIS_URL"]?.trim();
  const ambientUrl = envUrlRaw !== undefined && envUrlRaw.length > 0 ? envUrlRaw : ownHost;
  const flagUrlRaw = flags.url?.trim();
  // a blank target (an unset variable in a script) is an error, never the ambient host and its token
  if (flags.url !== undefined && (flagUrlRaw === undefined || flagUrlRaw.length === 0)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: "--url must not be empty.",
    });
  }
  const hasExplicitUrl = flagUrlRaw !== undefined;
  const url = flagUrlRaw ?? ambientUrl;
  if (url === null) {
    throw new OvisError({
      kind: "unreachable",
      code: "host_not_running",
      message: "The Ovis app this command belongs to is not running.",
      hint: "Open the Ovis app, or name a host with --url or OVIS_URL.",
    });
  }

  const canInheritAmbientAuth =
    !hasExplicitUrl ||
    (ambientUrl !== null && (() => {
      const targetOrigin = tryParseOrigin(url);
      const ambientOrigin = tryParseOrigin(ambientUrl);
      return targetOrigin !== undefined && ambientOrigin !== undefined && targetOrigin === ambientOrigin;
    })());

  let token = explicitToken;
  let deviceToken = explicitDeviceToken;
  if (token === undefined && deviceToken === undefined && canInheritAmbientAuth) {
    const envToken = env["OVIS_TOKEN"];
    const envDeviceToken = env["OVIS_DEVICE_TOKEN"];
    if (envToken !== undefined && envToken.trim().length > 0) {
      token = envToken;
    } else if (envDeviceToken !== undefined && envDeviceToken.trim().length > 0) {
      deviceToken = envDeviceToken;
    }
  }

  return {
    url,
    ...(token !== undefined ? { token } : {}),
    ...(deviceToken !== undefined ? { deviceToken } : {}),
  };
}

export function sdkHelp(subcommand?: string): string {
  switch (subcommand ?? "") {
    case "list":
      return [
        "Usage: ovis sdk list [--read-only] [--json]",
        "",
        "List all tools registered in OVIS_SDK_SURFACE.",
        "",
        "Flags:",
        "  --read-only         Show only read-only tools",
        "  --json              Output tool definitions as JSON",
        "  -h, --help          Show this help",
        "",
      ].join("\n");
    case "guide":
      return "Usage: ovis sdk guide <topic>\n\nTopics: " + [...guides.keys()].join(", ") + "\n";
    case "describe":
      return [
        "Usage: ovis sdk describe <toolName> [--json]",
        "",
        "Show a tool's description, read-only flag, and JSON Schema.",
        "",
        "Flags:",
        "  --json         Output the raw surface entry as JSON",
        "  -h, --help     Show this help",
        "",
      ].join("\n");
    case "call":
      return [
        "Usage: ovis sdk call <toolName> [flags] [--key value ...]",
        "",
        "Invoke an Ovis SDK tool against a running Ovis host and print JSON output.",
        "",
        "Flags:",
        "  --input <json>           JSON object of tool arguments",
        `  --url <url>              Ovis host URL (default: $OVIS_URL, else the Ovis the ovis command belongs to, else ${DEFAULT_OVIS_URL})`,
        "  --token <tok>            Bearer token (default: $OVIS_TOKEN)",
        "  --token-env <ENV>        Read bearer token from environment variable ENV",
        "  --device-token <tok>     Device token (default: $OVIS_DEVICE_TOKEN)",
        "  --device-token-env <ENV> Read device token from environment variable ENV",
        "  --read-only              Allow only passive reads",
        "  --                       Treat all following --key flags as tool arguments",
        "  -h, --help               Show this help",
        "",
      ].join("\n");
    default:
      return [
        "Usage: ovis sdk <command> [arguments]",
        "",
        "Inspect and invoke SDK tools on an existing Ovis host.",
        "Use tasks.start for a new native tab or tasks.assign for a selected agent pane.",
        "Use tasks.background for a tracked FAP task and tasks.interrupt for its recorded turn.",
        "With the owner's confirmation, tasks.release ends local tracking of an unknown FAP task. The worker may still run.",
        "Background tasks require owner access to this PC and an explicit surface and permission preset.",
        "Use sessions.* for native Ovis agent panes and agents.* for FAP threads.",
        "",
        "Commands:",
        "  list [--read-only] [--json]               List available SDK tools",
        "  guide <topic>                             Read an offline agent guide",
        "  describe <toolName> [--json]              Show tool metadata and JSON Schema",
        "  call <toolName> [--input <json> | --k v]  Invoke a tool and print JSON result",
        "",
        "Environment:",
        `  OVIS_URL           Target Ovis host URL (default: the Ovis the ovis command belongs to, else ${DEFAULT_OVIS_URL})`,
        "  OVIS_TOKEN         Bearer token for Ovis host authentication",
        "  OVIS_DEVICE_TOKEN  Device token fallback when OVIS_TOKEN is unset",
        "",
      ].join("\n");
  }
}

function writeError(stderr: (text: string) => void, error: unknown): number {
  const ovisError = toOvisError(error);
  stderr(`${JSON.stringify({ error: toSafeErrorPayload(ovisError) }, null, 2)}\n`);
  return ovisError.kind === "usage" ? 2 : 1;
}

function formatListTable(entries: readonly OvisSurfaceEntry[]): string {
  if (entries.length === 0) return "";
  const width = Math.max(...entries.map((entry) => entry.name.length));
  return `${entries
    .map((entry) => `${entry.name.padEnd(width)}  [${entry.access.padEnd(5)}]  ${entry.description}`)
    .join("\n")}\n`;
}

function formatDescribeText(entry: OvisSurfaceEntry): string {
  return [
    `Name:        ${entry.name}`,
    `Category:    ${entry.category}`,
    `Access:      ${entry.access}`,
    `Read-only:   ${isSurfaceEntryReadOnly(entry) ? "true" : "false"}`,
    `Description: ${entry.description}`,
    "Input Schema:",
    JSON.stringify(entry.inputSchema, null, 2),
    "",
  ].join("\n");
}

function isFlagShapedOption(token: string): boolean {
  return token === "--" || token === "-h" || token.startsWith("--");
}

function readFlagValue(args: readonly string[], index: number, flag: string, inlineValue?: string): { value: string; nextIndex: number } {
  if (inlineValue !== undefined) {
    return { value: inlineValue, nextIndex: index };
  }
  const next = args[index + 1];
  if (next === undefined) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: `Flag ${flag} requires a value.`,
    });
  }
  if (isFlagShapedOption(next)) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: `Flag ${flag} requires a value (got option "${next}"). Use ${flag}=${next} for a literal flag-shaped value.`,
    });
  }
  return { value: next, nextIndex: index + 1 };
}

function splitFlagToken(token: string): { name: string; inlineValue?: string } {
  const eq = token.indexOf("=");
  if (eq > 0) {
    return { name: token.slice(0, eq), inlineValue: token.slice(eq + 1) };
  }
  return { name: token };
}

function kebabToCamel(key: string): string {
  return key.replace(/-([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function kebabToSnake(key: string): string {
  return key.replace(/-/g, "_");
}

function resolvePropertyKey(rawKey: string, entry: OvisSurfaceEntry | undefined): string {
  if (entry === undefined) return rawKey;
  const props = entry.inputSchema.properties;
  if (Object.hasOwn(props, rawKey)) return rawKey;
  if (rawKey.includes("-")) {
    const camel = kebabToCamel(rawKey);
    if (Object.hasOwn(props, camel)) return camel;
    const snake = kebabToSnake(rawKey);
    if (Object.hasOwn(props, snake)) return snake;
  }
  return rawKey;
}

function parseBooleanLiteral(raw: string, key: string): boolean {
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new OvisError({
    kind: "usage",
    code: "invalid_arguments",
    message: `Flag --${key} expects a boolean value ("true" or "false"), got "${raw}".`,
  });
}

function coerceFlagValue(
  raw: string,
  key: string,
  schema: Readonly<Record<string, unknown>> | undefined,
): unknown {
  const schemaType = typeof schema?.["type"] === "string" ? schema["type"] : "";
  switch (schemaType) {
    case "boolean":
      return parseBooleanLiteral(raw, key);
    case "integer": {
      const parsed = Number(raw);
      if (!Number.isInteger(parsed)) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: `Flag --${key} expects an integer, got "${raw}".`,
        });
      }
      return parsed;
    }
    case "number": {
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || raw.trim().length === 0) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: `Flag --${key} expects a finite number, got "${raw}".`,
        });
      }
      return parsed;
    }
    case "array": {
      if (raw.trimStart().startsWith("[")) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch (cause) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `Flag --${key} received invalid JSON array.`,
            cause,
          });
        }
        if (!Array.isArray(parsed)) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `Flag --${key} expects a JSON array.`,
          });
        }
        return parsed;
      }
      return raw.length === 0 ? [] : raw.split(",");
    }
    case "object": {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (cause) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: `Flag --${key} expects a JSON object.`,
          cause,
        });
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: `Flag --${key} expects a JSON object.`,
        });
      }
      return parsed;
    }
    case "string":
      return raw;
    default: {
      // Unconstrained JSON value (e.g. `agents.answer_request`'s `answer`): try JSON, else keep string.
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    }
  }
}

function toNullProtoRecord(source: Record<string, unknown>): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    Object.defineProperty(out, key, {
      value: source[key],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function parseJsonObjectFlag(raw: string, flagName: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_json",
      message: `${flagName} requires valid JSON.`,
      cause,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${flagName} must be a JSON object.`,
    });
  }
  return toNullProtoRecord(parsed as Record<string, unknown>);
}

interface ParsedCallCommand {
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly connectionFlags: ConnectionFlagInput;
  readonly readOnly: boolean;
}

function parseCallArgs(args: readonly string[]): ParsedCallCommand {
  let toolName: string | undefined;
  let entry: OvisSurfaceEntry | undefined;
  let rawInputJson: string | undefined;
  let url: string | undefined;
  let token: string | undefined;
  let tokenEnv: string | undefined;
  let deviceToken: string | undefined;
  let deviceTokenEnv: string | undefined;
  let readOnly = false;
  let readOnlySetting: boolean | undefined;
  let toolFlagsOnly = false;
  const toolOverrides: Array<{ readonly key: string; readonly value: unknown; readonly isArray: boolean }> = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!toolFlagsOnly && arg === "--") {
      toolFlagsOnly = true;
      continue;
    }
    if (!toolFlagsOnly && !arg.startsWith("-")) {
      if (toolName === undefined) {
        toolName = arg;
        entry = getSurfaceEntry(toolName);
        continue;
      }
      throw new OvisError({
        kind: "usage",
        code: "unexpected_argument",
        message: `Unexpected positional argument "${arg}". Pass tool inputs via --input '<json>' or --key value.`,
      });
    }
    if (!toolFlagsOnly) {
      const { name, inlineValue } = splitFlagToken(arg);
      if (name === "--input") {
        const res = readFlagValue(args, i, "--input", inlineValue);
        rawInputJson = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--url") {
        const res = readFlagValue(args, i, "--url", inlineValue);
        url = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--token") {
        const res = readFlagValue(args, i, "--token", inlineValue);
        token = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--token-env") {
        const res = readFlagValue(args, i, "--token-env", inlineValue);
        tokenEnv = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--device-token") {
        const res = readFlagValue(args, i, "--device-token", inlineValue);
        deviceToken = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--device-token-env") {
        const res = readFlagValue(args, i, "--device-token-env", inlineValue);
        deviceTokenEnv = res.value;
        i = res.nextIndex;
        continue;
      }
      if (name === "--read-only") {
        const nextVal = inlineValue !== undefined ? parseBooleanLiteral(inlineValue, "read-only") : true;
        if (readOnlySetting !== undefined && readOnlySetting !== nextVal) {
          throw new OvisError({
            kind: "usage",
            code: "conflicting_read_only",
            message: "Conflicting read-only flags: --read-only is monotonic and cannot be combined with --read-only=false or --no-read-only.",
          });
        }
        readOnlySetting = nextVal;
        readOnly = nextVal;
        continue;
      }
      if (name === "--no-read-only") {
        if (inlineValue !== undefined) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: "--no-read-only does not take a value.",
          });
        }
        if (readOnlySetting === true) {
          throw new OvisError({
            kind: "usage",
            code: "conflicting_read_only",
            message: "Conflicting read-only flags: --read-only cannot be disabled by --no-read-only.",
          });
        }
        readOnlySetting = false;
        readOnly = false;
        continue;
      }
    }

    if (toolName === undefined) {
      throw new OvisError({
        kind: "usage",
        code: "unknown_option",
        message: `Unknown flag "${arg}" before <toolName>.`,
        hint: "Pass <toolName> before tool-specific --key flags (e.g. `ovis sdk call terminals.read --paneId w1:p1`).",
      });
    }

    if (!arg.startsWith("--") || arg.length <= 2) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: `Unexpected argument "${arg}". Tool arguments must be passed as --key value or --key=value.`,
      });
    }

    const { name, inlineValue } = splitFlagToken(arg);
    const rawKey = name.slice(2);

    // Handle `--no-<boolFlag>` negation when schema defines a boolean property.
    if (inlineValue === undefined && rawKey.startsWith("no-") && rawKey.length > 3) {
      const candidate = resolvePropertyKey(rawKey.slice(3), entry);
      const props = entry?.inputSchema.properties;
      const schema = props !== undefined && Object.hasOwn(props, candidate) ? props[candidate] : undefined;
      if (schema?.["type"] === "boolean") {
        toolOverrides.push({ key: candidate, value: false, isArray: false });
        continue;
      }
    }

    const key = resolvePropertyKey(rawKey, entry);
    const props = entry?.inputSchema.properties;
    const schema = props !== undefined && Object.hasOwn(props, key) ? props[key] : undefined;
    const schemaType = typeof schema?.["type"] === "string" ? schema["type"] : undefined;

    if (schemaType === "boolean") {
      if (inlineValue !== undefined) {
        toolOverrides.push({ key, value: parseBooleanLiteral(inlineValue, key), isArray: false });
      } else {
        const next = args[i + 1];
        if (next === "true" || next === "false") {
          toolOverrides.push({ key, value: next === "true", isArray: false });
          i++;
        } else {
          toolOverrides.push({ key, value: true, isArray: false });
        }
      }
      continue;
    }

    const { value, nextIndex } = readFlagValue(args, i, name, inlineValue);
    i = nextIndex;
    const coerced = coerceFlagValue(value, key, schema);
    toolOverrides.push({ key, value: coerced, isArray: schemaType === "array" });
  }

  if (toolName === undefined) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: "ovis sdk call requires <toolName>.",
      hint: "Run `ovis sdk list` to see available tool names.",
    });
  }

  const input: Record<string, unknown> =
    rawInputJson !== undefined
      ? parseJsonObjectFlag(rawInputJson, "--input")
      : (Object.create(null) as Record<string, unknown>);
  for (const override of toolOverrides) {
    const existing = Object.hasOwn(input, override.key) ? input[override.key] : undefined;
    const nextValue =
      override.isArray && Array.isArray(existing) && Array.isArray(override.value)
        ? [...existing, ...(override.value as unknown[])]
        : override.value;
    Object.defineProperty(input, override.key, {
      value: nextValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  const connectionFlags: ConnectionFlagInput = {
    ...(url !== undefined ? { url } : {}),
    ...(token !== undefined ? { token } : {}),
    ...(tokenEnv !== undefined ? { tokenEnv } : {}),
    ...(deviceToken !== undefined ? { deviceToken } : {}),
    ...(deviceTokenEnv !== undefined ? { deviceTokenEnv } : {}),
  };

  return { toolName, input, connectionFlags, readOnly };
}

function handleInspect(command: "list" | "describe", args: readonly string[], stdout: (text: string) => void): number {
  const list = command === "list";
  // Visit tokens in order so an earlier error wins over --help and vice versa.
  const { values, tokens } = parseArgs({ args, strict: false, allowPositionals: true, tokens: true });
  let toolName: string | undefined;
  for (const token of tokens) {
    const arg = args[token.index]!;
    if (arg === "-h" || arg === "--help") {
      stdout(sdkHelp(command));
      return 0;
    }
    if (token.kind === "option" && token.value === undefined && (token.name === "json" || (list && token.name === "read-only"))) continue;
    if (list || token.kind !== "positional" || arg.startsWith("-")) {
      throw new OvisError({
        kind: "usage",
        code: "unknown_option",
        message: `Unknown flag "${arg}" for ovis sdk ${command}.`,
        hint: list ? "Supported flags: --read-only, --json." : "Supported flags: --json.",
      });
    }
    if (toolName !== undefined) {
      throw new OvisError({
        kind: "usage",
        code: "unexpected_argument",
        message: `Unexpected argument "${arg}" for ovis sdk describe.`,
      });
    }
    toolName = arg;
  }

  if (list) {
    const entries = filterSurfaceEntries({ readOnly: values["read-only"] === true });
    stdout(values["json"] ? `${JSON.stringify(entries, null, 2)}\n` : formatListTable(entries));
    return 0;
  }
  if (toolName === undefined) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: "ovis sdk describe requires <toolName>.",
      hint: "Run `ovis sdk list` to see available tool names.",
    });
  }

  const entry = getSurfaceEntry(toolName);
  if (entry === undefined) {
    throw new OvisError({
      kind: "not_found",
      code: "unknown_tool",
      message: `Unknown Ovis SDK tool "${toolName}".`,
      hint: "Run `ovis sdk list` to see available tool names.",
      details: { toolName },
    });
  }

  stdout(values["json"] ? `${JSON.stringify(entry, null, 2)}\n` : formatDescribeText(entry));
  return 0;
}

async function handleCall(args: readonly string[], deps: SdkCommandDeps, stdout: (text: string) => void): Promise<number> {
  if (args.length === 0 || args[0] === "-h" || args[0] === "--help") {
    stdout(sdkHelp("call"));
    return 0;
  }
  const hasHelpBeforeDelimiter = (() => {
    for (const arg of args) {
      if (arg === "--") return false;
      if (arg === "-h" || arg === "--help") return true;
    }
    return false;
  })();
  if (hasHelpBeforeDelimiter) {
    stdout(sdkHelp("call"));
    return 0;
  }

  const parsed = parseCallArgs(args);
  const client = await commandClient(parsed.connectionFlags, deps, parsed.readOnly, { name: "ovis-sdk", tool: parsed.toolName });
  try {
    const surface = createSurface(client, { readOnly: parsed.readOnly });
    const result = await surface.call(parsed.toolName, parsed.input, deps.signal);
    stdout(`${JSON.stringify(result === undefined ? null : result, null, 2)}\n`);
    return 0;
  } finally {
    await client.close();
  }
}

/** Executes `ovis sdk <subcommand> [args...]` and returns the process exit code. */
export async function runSdkCommand(
  argv: readonly string[],
  deps: SdkCommandDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const stderr = deps.stderr ?? ((text: string) => { process.stderr.write(text); });

  const [subcommand, ...rest] = argv;
  if (subcommand === undefined || subcommand === "-h" || subcommand === "--help") {
    stdout(sdkHelp());
    return 0;
  }
  if (subcommand === "help") {
    stdout(sdkHelp(rest[0]));
    return 0;
  }

  try {
    switch (subcommand) {
      case "guide": {
        if (rest.length === 0 || rest[0] === "--help" || rest[0] === "-h") {
          stdout(sdkHelp("guide"));
          return 0;
        }
        const content = rest.length === 1 ? guides.get(rest[0]!) : undefined;
        if (!content) throw new OvisError({ kind: "usage", code: "unknown_guide", message: sdkHelp("guide") });
        stdout(content);
        return 0;
      }
      case "list":
      case "describe":
        return handleInspect(subcommand, rest, stdout);
      case "call":
        return await handleCall(rest, deps, stdout);
      default:
        throw new OvisError({
          kind: "usage",
          code: "unknown_command",
          message: `Unknown ovis sdk command "${subcommand}".`,
          hint: "Valid commands: list, guide, describe, call. Run `ovis sdk --help` for usage.",
          details: { subcommand },
        });
    }
  } catch (error) {
    return writeError(stderr, error);
  }
}

if (import.meta.main) {
  const code = await runSdkCommand(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}

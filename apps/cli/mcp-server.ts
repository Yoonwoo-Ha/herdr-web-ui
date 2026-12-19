/**
 * `ovis mcp` server: JSON-RPC 2.0 Model Context Protocol server over `@ovis/sdk`'s `OVIS_SDK_SURFACE`.
 * Supports `--stdio` (default) and loopback-only `--http` with mandatory env-backed Bearer auth
 * and strict loopback `Origin` enforcement. Never spawns host processes.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { parseArgs } from "node:util";
import {
  createSurface,
  type SurfaceFilter,
  OvisError,
  isSurfaceEntryReadOnly,
  toOvisError,
  toSafeErrorPayload,
  type JsonSchemaObject,
  type OvisCaller,
  type OvisClient,
  type OvisSurfaceClient,
  type OvisSurfaceEntry,
} from "../../packages/sdk/index.ts";
import { commandClient, DEFAULT_OVIS_URL, resolveOvisConnection, type CliEnv, type ConnectionFlagInput, type SdkCommandDeps } from "./sdk-cmd.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_SERVER_NAME = "ovis-mcp";
export const MCP_SERVER_VERSION = "0.1.0";
export const LOOPBACK_HOST = "127.0.0.1";
export const MAX_MCP_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_HTTP_BODY_BYTES = MAX_MCP_FRAME_BYTES;

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchemaObject;
  readonly annotations: McpToolAnnotations;
}

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcSuccessResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly result: unknown;
}

export interface JsonRpcErrorResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export interface McpHandler {
  readonly tools: readonly McpToolDefinition[];
  readonly readOnly: boolean;
  handleMessage(raw: unknown, signal?: AbortSignal): Promise<JsonRpcResponse | null>;
  handleRawJson(text: string, signal?: AbortSignal): Promise<JsonRpcResponse | null>;
}

export interface McpHandlerOptions extends SurfaceFilter {
  readonly client: OvisSurfaceClient;
  readonly serverVersion?: string;
  /** told the MCP client's name and each tool call, so the client's requests name them (mcpCaller) */
  readonly caller?: McpCaller;
}

/**
 * Who `ovis mcp` says it is to the host it drives, for the host's remote action log (docs/remote-audit.md):
 * `mcp:<the client's name from initialize>`, and the tool a request runs for.
 */
export interface McpCaller {
  readonly current: () => OvisCaller;
  named(name: unknown): void;
  during<T>(tool: string, call: () => Promise<T>): Promise<T>;
}

export function mcpCaller(): McpCaller {
  let client = "unknown";
  const tool = new AsyncLocalStorage<string>();
  return {
    current: () => ({ name: `mcp:${client}`, tool: tool.getStore() }),
    named(name) {
      // "Visual Studio Code" is sent as Visual-Studio-Code: the host keeps only a plain name
      const plain = typeof name === "string" ? name.trim().replace(/\s+/g, "-") : "";
      if (/^[A-Za-z0-9._@+-]{1,48}$/.test(plain)) client = plain;
    },
    during: (name, call) => tool.run(name, call),
  };
}

export interface McpHttpServerOptions {
  readonly port: number;
  readonly host?: string;
  readonly token: string;
  readonly maxBodyBytes?: number;
  readonly onClose?: () => Promise<void> | void;
}

export interface McpHttpServer {
  readonly url: string;
  readonly port: number;
  readonly host: string;
  close(): Promise<void>;
}

export interface McpStdioOptions {
  readonly input?: AsyncIterable<Uint8Array | string>;
  readonly output?: (line: string) => void;
  readonly signal?: AbortSignal;
  readonly maxFrameBytes?: number;
  readonly onClose?: () => Promise<void> | void;
}

export interface McpStdioHandle {
  readonly done: Promise<void>;
  close(): Promise<void>;
}

export interface ParsedMcpArgs {
  readonly mode: "stdio" | "http";
  readonly host: string;
  readonly port?: number;
  readonly httpToken?: string;
  readonly connection: {
    readonly url: string;
    readonly token?: string;
    readonly deviceToken?: string;
  };
  /** the flags `connection` was resolved from, for runMcpCommand to resolve again for its own Ovis (commandClient) */
  readonly connectionFlags: ConnectionFlagInput;
  readonly filter: SurfaceFilter;
}

export interface McpCommandDeps extends SdkCommandDeps {
  readonly stdin?: AsyncIterable<Uint8Array | string>;
  readonly onHttpReady?: (server: McpHttpServer) => void;
}

export function mcpHelp(): string {
  return [
    "Usage: ovis mcp [--stdio | --http --port <n> --token-env <ENV>] [options]",
    "       ovis mcp --codex-statusline",
    "",
    "Run a JSON-RPC 2.0 Model Context Protocol (MCP) server backed by @ovis/sdk.",
    "",
    "  --codex-statusline            Serve only the Ovis Chat marker for Codex /statusline over stdio.",
    "                                No Ovis connection or SDK tools. Only --stdio may accompany it.",
    "",
    "Transport:",
    "  --stdio                       Serve MCP over newline-delimited stdin/stdout (default)",
    "  --http                        Serve MCP over loopback HTTP (127.0.0.1 only)",
    "  --port <n>                    TCP port for --http (0..65535; required with --http)",
    "  --host <addr>                 Bind host for --http (must be 127.0.0.1)",
    "  --token-env <ENV>             Env var holding Bearer auth token (required with --http)",
    "",
    "Ovis Target:",
    `  --url <ovis-url>              Target Ovis host URL (default: $OVIS_URL, else the Ovis the ovis command belongs to, else ${DEFAULT_OVIS_URL})`,
    "  --ovis-token-env <ENV>        Env var holding Ovis host Bearer token (default: $OVIS_TOKEN)",
    "  --ovis-device-token-env <ENV> Env var holding Ovis host Device token (default: $OVIS_DEVICE_TOKEN)",
    "",
    "Tool Filtering:",
    "  --read-only                   List and allow only passive reads",
    "  --only <csv>                  Allow only matching tools or prefixes (e.g. sessions.*,terminals.read)",
    "                                Name sessions.prompt, sessions.answer, sessions.spawn, tasks.assign, tasks.artifact,",
    "                                tasks.background, tasks.interrupt, tasks.release, machines.exec and each jobs tool explicitly",
    "  --exclude <csv>               Exclude matching tools or prefixes (e.g. workspaces.*,files.upload_image)",
    "",
    "Other:",
    "  -h, --help                    Show this help",
    "",
  ].join("\n");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toMcpToolDefinition(entry: OvisSurfaceEntry): McpToolDefinition {
  const isRead = isSurfaceEntryReadOnly(entry);
  return {
    name: entry.name,
    description: entry.description,
    inputSchema: entry.inputSchema,
    annotations: {
      readOnlyHint: isRead,
      destructiveHint: entry.access === "write",
      idempotentHint: isRead,
      openWorldHint: false,
    },
  };
}

/** Strict loopback bind check: `--http` only ever binds `127.0.0.1`. */
export function isAllowedLoopbackHost(host: string): boolean {
  return host === LOOPBACK_HOST;
}

/** Returns true iff `origin` is a valid HTTP(S) loopback origin (`127.0.0.1`, `localhost`, or `[::1]`). */
export function isLoopbackOrigin(origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  const host = parsed.hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
}

function isLoopbackHostHeader(hostHeader: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(`http://${hostHeader}`);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
}

/** Constant-time verification of `Authorization: Bearer <token>` without leaking token length or content. */
export function timingSafeBearerMatch(
  authHeader: string | null,
  expectedToken: string,
  hmacKey: Uint8Array = randomBytes(32),
): boolean {
  if (authHeader === null || expectedToken.length === 0) return false;
  const space = authHeader.indexOf(" ");
  if (space <= 0) return false;
  const scheme = authHeader.slice(0, space);
  if (scheme.toLowerCase() !== "bearer") return false;
  const presented = authHeader.slice(space + 1);
  if (presented.length === 0) return false;

  const actualDigest = createHmac("sha256", hmacKey).update(presented, "utf8").digest();
  const expectedDigest = createHmac("sha256", hmacKey).update(expectedToken, "utf8").digest();
  return timingSafeEqual(actualDigest, expectedDigest);
}

function rpcSuccess(id: JsonRpcId, result: unknown): JsonRpcSuccessResponse {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcErrorResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function mcpToolErrorResult(error: OvisError): {
  readonly isError: true;
  readonly content: readonly [{ readonly type: "text"; readonly text: string }];
} {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: toSafeErrorPayload(error) }, null, 2) }],
  };
}

function isValidRpcId(id: unknown): id is JsonRpcId {
  return id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

/** Creates a transport-independent JSON-RPC 2.0 MCP handler driven strictly by `OVIS_SDK_SURFACE`. */
export function createMcpHandler({ caller, ...options }: McpHandlerOptions): McpHandler {
  const readOnly = options.readOnly === true;
  // Existing wildcard grants must not gain the ability to answer approvals or run programs on a PC.
  const named = new Set(options.only?.map(pattern => pattern.trim()));
  const implicit = [
    "sessions.prompt", "sessions.answer", "sessions.spawn", "tasks.assign", "tasks.artifact", "tasks.background", "tasks.interrupt", "tasks.release",
    "machines.exec", "jobs.start", "jobs.list", "jobs.read", "jobs.wait", "jobs.cancel",
  ].filter(name => !named.has(name));
  const surface = createSurface(options.client, { ...options, exclude: [...(options.exclude ?? []), ...implicit] });
  return rpcHandler({ kind: "sdk", surface, readOnly, serverVersion: options.serverVersion ?? MCP_SERVER_VERSION, caller });
}

type Provider =
  | { kind: "sdk"; surface: ReturnType<typeof createSurface>; readOnly: boolean; serverVersion: string; caller: McpCaller | undefined }
  | { kind: "codex-statusline"; footer: typeof import("./codex-statusline.ts") };

function rpcHandler(provider: Provider): McpHandler {
  const statusline = provider.kind === "codex-statusline";
  const tools = statusline ? [provider.footer.codexStatuslineTool] : provider.surface.entries.map(toMcpToolDefinition);

  const handleMessage = async (raw: unknown, signal?: AbortSignal): Promise<JsonRpcResponse | null> => {
    if (!isPlainObject(raw)) {
      return rpcError(null, -32600, "Invalid Request: expected a JSON object.");
    }
    const hasId = Object.hasOwn(raw, "id") && raw["id"] !== undefined;
    const rawId = raw["id"];
    if (hasId && !isValidRpcId(rawId)) {
      return rpcError(null, -32600, "Invalid Request: id must be a string, finite number, or null.");
    }
    const id: JsonRpcId | undefined = hasId ? (rawId as JsonRpcId) : undefined;

    if (raw["jsonrpc"] !== "2.0" || typeof raw["method"] !== "string" || raw["method"].length === 0) {
      return id === undefined
        ? null
        : rpcError(id, -32600, "Invalid Request: jsonrpc must be \"2.0\" and method must be a non-empty string.");
    }

    const method = raw["method"];
    const params = raw["params"];

    // Notifications produce no response frame.
    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return id === undefined ? null : rpcSuccess(id, {});
    }
    if (id === undefined) {
      return null;
    }

    switch (method) {
      case "initialize": {
        if (provider.kind === "sdk" && isPlainObject(params) && isPlainObject(params["clientInfo"])) provider.caller?.named(params["clientInfo"]["name"]);
        const clientVersion =
          isPlainObject(params) && typeof params["protocolVersion"] === "string" && params["protocolVersion"].length > 0
            ? params["protocolVersion"]
            : MCP_PROTOCOL_VERSION;
        return rpcSuccess(id, {
          protocolVersion: clientVersion,
          capabilities: {
            tools: { listChanged: false },
            ...(statusline && { resources: {} }),
          },
          serverInfo: {
            name: statusline ? "ovis-codex-statusline" : MCP_SERVER_NAME,
            version: statusline ? MCP_SERVER_VERSION : provider.serverVersion,
          },
        });
      }

      case "ping":
        return rpcSuccess(id, {});

      case "tools/list":
        return rpcSuccess(id, { tools });

      case "resources/list":
        if (statusline) return rpcSuccess(id, { resources: [provider.footer.codexStatuslineResource] });
        break;

      case "resources/templates/list":
        if (statusline) return rpcSuccess(id, { resourceTemplates: [] });
        break;

      case "resources/read": {
        if (!statusline) break;
        const { codexStatuslineResource, codexStatuslineTree } = provider.footer;
        if (!isPlainObject(params) || params["uri"] !== codexStatuslineResource.uri) {
          return rpcError(id, -32602, "Expected the Codex status line resource URI.");
        }
        const { uri, mimeType } = codexStatuslineResource;
        const text = JSON.stringify(codexStatuslineTree(params["_meta"]));
        return rpcSuccess(id, { contents: [{ uri, mimeType, text }] });
      }

      case "tools/call": {
        if (statusline) break;
        if (!isPlainObject(params)) {
          return rpcError(id, -32602, "Invalid params: tools/call expects a params object.");
        }
        const toolName = params["name"];
        if (typeof toolName !== "string" || toolName.length === 0) {
          return rpcError(id, -32602, "Invalid params: tools/call requires a non-empty \"name\" string.");
        }
        const toolArgs = params["arguments"];
        if (toolArgs !== undefined && !isPlainObject(toolArgs)) {
          return rpcError(id, -32602, "Invalid params: tools/call \"arguments\" must be a JSON object.");
        }

        try {
          const call = () => provider.surface.call(toolName, toolArgs ?? {}, signal);
          const result = await (provider.caller === undefined ? call() : provider.caller.during(toolName, call));
          return rpcSuccess(id, {
            content: [{ type: "text", text: JSON.stringify(result === undefined ? null : result) }],
          });
        } catch (error) {
          return rpcSuccess(id, mcpToolErrorResult(toOvisError(error)));
        }
      }
    }
    return rpcError(id, -32601, statusline ? "Method not found." : `Method not found: ${method}`);
  };

  const handleRawJson = async (text: string, signal?: AbortSignal): Promise<JsonRpcResponse | null> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return rpcError(null, -32700, "Parse error: invalid JSON.");
    }
    return handleMessage(parsed, signal);
  };

  return {
    tools,
    readOnly: statusline || provider.readOnly,
    handleMessage,
    handleRawJson,
  };
}

function concatByteChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/** Serves newline-delimited JSON-RPC 2.0 MCP frames over stdin/stdout (or injectable async stream). */
export function serveMcpStdio(handler: McpHandler, options: McpStdioOptions = {}): McpStdioHandle {
  const input: AsyncIterable<Uint8Array | string> = options.input ?? process.stdin;
  const output = options.output ?? ((line: string) => { process.stdout.write(line); });
  const maxFrameBytes = options.maxFrameBytes ?? MAX_MCP_FRAME_BYTES;
  const abortController = new AbortController();
  const signal = options.signal !== undefined ? AbortSignal.any([options.signal, abortController.signal]) : abortController.signal;

  let closed = false;
  let cleanupPromise: Promise<void> | undefined;
  let iterator: AsyncIterator<Uint8Array | string> | undefined;

  const finalize = async (): Promise<void> => {
    if (cleanupPromise !== undefined) return cleanupPromise;
    cleanupPromise = (async () => {
      closed = true;
      abortController.abort();
      if (iterator?.return !== undefined) {
        try {
          await iterator.return();
        } catch {
          // Stream may already be closed.
        }
      }
      await options.onClose?.();
    })();
    return cleanupPromise;
  };

  const done = (async () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const lineChunks: Uint8Array[] = [];
    let lineBytes = 0;
    let overflowed = false;
    iterator = input[Symbol.asyncIterator]();

    const processLineBytes = async (rawBytes: Uint8Array): Promise<void> => {
      const trimmedLen = rawBytes.byteLength > 0 && rawBytes[rawBytes.byteLength - 1] === 0x0d
        ? rawBytes.byteLength - 1
        : rawBytes.byteLength;
      const line = decoder.decode(trimmedLen === rawBytes.byteLength ? rawBytes : rawBytes.subarray(0, trimmedLen));
      if (line.trim().length === 0) return;
      const response = await handler.handleRawJson(line, signal);
      if (response !== null && !closed) {
        output(`${JSON.stringify(response)}\n`);
      }
    };

    const failOverflow = (): void => {
      overflowed = true;
      lineChunks.length = 0;
      lineBytes = 0;
      if (!closed) {
        output(`${JSON.stringify(rpcError(null, -32600, `Request frame exceeds maximum size of ${maxFrameBytes} bytes.`))}\n`);
      }
    };

    try {
      while (!closed && !signal.aborted && !overflowed) {
        const step = await iterator.next();
        if (step.done) break;
        const chunkBytes = typeof step.value === "string" ? encoder.encode(step.value) : step.value;
        let offset = 0;

        while (offset < chunkBytes.byteLength && !closed && !signal.aborted && !overflowed) {
          const newlineIndex = chunkBytes.indexOf(0x0a, offset);
          if (newlineIndex >= 0) {
            const segmentLen = newlineIndex - offset;
            if (lineBytes + segmentLen > maxFrameBytes) {
              failOverflow();
              break;
            }
            const segment = chunkBytes.subarray(offset, newlineIndex);
            const fullLine = lineChunks.length === 0
              ? segment
              : concatByteChunks([...lineChunks, segment], lineBytes + segmentLen);
            lineChunks.length = 0;
            lineBytes = 0;
            offset = newlineIndex + 1;
            await processLineBytes(fullLine);
          } else {
            const segmentLen = chunkBytes.byteLength - offset;
            if (lineBytes + segmentLen > maxFrameBytes) {
              failOverflow();
              break;
            }
            // Copy subarray so backing chunk memory is not retained across frames if caller reuses buffers.
            const segment = offset === 0 ? chunkBytes : chunkBytes.subarray(offset);
            lineChunks.push(segment);
            lineBytes += segmentLen;
            offset = chunkBytes.byteLength;
          }
        }
      }
      if (!closed && !signal.aborted && !overflowed && lineBytes > 0) {
        const trailing = concatByteChunks(lineChunks, lineBytes);
        lineChunks.length = 0;
        lineBytes = 0;
        await processLineBytes(trailing);
      }
    } catch (error) {
      if (!closed || !(error instanceof Error) || !("code" in error) || error.code !== "ERR_STREAM_PREMATURE_CLOSE") throw error;
    } finally {
      await finalize();
    }
  })();

  return {
    done,
    close: finalize,
  };
}

function jsonResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

async function readBoundedRequestBody(request: Request, maxBytes: number): Promise<Uint8Array | "too_large"> {
  if (request.body === null) {
    return new Uint8Array(0);
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      const chunk = step.value;
      total += chunk.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancellation failure
        }
        return "too_large";
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return concatByteChunks(chunks, total);
}

/**
 * Starts a loopback-only HTTP MCP server enforcing:
 * - strictly `127.0.0.1` bind host
 * - non-empty Bearer token verified in constant time (`401`)
 * - strict loopback `Origin` and `Host` validation (`403`)
 * - incremental request body byte limit (even without Content-Length)
 * - clean idempotent `close()` with zero leaked handles
 */
export function startMcpHttpServer(handler: McpHandler, options: McpHttpServerOptions): McpHttpServer {
  const host = options.host ?? LOOPBACK_HOST;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_HTTP_BODY_BYTES;
  if (!isAllowedLoopbackHost(host)) {
    throw new OvisError({
      kind: "usage",
      code: "non_loopback_host",
      message: `Refusing to bind MCP HTTP server to non-loopback host "${host}". Only "${LOOPBACK_HOST}" is allowed.`,
      hint: `Omit --host or pass --host ${LOOPBACK_HOST}.`,
      details: { host },
    });
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_port",
      message: `Invalid MCP HTTP port: ${options.port}. Expected an integer between 0 and 65535.`,
    });
  }
  if (options.token.trim().length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "missing_token_env",
      message: "MCP HTTP server requires a non-empty Bearer token.",
    });
  }

  const hmacKey = randomBytes(32);
  const shutdownController = new AbortController();

  const server = Bun.serve({
    hostname: LOOPBACK_HOST,
    port: options.port,
    async fetch(request: Request): Promise<Response> {
      const origin = request.headers.get("origin");
      if (origin !== null && !isLoopbackOrigin(origin)) {
        return jsonResponse(403, {
          error: {
            kind: "forbidden",
            code: "non_loopback_origin",
            message: "Cross-origin requests from non-loopback origins are forbidden.",
          },
        });
      }

      const hostHeader = request.headers.get("host");
      if (hostHeader !== null && !isLoopbackHostHeader(hostHeader)) {
        return jsonResponse(403, {
          error: {
            kind: "forbidden",
            code: "non_loopback_host",
            message: "Requests targeting non-loopback Host headers are forbidden.",
          },
        });
      }

      if (!timingSafeBearerMatch(request.headers.get("authorization"), options.token, hmacKey)) {
        return jsonResponse(
          401,
          {
            error: {
              kind: "unauthorized",
              code: "unauthorized",
              message: "Missing or invalid Bearer token.",
            },
          },
          { "www-authenticate": 'Bearer realm="ovis-mcp"' },
        );
      }

      const url = new URL(request.url);
      if (url.pathname !== "/" && url.pathname !== "/mcp") {
        return jsonResponse(404, {
          error: {
            kind: "not_found",
            code: "not_found",
            message: `Unknown MCP endpoint "${url.pathname}". Use POST / or POST /mcp.`,
          },
        });
      }

      if (request.method !== "POST") {
        return jsonResponse(
          405,
          {
            error: {
              kind: "usage",
              code: "method_not_allowed",
              message: `Method ${request.method} is not allowed. Use POST.`,
            },
          },
          { allow: "POST" },
        );
      }

      const contentLength = request.headers.get("content-length");
      if (contentLength !== null) {
        const declared = Number(contentLength);
        if (Number.isFinite(declared) && declared > maxBodyBytes) {
          return jsonResponse(413, {
            error: {
              kind: "usage",
              code: "payload_too_large",
              message: `Request body exceeds ${maxBodyBytes} bytes.`,
            },
          });
        }
      }

      const bodyBytes = await readBoundedRequestBody(request, maxBodyBytes);
      if (bodyBytes === "too_large") {
        return jsonResponse(413, {
          error: {
            kind: "usage",
            code: "payload_too_large",
            message: `Request body exceeds ${maxBodyBytes} bytes.`,
          },
        });
      }

      const text = new TextDecoder().decode(bodyBytes);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return jsonResponse(400, rpcError(null, -32700, "Parse error: invalid JSON."));
      }

      const requestSignal = AbortSignal.any([request.signal, shutdownController.signal]);
      const response = await handler.handleMessage(parsed, requestSignal);
      if (response === null) {
        return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
      }
      return jsonResponse(200, response);
    },
  });

  let closePromise: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      shutdownController.abort();
      await server.stop(true);
      await options.onClose?.();
    })();
    return closePromise;
  };

  const boundPort = server.port ?? options.port;
  return {
    url: `http://${LOOPBACK_HOST}:${boundPort}/mcp`,
    port: boundPort,
    host: LOOPBACK_HOST,
    close,
  };
}

function isMcpFlagToken(token: string): boolean {
  return token === "--" || token === "-h" || token.startsWith("--");
}

/** The flags of `ovis mcp`: a string flag takes `--flag value` or `--flag=value`, a boolean one no value. */
const MCP_FLAGS = {
  stdio: { type: "boolean" },
  http: { type: "boolean" },
  host: { type: "string" },
  port: { type: "string" },
  "token-env": { type: "string" },
  url: { type: "string" },
  "ovis-token-env": { type: "string" },
  "ovis-device-token-env": { type: "string" },
  "read-only": { type: "boolean" },
  "no-read-only": { type: "boolean" },
  only: { type: "string" },
  exclude: { type: "string" },
} as const;

/**
 * The value parseArgs took for a string flag: the word after it, or its `=value`. A following word that is itself a flag
 * is refused rather than swallowed (`--exclude --read-only` must not drop --read-only); `=` passes a flag-shaped value.
 */
function mcpFlagValue(flag: string, value: string | undefined, inlineValue: boolean | undefined): string {
  if (value === undefined) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: `Flag ${flag} requires a value.`,
    });
  }
  if (inlineValue !== true && isMcpFlagToken(value)) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: `Flag ${flag} requires a value (got option "${value}"). Use ${flag}=${value} for a literal flag-shaped value.`,
    });
  }
  return value;
}

function mcpNoValue(flag: string, value: string | undefined): void {
  if (value !== undefined) {
    throw new OvisError({ kind: "usage", code: "invalid_arguments", message: `${flag} does not take a value.` });
  }
}

function splitCsvPatterns(raw: string, flag: string): string[] {
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${flag} requires at least one non-empty tool name or prefix pattern.`,
    });
  }
  return parts;
}

/** Parses and validates `ovis mcp` CLI flags and security invariants. */
export function parseMcpArgs(argv: readonly string[], env: CliEnv = process.env): ParsedMcpArgs {
  let stdio = false;
  let http = false;
  let host: string | undefined;
  let portRaw: string | undefined;
  let tokenEnv: string | undefined;
  let url: string | undefined;
  let ovisTokenEnv: string | undefined;
  let ovisDeviceTokenEnv: string | undefined;
  let readOnly = false;
  let readOnlySetting: boolean | undefined;
  const only: string[] = [];
  const exclude: string[] = [];

  // Visit tokens in order so the first bad word is the one reported; a short flag, a word or `--` is unknown.
  const { tokens } = parseArgs({ args: [...argv], options: MCP_FLAGS, strict: false, allowPositionals: true, tokens: true });
  for (const token of tokens) {
    const known = token.kind === "option" && Object.hasOwn(MCP_FLAGS, token.name) && token.rawName === `--${token.name}`;
    const name = known ? token.rawName : "";
    const value = token.kind === "option" ? token.value : undefined;
    const inlineValue = token.kind === "option" ? token.inlineValue : undefined;

    switch (name) {
      case "--stdio":
        mcpNoValue(name, value);
        stdio = true;
        break;
      case "--http":
        mcpNoValue(name, value);
        http = true;
        break;
      case "--host":
        host = mcpFlagValue(name, value, inlineValue);
        break;
      case "--port":
        portRaw = mcpFlagValue(name, value, inlineValue);
        break;
      case "--token-env":
        tokenEnv = mcpFlagValue(name, value, inlineValue);
        break;
      case "--url":
        url = mcpFlagValue(name, value, inlineValue);
        break;
      case "--ovis-token-env":
        ovisTokenEnv = mcpFlagValue(name, value, inlineValue);
        break;
      case "--ovis-device-token-env":
        ovisDeviceTokenEnv = mcpFlagValue(name, value, inlineValue);
        break;
      case "--read-only": {
        if (value !== undefined) {
          if (value === "false" || value === "0") {
            if (readOnlySetting === true) {
              throw new OvisError({
                kind: "usage",
                code: "conflicting_read_only",
                message: "Conflicting read-only flags: --read-only is monotonic and cannot be disabled by --read-only=false.",
              });
            }
            readOnlySetting = false;
            readOnly = false;
            break;
          }
          if (value === "true" || value === "1") {
            if (readOnlySetting === false) {
              throw new OvisError({
                kind: "usage",
                code: "conflicting_read_only",
                message: "Conflicting read-only flags: --read-only cannot be combined with --read-only=false or --no-read-only.",
              });
            }
            readOnlySetting = true;
            readOnly = true;
            break;
          }
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `--read-only expects a boolean value or no value, got "${value}".`,
          });
        }
        if (readOnlySetting === false) {
          throw new OvisError({
            kind: "usage",
            code: "conflicting_read_only",
            message: "Conflicting read-only flags: --read-only cannot be combined with --read-only=false or --no-read-only.",
          });
        }
        readOnlySetting = true;
        readOnly = true;
        break;
      }
      case "--no-read-only": {
        mcpNoValue(name, value);
        if (readOnlySetting === true) {
          throw new OvisError({
            kind: "usage",
            code: "conflicting_read_only",
            message: "Conflicting read-only flags: --read-only cannot be disabled by --no-read-only.",
          });
        }
        readOnlySetting = false;
        readOnly = false;
        break;
      }
      case "--only":
        only.push(...splitCsvPatterns(mcpFlagValue(name, value, inlineValue), name));
        break;
      case "--exclude":
        exclude.push(...splitCsvPatterns(mcpFlagValue(name, value, inlineValue), name));
        break;
      default:
        throw new OvisError({
          kind: "usage",
          code: "unknown_option",
          message: `Unknown argument "${argv[token.index]}" for ovis mcp.`,
          hint: "Run `ovis mcp --help` for supported flags.",
        });
    }
  }

  if (stdio && http) {
    throw new OvisError({
      kind: "usage",
      code: "conflicting_transport",
      message: "Specify at most one of --stdio or --http.",
    });
  }

  const mode: "stdio" | "http" = http ? "http" : "stdio";
  const resolvedHost = host ?? LOOPBACK_HOST;
  let port: number | undefined;
  let httpToken: string | undefined;

  if (mode === "stdio") {
    if (portRaw !== undefined || host !== undefined || tokenEnv !== undefined) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_arguments",
        message: "--port, --host, and --token-env are only valid with --http.",
      });
    }
  } else {
    if (!isAllowedLoopbackHost(resolvedHost)) {
      throw new OvisError({
        kind: "usage",
        code: "non_loopback_host",
        message: `Refusing to bind MCP HTTP server to non-loopback host "${resolvedHost}". Only "${LOOPBACK_HOST}" is allowed.`,
        hint: `Omit --host or pass --host ${LOOPBACK_HOST}.`,
        details: { host: resolvedHost },
      });
    }
    if (portRaw === undefined) {
      throw new OvisError({
        kind: "usage",
        code: "missing_argument",
        message: "--http requires --port <n>.",
      });
    }
    const parsedPort = Number(portRaw);
    if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535 || portRaw.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "invalid_port",
        message: `Invalid --port value "${portRaw}". Expected an integer between 0 and 65535.`,
      });
    }
    port = parsedPort;

    if (tokenEnv === undefined || tokenEnv.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "missing_token_env",
        message: "--http requires --token-env <ENV> naming a non-empty environment variable.",
        hint: "Export an authentication secret and pass --token-env MY_MCP_TOKEN.",
      });
    }
    const secret = env[tokenEnv.trim()];
    if (secret === undefined || secret.trim().length === 0) {
      throw new OvisError({
        kind: "usage",
        code: "missing_token_env",
        message: `Environment variable "${tokenEnv.trim()}" referenced by --token-env is unset or empty.`,
        hint: `Set ${tokenEnv.trim()} to a non-empty secret token before starting --http mode.`,
        details: { envVar: tokenEnv.trim() },
      });
    }
    httpToken = secret;
  }

  const connectionFlags: ConnectionFlagInput = {
    ...(url !== undefined ? { url } : {}),
    ...(ovisTokenEnv !== undefined ? { tokenEnv: ovisTokenEnv } : {}),
    ...(ovisDeviceTokenEnv !== undefined ? { deviceTokenEnv: ovisDeviceTokenEnv } : {}),
  };
  const connection = resolveOvisConnection(connectionFlags, env);

  const filter: SurfaceFilter = {
    readOnly,
    ...(only.length > 0 ? { only } : {}),
    ...(exclude.length > 0 ? { exclude } : {}),
  };

  return {
    mode,
    host: resolvedHost,
    ...(port !== undefined ? { port } : {}),
    ...(httpToken !== undefined ? { httpToken } : {}),
    connection,
    connectionFlags,
    filter,
  };
}

async function runStdio(handler: McpHandler, options: McpStdioOptions): Promise<number> {
  const handle = serveMcpStdio(handler, options);
  const onSignal = (): void => {
    // Iterator return waits for an outstanding read when the parent keeps the pipe open.
    void handle.close();
    if (options.input === undefined) process.stdin.destroy();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    await handle.done;
    return 0;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await handle.close();
  }
}

/** Runs `ovis mcp ...` until EOF, signal (`SIGINT`/`SIGTERM`), or caller `AbortSignal`. */
export async function runMcpCommand(
  argv: readonly string[],
  deps: McpCommandDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
  const stderr = deps.stderr ?? ((text: string) => { process.stderr.write(text); });

  if (argv.includes("-h") || argv.includes("--help")) {
    stdout(mcpHelp());
    return 0;
  }

  const stdio = {
    ...(deps.stdin !== undefined ? { input: deps.stdin } : {}),
    output: stdout,
    ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
  };
  let parsed: ParsedMcpArgs;
  let client: OvisClient;
  const caller = mcpCaller();
  // parsing and building the client (a malformed URL among its errors) answer only through the safe output
  try {
    if (argv.includes("--codex-statusline")) {
      if (argv.length !== 1 && !(argv.length === 2 && argv.includes("--stdio"))) {
        throw new OvisError({ kind: "usage", code: "invalid_arguments", message: "Only --stdio may accompany --codex-statusline." });
      }
      // The CLI also loads this module for stop and status before packages are installed.
      const footer = await import("./codex-statusline.ts");
      return runStdio(rpcHandler({ kind: "codex-statusline", footer }), stdio);
    }
    parsed = parseMcpArgs(argv, deps.env);
    client = await commandClient(parsed.connectionFlags, deps, parsed.filter.readOnly, caller.current);
  } catch (error) {
    const ovisError = toOvisError(error);
    stderr(`${JSON.stringify({ error: toSafeErrorPayload(ovisError) }, null, 2)}\n`);
    return ovisError.kind === "usage" ? 2 : 1;
  }
  const handler = createMcpHandler({ client, ...parsed.filter, caller });

  if (parsed.mode === "stdio") {
    return runStdio(handler, { ...stdio, onClose: () => client.close() });
  }

  let httpServer: McpHttpServer;
  try {
    httpServer = startMcpHttpServer(handler, {
      host: parsed.host,
      port: parsed.port!,
      token: parsed.httpToken!,
      onClose: () => client.close(),
    });
  } catch (error) {
    await client.close();
    const ovisError = toOvisError(error);
    stderr(`${JSON.stringify({ error: toSafeErrorPayload(ovisError) }, null, 2)}\n`);
    return ovisError.kind === "usage" ? 2 : 1;
  }

  deps.onHttpReady?.(httpServer);
  stderr(`ovis mcp listening on ${httpServer.url} (loopback only)\n`);

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      process.off("SIGINT", finish);
      process.off("SIGTERM", finish);
      deps.signal?.removeEventListener("abort", finish);
      resolve();
    };
    if (deps.signal?.aborted) {
      finish();
      return;
    }
    process.on("SIGINT", finish);
    process.on("SIGTERM", finish);
    deps.signal?.addEventListener("abort", finish, { once: true });
  });

  await httpServer.close();
  return 0;
}

if (import.meta.main) {
  const code = await runMcpCommand(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}

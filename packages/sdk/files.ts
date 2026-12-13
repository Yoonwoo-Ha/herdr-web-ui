import { machinePath } from "../protocol/machines.ts";
import { attachment, filePath, searchPath } from "./resource-requests.ts";
import type { ConversationSearchResponse } from "../protocol/conversation-search.ts";
import type { EditableText, FileInfo } from "../protocol/files.ts";
import type {
  RepoBranchComparison,
  RepoDiffFileList,
  RepoDiffFilePatch,
  RepoDiffScope,
} from "../protocol/repo-diff.ts";
import { OvisError, assertKnownKeys } from "./errors.ts";
import { type OvisTransport, assertValidMachineId, requestJson, sendJson, transportFetch } from "./transport.ts";

export type { EditableText };

export const DEFAULT_MAX_FILE_READ_BYTES = 4 * 1024 * 1024;

export interface FileReadOptions {
  readonly path: string;
  readonly paneId?: string | undefined;
  readonly download?: boolean | undefined;
  readonly render?: boolean | undefined;
  readonly maxBytes?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface FileReadResult {
  readonly path: string;
  readonly contentType: string;
  readonly size: number;
  readonly bytes: Uint8Array;
  text(): string;
}

export interface FileStatOptions {
  readonly path: string;
  readonly paneId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface FileTextOptions {
  readonly paneId: string;
  readonly path: string;
  readonly signal?: AbortSignal | undefined;
}

export interface FileDiffListOptions {
  readonly paneId?: string | undefined;
  readonly directory?: string | undefined;
  readonly scope?: RepoDiffScope | undefined;
  readonly base?: string | undefined;
  readonly head?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface FileDiffPatchOptions extends FileDiffListOptions {
  readonly path: string;
  readonly oldPath?: string | undefined;
  readonly status?: string | undefined;
  readonly comparison?: RepoBranchComparison | undefined;
  readonly contextLines?: number | undefined;
}

export type FileDiffOptions = FileDiffListOptions | FileDiffPatchOptions;

export interface SearchConversationOptions {
  readonly paneId: string;
  readonly query: string;
  readonly before?: string | undefined;
  readonly historyId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface UploadImageOptions {
  readonly paneId: string;
  readonly contentType: string;
  readonly dataBase64?: string | undefined;
  readonly data?: Uint8Array | undefined;
  readonly name?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface UploadImageResult {
  readonly ok: true;
  readonly path: string;
}

export interface FilesApi {
  read(options: FileReadOptions): Promise<FileReadResult>;
  stat(options: FileStatOptions): Promise<FileInfo>;
  text(options: FileTextOptions): Promise<EditableText>;
  diff(options: FileDiffPatchOptions): Promise<RepoDiffFilePatch>;
  diff(options?: FileDiffListOptions): Promise<RepoDiffFileList>;
  diff(options?: FileDiffOptions): Promise<RepoDiffFileList | RepoDiffFilePatch>;
  searchConversation(options: SearchConversationOptions): Promise<ConversationSearchResponse>;
  uploadImage(options: UploadImageOptions): Promise<UploadImageResult>;
}

const READ_KEYS = ["path", "paneId", "download", "render", "maxBytes", "signal"] as const;
const STAT_KEYS = ["path", "paneId", "signal"] as const;
const TEXT_KEYS = ["paneId", "path", "signal"] as const;
const DIFF_KEYS = [
  "paneId",
  "directory",
  "scope",
  "base",
  "head",
  "path",
  "oldPath",
  "status",
  "comparison",
  "contextLines",
  "signal",
] as const;
const SEARCH_KEYS = ["paneId", "query", "before", "historyId", "signal"] as const;
const UPLOAD_KEYS = ["paneId", "contentType", "dataBase64", "data", "name", "signal"] as const;

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Portable Uint8Array -> base64 encoder with zero Node or Bun runtime dependencies. */
export function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i]!;
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1]! : 0;
    const b2 = has2 ? bytes[i + 2]! : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >>> 18) & 0x3f]!;
    out += BASE64_ALPHABET[(triplet >>> 12) & 0x3f]!;
    out += has1 ? BASE64_ALPHABET[(triplet >>> 6) & 0x3f]! : "=";
    out += has2 ? BASE64_ALPHABET[triplet & 0x3f]! : "=";
  }
  return out;
}

function requireNonEmpty(value: string, field: string, context: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} requires a non-empty ${field}.`,
    });
  }
  return value;
}

function fileTooLargeError(maxBytes: number): OvisError {
  return new OvisError({
    kind: "usage",
    code: "file_too_large",
    message: `File exceeds maximum read limit of ${maxBytes} bytes.`,
    details: { maxBytes },
  });
}

function abortedReadError(cause: unknown): OvisError {
  return new OvisError({ kind: "timeout", code: "aborted", message: "The request was aborted.", retryable: true, cause });
}

/**
 * Reads at most `maxBytes` of the body. The abort signal is honoured here as well as by the
 * transport: a custom transport may hand back a body that does not watch the signal, and an
 * abort must never surface as a truncated success or as the body's own error. Cancelling is
 * requested but never awaited: a source whose cleanup never settles must not hold the read.
 */
async function readResponseBytesBounded(response: Response, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  const requestCancel = (cancel: (() => Promise<void>) | undefined) => {
    cancel?.().catch(() => {});
  };
  const body = response.body;
  if (signal?.aborted) {
    requestCancel(body ? () => body.cancel() : undefined);
    throw abortedReadError(signal.reason);
  }
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const parsedLength = Number(declared);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      requestCancel(body ? () => body.cancel() : undefined);
      throw fileTooLargeError(maxBytes);
    }
  }

  if (body === null) {
    let buffer: ArrayBuffer;
    try {
      buffer = await response.arrayBuffer();
    } catch (cause) {
      if (signal?.aborted) throw abortedReadError(signal.reason);
      throw cause;
    }
    if (signal?.aborted) throw abortedReadError(signal.reason);
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength > maxBytes) {
      throw fileTooLargeError(maxBytes);
    }
    return bytes;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  // Cancelling the reader settles a pending read at once (done), whatever the source's cleanup does.
  const onAbort = () => requestCancel(() => reader.cancel());
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      let step: Awaited<ReturnType<typeof reader.read>>;
      try {
        step = await reader.read();
      } catch (cause) {
        if (signal?.aborted) throw abortedReadError(signal.reason);
        throw cause;
      }
      if (signal?.aborted) throw abortedReadError(signal.reason);
      if (step.done) break;
      const chunk = step.value;
      total += chunk.byteLength;
      if (total > maxBytes) {
        requestCancel(() => reader.cancel());
        throw fileTooLargeError(maxBytes);
      }
      chunks.push(chunk);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/** Creates the HTTP-backed `FilesApi` for a local or machine-scoped client. */
export function createFilesApi(transport: OvisTransport, machineId = "local"): FilesApi {
  const pc = assertValidMachineId(machineId);
  const pathOf = (path: string) => machinePath(pc, path);

  async function diff(options: FileDiffPatchOptions): Promise<RepoDiffFilePatch>;
  async function diff(options?: FileDiffListOptions): Promise<RepoDiffFileList>;
  async function diff(options?: FileDiffOptions): Promise<RepoDiffFileList | RepoDiffFilePatch>;
  async function diff(options?: FileDiffOptions): Promise<RepoDiffFileList | RepoDiffFilePatch> {
    if (options !== undefined) {
      assertKnownKeys(options as unknown as Record<string, unknown>, DIFF_KEYS, "files.diff");
    }
    const query = new URLSearchParams();
    if (options?.paneId !== undefined) query.set("pane_id", options.paneId);
    if (options?.directory !== undefined) query.set("directory", options.directory);
    if (options?.scope !== undefined) query.set("scope", options.scope);
    if (options?.base !== undefined) query.set("base", options.base);
    if (options?.head !== undefined) query.set("head", options.head);

    const patchOpts = options !== undefined && "path" in options ? options : undefined;
    const isPatch = patchOpts !== undefined && typeof patchOpts.path === "string" && patchOpts.path.length > 0;
    if (isPatch) {
      query.set("path", patchOpts.path);
      if (patchOpts.oldPath !== undefined) query.set("old_path", patchOpts.oldPath);
      if (patchOpts.status !== undefined) query.set("status", patchOpts.status);
      if (patchOpts.contextLines !== undefined) query.set("context_lines", String(patchOpts.contextLines));
      if (patchOpts.comparison !== undefined) {
        query.set("repository_root", patchOpts.comparison.repository_root);
        query.set("head_oid", patchOpts.comparison.head_oid);
        query.set("base_oid", patchOpts.comparison.base_oid);
        query.set("merge_base_oid", patchOpts.comparison.merge_base_oid);
      }
    }

    const endpoint = isPatch ? "workspace/diff/file" : "workspace/diff/files";
    const qs = query.toString();
    const url = qs.length > 0 ? `${pathOf(endpoint)}?${qs}` : pathOf(endpoint);
    const init: RequestInit = { method: "GET", ...(options?.signal !== undefined ? { signal: options.signal } : {}) };
    return requestJson<RepoDiffFileList | RepoDiffFilePatch>(transport, url, init);
  }

  return {
    async read(options: FileReadOptions): Promise<FileReadResult> {
      assertKnownKeys(options as unknown as Record<string, unknown>, READ_KEYS, "files.read");
      requireNonEmpty(options.path, "path", "files.read");
      const maxBytes = options.maxBytes ?? DEFAULT_MAX_FILE_READ_BYTES;
      if (!Number.isInteger(maxBytes) || maxBytes < 1) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: "files.read expects maxBytes to be a positive integer.",
        });
      }
      const init: RequestInit = { method: "GET", ...(options.signal !== undefined ? { signal: options.signal } : {}) };
      const response = await transportFetch(transport, filePath(pc, "file", options.path, options.paneId, options.download, options.render), init);
      const bytes = await readResponseBytesBounded(response, maxBytes, options.signal);
      const contentType = response.headers.get("content-type") ?? "application/octet-stream";
      let cachedText: string | undefined;
      return {
        path: options.path,
        contentType,
        size: bytes.byteLength,
        bytes,
        text(): string {
          cachedText ??= new TextDecoder().decode(bytes);
          return cachedText;
        },
      };
    },
    stat(options: FileStatOptions): Promise<FileInfo> {
      assertKnownKeys(options as unknown as Record<string, unknown>, STAT_KEYS, "files.stat");
      requireNonEmpty(options.path, "path", "files.stat");
      const init: RequestInit = { method: "GET", ...(options.signal !== undefined ? { signal: options.signal } : {}) };
      return requestJson<FileInfo>(transport, filePath(pc, "stat", options.path, options.paneId), init);
    },
    text(options: FileTextOptions): Promise<EditableText> {
      assertKnownKeys(options as unknown as Record<string, unknown>, TEXT_KEYS, "files.text");
      requireNonEmpty(options.paneId, "paneId", "files.text");
      requireNonEmpty(options.path, "path", "files.text");
      const init: RequestInit = { method: "GET", ...(options.signal !== undefined ? { signal: options.signal } : {}) };
      return requestJson<EditableText>(transport, filePath(pc, "text", options.path, options.paneId), init);
    },
    diff,
    searchConversation(options: SearchConversationOptions): Promise<ConversationSearchResponse> {
      assertKnownKeys(options as unknown as Record<string, unknown>, SEARCH_KEYS, "files.searchConversation");
      requireNonEmpty(options.paneId, "paneId", "files.searchConversation");
      requireNonEmpty(options.query, "query", "files.searchConversation");
      const init: RequestInit = { method: "GET", ...(options.signal !== undefined ? { signal: options.signal } : {}) };
      return requestJson<ConversationSearchResponse>(
        transport,
        searchPath(pc, options.paneId, options.query, options),
        init,
      );
    },
    uploadImage(options: UploadImageOptions): Promise<UploadImageResult> {
      assertKnownKeys(options as unknown as Record<string, unknown>, UPLOAD_KEYS, "files.uploadImage");
      requireNonEmpty(options.paneId, "paneId", "files.uploadImage");
      requireNonEmpty(options.contentType, "contentType", "files.uploadImage");
      if (options.dataBase64 !== undefined && options.data !== undefined) {
        throw new OvisError({
          kind: "usage",
          code: "conflicting_image_data",
          message: "Specify either dataBase64 or data, not both.",
        });
      }
      const dataBase64 = options.dataBase64 ?? (options.data !== undefined ? encodeBase64(options.data) : undefined);
      if (dataBase64 === undefined || dataBase64.length === 0) {
        throw new OvisError({
          kind: "usage",
          code: "missing_image_data",
          message: "files.uploadImage requires non-empty dataBase64 or data.",
        });
      }
      return sendJson<UploadImageResult>(
        transport,
        "POST",
        pathOf("pane/image"),
        attachment(options.paneId, dataBase64, options.contentType, options.name),
        options.signal,
      );
    },
  };
}

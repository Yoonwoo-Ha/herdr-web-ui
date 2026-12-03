import { answer, isRecord } from "../../shared/harness-tool.ts";
import { fail, type Failure } from "./fap-errors.ts";

export const MAX_MESSAGE_BYTES = 32_768;
export const MAX_CONTENT_BLOCK_BYTES = 5 * 1024 * 1024;
const MAX_CONTENT_BYTES = 20 * 1024 * 1024;
export const TEXT_CONTENT = ["text", "resource_link"] as const;

type Block = Record<string, unknown> & { type: string };
const isBlock = (value: unknown): value is Block => isRecord(value) && typeof value.type === "string" && value.type.trim() !== "";
const strings = (value: Record<string, unknown>, names: readonly string[]) =>
  names.every(name => value[name] === undefined || typeof value[name] === "string");
const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const bytesOf = (text: string) => Buffer.byteLength(text);

function base64Bytes(value: unknown): number | null {
  if (typeof value !== "string" || value.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(value)) return null;
  const firstPad = value.indexOf("=");
  if (firstPad === -1) return value.length / 4 * 3;
  const padding = value.length - firstPad;
  if (padding > 2 || (padding === 2 && !value.endsWith("=="))) return null;
  return value.length / 4 * 3 - padding;
}

/** an image's or audio's data: base64 of at least one byte */
const media = (data: unknown): number | null => base64Bytes(data) || null;

/** a block's decoded size, its `_meta` included; null for a malformed block */
function blockBytes(block: Block): number | null {
  if (block._meta !== undefined && !isRecord(block._meta)) return null;
  const own = ownBytes(block);
  return own === null ? null : own + (block._meta === undefined ? 0 : bytesOf(JSON.stringify(block._meta)));
}

function ownBytes(block: Block): number | null {
  const a = block.annotations;
  if (a !== undefined && (!isRecord(a) || !strings(a, ["last_modified"])
    || a.audience !== undefined && (!Array.isArray(a.audience) || !a.audience.every(role => role === "user" || role === "assistant"))
    || a.priority !== undefined && (typeof a.priority !== "number" || !Number.isFinite(a.priority) || a.priority < 0 || a.priority > 1))) return null;
  let binary: Record<string, unknown> | undefined, field: string | undefined, decoded = 0;
  switch (block.type) {
    case "text":
      if (typeof block.text !== "string") return null;
      break;
    case "resource_link": {
      if (!nonempty(block.uri) || !nonempty(block.name) || !strings(block, ["mime_type", "title", "description"])
        || block.size !== undefined && (typeof block.size !== "number" || !Number.isSafeInteger(block.size) || block.size < 0)) return null;
      break;
    }
    case "image":
    case "audio": {
      if (!nonempty(block.mime_type) || block.type === "image" && !strings(block, ["uri"])) return null;
      const size = media(block.data);
      if (size === null) return null;
      binary = block; field = "data"; decoded = size;
      break;
    }
    case "resource": {
      const resource = block.resource;
      if (!isRecord(resource) || !nonempty(resource.uri) || !strings(resource, ["mime_type"])
        || (resource.text === undefined) === (resource.blob === undefined)) return null;
      if (resource.text !== undefined) {
        if (typeof resource.text !== "string") return null;
      } else {
        const size = base64Bytes(resource.blob);
        if (size === null) return null;
        binary = resource; field = "blob"; decoded = size;
      }
      break;
    }
    default: {
      const { _meta, ...rest } = block;
      return bytesOf(JSON.stringify(rest));
    }
  }
  // Count the strings ACP receives, replacing only the binary field with its decoded byte count.
  const objects: (Record<string, unknown> | unknown[])[] = [block];
  for (let object = objects.pop(); object; object = objects.pop()) {
    for (const [key, value] of Object.entries(object)) {
      if (object === block && (key === "type" || key === "_meta") || object === binary && key === field) continue;
      if (typeof value === "string") decoded += bytesOf(value);
      else if (isRecord(value) || Array.isArray(value)) objects.push(value);
    }
  }
  return decoded;
}

export const messageTooLarge = (bytes: number, limit = MAX_MESSAGE_BYTES, block?: { index: number; type: string }) =>
  fail("message_too_large", `The ${block ? "block" : "message"} is ${bytes} bytes; the limit is ${limit}.`,
    "Put the file on the agent's machine and send a resource_link.", { ...block, bytes, limit });

export class ContentMessage {
  private constructor(readonly blocks: readonly Block[], readonly text: string) {}

  static parse(value: unknown): ContentMessage | Failure {
    if (!Array.isArray(value) || value.length === 0) return fail("invalid_arguments", "Send a nonempty content list.");
    const blocks: Block[] = [], text: string[] = [];
    let total = 0;
    for (const [index, block] of value.entries()) {
      const bytes = isBlock(block) ? blockBytes(block) : null;
      if (bytes === null || !isBlock(block)) return fail("invalid_arguments", "Malformed content block.", undefined, { index });
      if (bytes > MAX_CONTENT_BLOCK_BYTES) return messageTooLarge(bytes, MAX_CONTENT_BLOCK_BYTES, { index, type: block.type });
      total += bytes;
      blocks.push(block);
      if (block.type === "text") text.push(String(block.text));
      if (block.type === "resource_link") text.push(String(block.uri));
    }
    if (total > MAX_CONTENT_BYTES) return messageTooLarge(total, MAX_CONTENT_BYTES);
    const joined = text.join("\n\n"), bytes = bytesOf(joined);
    return bytes > MAX_MESSAGE_BYTES ? messageTooLarge(bytes) : new ContentMessage(blocks, joined);
  }

  unsupported(harness: string, extra: readonly string[]): Failure | null {
    const supported = [...TEXT_CONTENT, ...extra];
    const wanted = this.blocks.find(block => !supported.includes(block.type))?.type;
    return wanted === undefined ? null : fail("unsupported", "This harness cannot take that content block here.",
      "Send a supported block or a resource_link.", { harness, kind: "content", wanted, supported, reason: "content_unsupported" });
  }

  acp(): readonly Record<string, unknown>[] {
    const camel = (record: Record<string, unknown>, from: string, to: string) => {
      const { [from]: value, ...rest } = record;
      return value === undefined ? rest : { ...rest, [to]: value };
    };
    return this.blocks.map(block => ({
      ...camel(block, "mime_type", "mimeType"),
      ...(isRecord(block.annotations) && { annotations: camel(block.annotations, "last_modified", "lastModified") }),
      ...(block.type === "resource" && isRecord(block.resource) && { resource: camel(block.resource, "mime_type", "mimeType") }),
    }));
  }
}

/** Content is passed only by the spec face, after the legacy call's arguments have been checked. */
export const contentOf = (args: Record<string, unknown>) => args.content instanceof ContentMessage ? args.content : undefined;
export const contentRefusal = (failure: Failure) => answer("refusal", { error: failure.error });

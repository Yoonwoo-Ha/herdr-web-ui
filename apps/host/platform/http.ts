/**
 * The `{ error: { code, message } }` envelope every Ovis route answers with.
 *
 * It lives outside index.ts because the auth routes must fail in exactly the shape
 * the pane routes fail in: a second copy of this envelope is how one API ends up
 * with two error formats and a client that only handles one of them.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The request's own facts while it runs: its handle, its route, and how it words a failure of the runtime. The last two
 * slots are set and read by apps/host/herdr/worded-errors.ts alone, which knows their type; platform holds them only.
 */
export const requestIdContext = new AsyncLocalStorage<{ readonly id: string; route: string; herdrFailure?: unknown; herdrReason?: (reason: string) => string }>();

/** Call only from a matched dispatch branch, with a fixed template or a finite matched literal. */
export function setRequestRoute(route: string): void {
  const context = requestIdContext.getStore();
  if (context !== undefined) context.route = route;
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

export function conflictResponse(code: string, message: string, headers: Record<string, string> = {}): Response {
  return jsonResponse({ error: { code, message } }, 409, headers);
}

export function badRequest(code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, 400);
}

/** The same body, and `over` once it came to its end, or `cut` once it broke or is not wanted any more. */
export function ending(body: ReadableStream<Uint8Array>, over: () => void, cut: () => void = over): ReadableStream<Uint8Array> {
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

/**
 * Strips POSIX absolute paths, Windows drive/UNC/pipe paths from an error string so low-level OS or
 * socket errors answered locally or forwarded between PCs never disclose host filesystem paths.
 */
export function scrubAbsolutePaths(message: string): string {
  return message
    .replace(/(["'`])(?:\\\\[.?]\\|\\\\[^\\"'`\r\n]+\\|[A-Za-z]:\\|\/)[^"'`\r\n]*\1/g, "$1<path>$1")
    .replace(/\\\\[.?]\\(?:[^\s"'`,;)}\]]+(?:[ \t]+[^\s"'`,;)}\]]*(?=\\))*)[^\s"'`,;)}\]]*/g, "<path>")
    .replace(/\\\\[^\s"'`,;)}\]\\]+\\(?:[^\s"'`,;)}\]]+(?:[ \t]+[^\s"'`,;)}\]]*(?=\\))*)[^\s"'`,;)}\]]*/g, "<path>")
    .replace(/\b[A-Za-z]:\\(?:[^\s"'`,;)}\]]+(?:[ \t]+[^\s"'`,;)}\]]*(?=\\))*)[^\s"'`,;)}\]]*/g, "<path>")
    .replace(/(^|[\s"'`(:=])\/(?:[^\s"'`,;:)}\]]+(?:[ \t]+[^\s"'`,;:)}\]]*(?=\/))*)[^\s"'`,;:)}\]]*/g, "$1<path>");
}

export async function readJsonObject<T extends object = Record<string, unknown>>(request: Request): Promise<T | Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest("invalid_json", "request body must be JSON");
  }
  if (!isJsonObject(body)) return badRequest("invalid_body", "request body must be a JSON object");
  return body as T;
}

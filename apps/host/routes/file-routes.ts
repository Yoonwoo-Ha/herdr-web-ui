/**
 * The dispatcher in index.ts runs the access gate first and hands over who asks: a page's media
 * plays only for the client and device that rendered it (file-page.ts).
 */
import { sep } from "node:path";

import type { Films } from "../../../packages/api/page.ts";
import type { ProjectFavicon } from "../../../packages/protocol/files.ts";
import type { Access } from "../services/access/access.ts";
import { isSecureRequest } from "../services/access/auth.ts";
import { claudeSessionTempDir, claudeTempBases } from "../agents/claude/claude-store.ts";
import { claudePaneSession } from "../agents/claude/transcript-claude.ts";
import { MAX_TEXT_SAVE_BODY_BYTES, readCappedText, saveEditableText, TextEditRefused, type TextTaskResult } from "../services/files/file-edit.ts";
import { fileTask } from "../platform/file-pool.ts";
import { crossSiteFileRead, type FileSafetyScope, PAGE_MEDIA_PATH, type PageMedia, pageMediaSource, serveVerifiedRoute, type UntilEnds } from "../services/files/file-view.ts";
import { keepPageMedia, pageMediaPlays, pageMediaResponse, watchPageMedia } from "../services/files/file-page.ts";
import { paneGet } from "../herdr/client.ts";
import { badRequest, isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { paneContext, resolveAgent } from "../agents/common/pane-context.ts";
import { findProjectFavicon } from "../services/files/project-favicon.ts";

/** Who asks, as the dispatcher's access gate worked it out. */
export interface FileRequester { requestHost: string | null; forwarded: boolean; client: string | null; access: Access }

/** Where the media of a page plays from that is drawn for them, null where they reach no address of this PC. It plays only for the client address that had the page drawn, and ends with that device (file-page.ts). */
function mediaFor(request: Request, { requestHost, forwarded, client, access }: FileRequester): PageMedia | null {
  const source = access.level === "full" && access.via === "relay" ? null : pageMediaSource(requestHost, isSecureRequest(request), forwarded ? request.headers.get("x-forwarded-host") : null);
  return source === null ? null : { source, client, device: access.level === "full" ? access.device?.id ?? null : null };
}
/** The same for the pages that packages/api draws, `until` the right to them ends. `done` ends the request, in which a device may be revoked before its page is there. */
export function filmsFor(request: Request, requester: FileRequester, until: UntilEnds | undefined): (Films & { done: () => void }) | null {
  const media = mediaFor(request, requester);
  if (media === null) return null;
  const { since, done } = watchPageMedia();
  return {
    at: media.source, done,
    async of(page, named) {
      const { films, grants } = await fileTask({ op: "films", page, named, media }, request.signal);
      return { films, keep: () => keepPageMedia(grants, Date.now(), since, until) };
    },
    plays: (name) => pageMediaPlays(name, media.client),
  };
}

const mayBeClaudeTemp = (path: string): boolean => claudeTempBases().some((base) => path.startsWith(base + sep));

async function claudeTempFolder(paneId: string): Promise<string | null> {
  try {
    const pane = await paneGet(paneId);
    if (resolveAgent(pane).agent !== "claude") return null;
    const session = await claudePaneSession(pane);
    return session === null ? null : await claudeSessionTempDir(session.path);
  } catch { return null; }
}

/** `until` the right of who asks ends: a file on its way to them stops then, and so do the films of a page drawn for them. */
export async function handleFileRequest(request: Request, url: URL, pathname: string, { requestHost, forwarded, client, access }: FileRequester, scope: FileSafetyScope = {}, until?: UntilEnds): Promise<Response | null> {
  if (pathname === "/api/fs/stat" || pathname === "/api/fs/file" || pathname === "/api/fs/favicon") {
    setRequestRoute(pathname);
    if (request.method !== "GET" && request.method !== "HEAD") return badRequest("method_not_allowed", "use GET");
    if (crossSiteFileRead(request)) return jsonResponse({ error: { code: "cross_site", message: "A file is read from this app or opened in a tab, not loaded by another page" } }, 403);
    // a device revoked, or a client signed out, while this request finds and draws a page gets none
    // of its media addresses (file-page.ts)
    const watch = watchPageMedia();
    try { return await fileRoute(request, url, pathname, { requestHost, forwarded, client, access }, watch, scope, until); } catch (error) { return errorResponse(error); } finally { watch.done(); }
  }

  // a text file read to edit and saved (file-edit.ts); who may is checked by the dispatcher (textEditAllowed)
  if (pathname === "/api/fs/text") {
    setRequestRoute(pathname);
    if (request.method !== "GET" && request.method !== "PUT") return badRequest("method_not_allowed", "use GET or PUT");
    if (crossSiteFileRead(request)) return jsonResponse({ error: { code: "cross_site", message: "A file is edited from this app only" } }, 403);
    try { return await textRoute(request, url, scope); } catch (error) {
      if (error instanceof TextEditRefused) return jsonResponse({ error: { code: error.code, message: error.message, ...(error.revision ? { revision: error.revision } : {}) } }, error.status);
      return errorResponse(error);
    }
  }

  // a rendered page's own video, by the address its render gave it: the page has no origin and
  // no cookie, so the address is all it holds (requiresAuth lets this path through)
  if (pathname.startsWith(PAGE_MEDIA_PATH)) {
    setRequestRoute("/api/fs/page-media/:media_id");
    if (request.method !== "GET" && request.method !== "HEAD") return badRequest("method_not_allowed", "use GET");
    const media = pageMediaResponse(pathname.slice(PAGE_MEDIA_PATH.length), client, request);
    return media ?? jsonResponse({ error: { code: "not_found", message: "no such page media" } }, 404);
  }
  return null;
}

/** GET and PUT /api/fs/text (packages/protocol/files.ts): the pane's folder is the one a file may be edited in. */
async function textRoute(request: Request, url: URL, scope: FileSafetyScope): Promise<Response> {
  if (request.method === "GET") {
    const paneId = url.searchParams.get("pane_id") ?? "";
    if (paneId === "") return badRequest("missing_pane", "pane_id is required");
    return textAnswer(await fileTask({ op: "text-read", path: url.searchParams.get("path") ?? "", cwd: (await paneContext(paneId)).cwd, ...scope }));
  }
  // JSON only: a form or a text/plain body from another page is refused before it is read
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return jsonResponse({ error: { code: "invalid_content_type", message: "send application/json" } }, 415);
  let body: unknown;
  try { body = JSON.parse(await readCappedText(request, MAX_TEXT_SAVE_BODY_BYTES)); } catch (error) {
    if (error instanceof TextEditRefused) throw error;
    return badRequest("invalid_json", "request body must be JSON");
  }
  if (!isJsonObject(body)) return badRequest("invalid_body", "request body must be a JSON object");
  const { pane_id: paneId, path, revision, text } = body;
  if (typeof paneId !== "string" || paneId === "") return badRequest("missing_pane", "pane_id is required");
  if (typeof path !== "string" || typeof revision !== "string" || typeof text !== "string") return badRequest("invalid_body", "path, revision and text are strings");
  const cwd = (await paneContext(paneId)).cwd;
  return jsonResponse(saveEditableText(path, cwd, revision, text, scope));
}

function textAnswer(result: TextTaskResult): Response {
  if ("done" in result) return jsonResponse(result.done);
  const { status, code, message, revision } = result.refused;
  return jsonResponse({ error: { code, message, ...(revision ? { revision } : {}) } }, status);
}

/** GET/HEAD /api/fs/stat, /api/fs/file and /api/fs/favicon, past the method and site checks. */
async function fileRoute(request: Request, url: URL, pathname: string, { requestHost, forwarded, client, access }: FileRequester, watch: ReturnType<typeof watchPageMedia>, scope: FileSafetyScope, until: UntilEnds | undefined): Promise<Response> {
  if (pathname === "/api/fs/favicon") {
    const root = url.searchParams.get("root") ?? "";
    if (root.trim() === "") return badRequest("missing_root", "root is required");
    return jsonResponse({ icon: await findProjectFavicon(root, scope) } satisfies ProjectFavicon);
  }
  const paneId = url.searchParams.get("pane_id");
  let cwd: string | null = null;
  let paneUnread = false;
  if (paneId) {
    try { cwd = (await paneContext(paneId)).cwd; } catch { paneUnread = true; }
  }
  const path = url.searchParams.get("path") ?? "";
  const media = mediaFor(request, { requestHost, forwarded, client, access });
  return serveVerifiedRoute({
    mode: pathname === "/api/fs/stat" ? "stat" : "file",
    input: path,
    cwd,
    paneUnread,
    scratchFolder: () => paneId ? claudeTempFolder(paneId) : Promise.resolve(null),
    mayBeScratch: paneId ? mayBeClaudeTemp : undefined,
    download: url.searchParams.get("download") === "1",
    render: url.searchParams.get("render") === "1",
    media,
    request,
    watch,
    stream: access.level === "full" && access.via === "relay",
    scope,
    until,
  });
}

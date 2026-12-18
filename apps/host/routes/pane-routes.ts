/** The dispatcher in index.ts runs the access gate first. */
import type { AgentController, AgentStores, PaneInput } from "../core/index.ts";
import type { AgentRenameRequest, PaneDirection, PaneMoved, PaneResized, PaneSplit, PaneSwapped, PaneZoomed, ReadFormat, ReadSource, ServerMessage } from "../../../packages/protocol/protocol.ts";
import { paneDocuments, paneFiles } from "../services/files/files.ts";
import { FILE_POLICY } from "../services/files/file-view.ts";
import { badRequest, conflictResponse, isCount, isJsonObject, jsonResponse, readJsonObject, requestIdContext, setRequestRoute } from "../platform/http.ts";
import { errorResponse, layoutResponse, requestFault, wordedHeaders } from "../herdr/worded-errors.ts";
import { ConversationReadPending, ConversationUnavailable, HistoryChanged, toolOutput, type ConversationPage } from "../panes/conversation.ts";
import { conversationImage } from "../panes/transcript-images.ts";
import { copilotRecoverable, unavailableReason } from "../agents/common/conversation-shared.ts";
import { MAX_SEARCH_QUERY, searchPattern, type ConversationSearchResponse } from "../../../packages/protocol/conversation-search.ts";
import { PANE_SUMMARY_DEADLINE_MS, PANE_SUMMARY_KEEP_MS, PANE_SUMMARY_MAX_IDS, PANE_SUMMARY_PANE_MS, summaryOf, type PaneSummaries, type PaneSummary } from "../../../packages/protocol/pane-summary.ts";
import { searchConversationPages } from "../panes/conversation-search.ts";
import { OPENCODE_TOOL_REF } from "../agents/opencode/opencode.ts";
import { DevinHistoryChanged } from "../agents/devin/devin.ts";
import { HerdrError, integrationList, layoutSetSplitRatio, paneClear, paneFind, paneFocus, paneGet, paneMoveBeside, paneRead, paneRename, paneResize, paneScroll, paneScrollInfo, paneSelectionRead, paneSplit, paneSwap, paneSwapWith, paneZoom } from "../herdr/client.ts";
import { paneContext } from "../agents/common/pane-context.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { ompScreenContext } from "../agents/omp/omp-status.ts";
import { PasteImageError, readImageBody, savePaneImage } from "../services/files/paste.ts";
import { CLAUDE_REWIND_OPEN_MESSAGE } from "../dialogs/claude.ts";
import { expandedDirectory } from "../services/files/directories.ts";
import { ConversationDiagnostics } from "../panes/conversation-diagnostics.ts";
import { codexHold, noteCodexConversation } from "../panes/codex-hold.ts";
import type { ApprovalHub } from "../approvals/hub.ts";

const conversationDiagnostics = new ConversationDiagnostics();

const PANE_SUMMARY_CONCURRENCY = 6;
const PANE_SUMMARY_CACHE_MAX = 128;

interface SummaryReadEntry {
  read: Promise<PaneSummary | null | undefined>;
  startedAt: number;
  waiting: number;
  leftBehind: boolean;
}
interface SummaryStore {
  readonly reads: Map<string, SummaryReadEntry>;
  readonly cache: Map<string, { value: PaneSummary | null; settledAt: number }>;
}
const summaryStores = new WeakMap<AgentController, SummaryStore>();

function summaryStoreFor(agents: AgentController): SummaryStore {
  let store = summaryStores.get(agents);
  if (!store) {
    store = { reads: new Map(), cache: new Map() };
    summaryStores.set(agents, store);
  }
  return store;
}

function invalidatePaneSummary(agents: AgentController, paneId: string): void {
  summaryStores.get(agents)?.cache.delete(paneId);
}

function cachePaneSummary(store: SummaryStore, paneId: string, value: PaneSummary | null, settledAt: number): void {
  store.cache.delete(paneId);
  store.cache.set(paneId, { value, settledAt });
  while (store.cache.size > PANE_SUMMARY_CACHE_MAX) {
    const oldest = store.cache.keys().next().value;
    if (oldest === undefined) break;
    store.cache.delete(oldest);
  }
}

const INTEGRATION_BOUND = new Set(["opencode", "grok"]);
const READ_AGENTS = new Set(["claude", "codex", "pi", "omp", "omo", "gjc", "dsh", "dsh-tui", "kiro", "copilot", "grok", "agy", "gemini", "muse", "letta", "kimi", "kimi-code", "devin", "opencode", "hermes", "cmd", "prime-agent"]);
const LOOK_MS = 2000;
const INTEGRATION_LIST_TTL_MS = 30_000;
let integrations: { at: number; list: Promise<Awaited<ReturnType<typeof integrationList>>> } | null = null;

async function paneReason(paneId: string, reason: ReturnType<typeof unavailableReason>): Promise<ReturnType<typeof unavailableReason>> {
  if (reason !== "not_found" && reason !== "no_reader" && reason !== "unreadable") return reason;
  try {
    const pane = await paneGet(paneId, undefined, LOOK_MS);
    const agent = typeof pane.agent === "string" ? pane.agent : null;
    if (agent === "copilot") return undefined;
    if (reason === "unreadable") return reason;
    if (reason === "no_reader") return agent === null || READ_AGENTS.has(agent) ? undefined : reason;
    if (agent === null || !INTEGRATION_BOUND.has(agent) || pane.agent_session) return reason;
    if (integrations === null || performance.now() - integrations.at > INTEGRATION_LIST_TTL_MS) {
      integrations = { at: performance.now(), list: integrationList(undefined, LOOK_MS) };
      integrations.list.catch(() => { integrations = null; });
    }
    return (await integrations.list).some((integration) => integration.target === agent && integration.state === "not_installed") ? "no_integration" : reason;
  } catch {
    return reason === "no_reader" ? undefined : reason;
  }
}

export type PaneStores = AgentStores & PaneInput & { approvals?: Pick<ApprovalHub, "contextOf">; broadcastAll?: (message: ServerMessage) => void };

/** the sides herdr's pane.swap and pane.resize take, and a move's side of its target; anything else is refused before the RPC, which would answer invalid_request */
const isPaneDirection = (value: unknown): value is PaneDirection => value === "left" || value === "right" || value === "up" || value === "down";
/** pane.read's own enums; a read outside them is refused here rather than sent to herdr as a guess (the generated types are open-ended) */
const READ_SOURCES = new Set<ReadSource>(["detection", "recent", "recent_unwrapped", "visible"]);
const READ_FORMATS = new Set<ReadFormat>(["ansi", "text"]);
/** pane.read's `lines` is a uint32 */
const UINT32_MAX = 4294967295;

function pagePromptsOf(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}

export async function handlePaneRequest(request: Request, url: URL, pathname: string, options: PaneStores, agents: AgentController): Promise<Response | null> {

  if (pathname === "/api/pane/rename") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ pane_id?: unknown; label?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.pane_id !== "string" || payload.pane_id.length === 0) return badRequest("missing_pane_id", "pane_id is required");
    if (typeof payload.label !== "string") return badRequest("missing_label", "label is required");
    try {
      await paneRename(payload.pane_id, payload.label.length === 0 ? null : payload.label);
      return jsonResponse({ ok: true });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/agent/rename") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<Partial<Record<keyof AgentRenameRequest, unknown>>>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.pane_id !== "string" || payload.pane_id.length === 0) return badRequest("missing_pane_id", "pane_id is required");
    if (payload.name !== null && typeof payload.name !== "string") return badRequest("invalid_name", "name must be a string, or null to clear it");
    try {
      await agents.rename(payload.pane_id, payload.name);
      return jsonResponse({ ok: true });
    } catch (error) {
      return errorResponse(error);
    }
  }

  // No process exists, so nothing is asked
  // of an agent binary (the catalog's convention), no process roots refine the scan, and no row is
  // verified against a running version.
  if (pathname === "/api/agent/commands") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const agent = url.searchParams.get("agent");
    if (!agent) return badRequest("missing_agent", "agent query parameter is required");
    const directory = (url.searchParams.get("cwd") ?? "").trim();
    const cwd = directory === "" ? null : expandedDirectory(directory);
    if (directory !== "" && cwd === null) return badRequest("invalid_cwd", "cwd must be an existing directory");
    try {
      // OpenCode types its skills one way per version: before any pane runs it, its service file says which
      return jsonResponse({ commands: await agents.commands(agent, cwd, request.signal) });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/commands" || pathname === "/api/pane/files") {
    const began = performance.now();
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const paneId = url.searchParams.get("pane_id");
    if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
    try {
      if (pathname === "/api/pane/commands") return jsonResponse({ commands: await agents.paneCommands(paneId, request.signal, began) });
      const context = await paneContext(paneId);
      const limitRaw = url.searchParams.get("limit");
      const limit = limitRaw === null ? 20 : Number(limitRaw);
      if (!Number.isInteger(limit) || limit < 1) return badRequest("invalid_limit", "limit must be a positive integer");
      return jsonResponse({ files: await paneFiles(context.cwd, url.searchParams.get("q") ?? "", Math.min(limit, 100)) });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/docs") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const paneId = url.searchParams.get("pane_id");
    if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
    try {
      return jsonResponse(await paneDocuments((await paneContext(paneId)).cwd, request.signal));
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/read") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const paneId = url.searchParams.get("pane_id");
    if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
    const linesRaw = url.searchParams.get("lines");
    // herdr's pane.read takes a uint32: anything else is refused here instead of reaching the RPC.
    // The raw text is checked, not Number()'s answer: Number() reads "" as 0 and rounds a spelling
    // such as 0.99999999999999999 to 1, so only plain decimal digits are taken as a count
    if (linesRaw !== null && (!/^[0-9]+$/.test(linesRaw) || Number(linesRaw) > UINT32_MAX)) {
      return badRequest("invalid_lines", "lines must be an integer from 0 to 4294967295 in decimal digits");
    }
    const lines = linesRaw === null ? undefined : Number(linesRaw);
    const source = url.searchParams.get("source") ?? "visible";
    if (!READ_SOURCES.has(source)) return badRequest("invalid_source", `source must be one of ${[...READ_SOURCES].join(", ")}`);
    const format = url.searchParams.get("format") ?? "text";
    if (!READ_FORMATS.has(format)) return badRequest("invalid_format", `format must be one of ${[...READ_FORMATS].join(", ")}`);
    try {
      const read = await paneRead({ paneId, source: source as ReadSource, format: format as ReadFormat, ...(lines === undefined ? {} : { lines }) });
      return jsonResponse({ read });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/find") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.pane_id !== "string" || payload.pane_id.length === 0) return badRequest("missing_pane_id", "pane_id is required");
    if (typeof payload.query !== "string" || payload.query.length === 0 || payload.query.length > 1024) return badRequest("invalid_query", "query must contain 1 to 1024 characters");
    if (payload.direction !== "forward" && payload.direction !== "backward") return badRequest("invalid_direction", "direction must be forward or backward");
    if (payload.jump !== undefined && typeof payload.jump !== "boolean") return badRequest("invalid_jump", "jump must be a boolean");
    const point = (value: unknown): value is { row: number; col: number } =>
      isJsonObject(value) && isCount(value.row) && value.row <= 0xffffffff && isCount(value.col) && value.col <= 0xffff;
    const previous = payload.previous;
    if (previous !== undefined && (!isJsonObject(previous) || !point(previous.start) || !point(previous.end) || !isCount(payload.content_revision))) {
      return badRequest("invalid_previous", "previous requires two history cells and content_revision");
    }
    if (payload.content_revision !== undefined && !isCount(payload.content_revision)) return badRequest("invalid_revision", "content_revision must be a non-negative integer");
    try {
      return jsonResponse(await paneFind({
        pane_id: payload.pane_id, query: payload.query, direction: payload.direction,
        ...(payload.jump !== undefined ? { jump: payload.jump } : {}),
        ...(isJsonObject(previous) && point(previous.start) && point(previous.end) ? { previous: { start: previous.start, end: previous.end } } : {}),
        ...(payload.content_revision !== undefined ? { content_revision: payload.content_revision } : {}),
      }));
    } catch (error) {
      if (error instanceof HerdrError && error.code === "stale_content") {
        const { code, message } = requestFault(error, "stale_content");
        return conflictResponse(code, message, wordedHeaders());
      }
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/scroll") {
    setRequestRoute(pathname);
    if (request.method === "GET") {
      const paneId = url.searchParams.get("pane_id");
      if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
      // hc keeps no viewport to scroll (the browser keeps the history), so its pane has no scroll: a viewer polls
      // this every 250 ms while output flows, and asking would read the whole core for that null each time
      if (capabilities().attach === "hc") return jsonResponse({ scroll: null });
      try {
        return jsonResponse({ scroll: await paneScrollInfo(paneId) });
      } catch (error) {
        return errorResponse(error);
      }
    }
    if (request.method !== "POST") return badRequest("method_not_allowed", "use GET or POST");
    const payload = await readJsonObject<{ pane_id?: unknown; offset_from_bottom?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.pane_id !== "string" || payload.pane_id.length === 0) return badRequest("missing_pane_id", "pane_id is required");
    if (!isCount(payload.offset_from_bottom)) return badRequest("invalid_offset", "offset_from_bottom must be a non-negative integer");
    try {
      return jsonResponse({ scroll: await paneScroll(payload.pane_id, payload.offset_from_bottom) });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/selection") {
    setRequestRoute(pathname);
    const paneId = url.searchParams.get("pane_id");
    if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
    const [anchorRow, anchorCol, cursorRow, cursorCol] = ["anchor_row", "anchor_col", "cursor_row", "cursor_col"]
      .map((name) => { const raw = url.searchParams.get(name); return raw === null || raw === "" ? NaN : Number(raw); });
    if (![anchorRow, anchorCol, cursorRow, cursorCol].every(isCount)) {
      return badRequest("invalid_range", "anchor_row, anchor_col, cursor_row and cursor_col must be non-negative integers");
    }
    try {
      const text = await paneSelectionRead(paneId, { row: anchorRow!, col: anchorCol! }, { row: cursorRow!, col: cursorCol! });
      return jsonResponse({ text });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/conversation/search") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const paneId = url.searchParams.get("pane_id");
    if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
    const query = url.searchParams.get("q") ?? "";
    const pattern = query.length > MAX_SEARCH_QUERY ? null : searchPattern(query);
    if (pattern === null) return badRequest("invalid_query", `q must hold a word and at most ${MAX_SEARCH_QUERY} characters`);
    const before = url.searchParams.get("before") ?? undefined;
    const historyId = url.searchParams.get("history_id") ?? undefined;
    try {
      const read = (page: ConversationPage) => agents.conversation(paneId, page);
      return jsonResponse(await searchConversationPages(read, pattern, { before, historyId }), 200, { "cache-control": "no-store" });
    } catch (error) {
      if (error instanceof HistoryChanged || error instanceof DevinHistoryChanged) return jsonResponse({ error: { code: "history_changed", message: error.message } }, 409);
      if (error instanceof ConversationReadPending) return jsonResponse({ error: { code: "conversation_read_pending", message: error.message } }, 503, { "cache-control": "no-store" });
      if (error instanceof ConversationUnavailable) return jsonResponse({ matches: [], cursor: null } satisfies ConversationSearchResponse, 200, { "cache-control": "no-store" });
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/conversation/tool-output") {
    setRequestRoute(pathname);
    const paneId = url.searchParams.get("pane_id");
    const ref = url.searchParams.get("ref");
    if (!paneId || !ref) return badRequest("missing_parameter", "pane_id and ref query parameters are required");
    try {
      const output = await toolOutput(paneId, ref, options.codexHome, options.opencodeDb, options.hermesHome, options.grokHome, options.museData);
      if (output === null) return jsonResponse({ error: { code: "output_not_found", message: "no such tool call in this pane's conversation" } }, 404);
      // a tool call's id names its output for good; OpenCode's ref names a place in a row it rewrites in place
      const cacheControl = (OPENCODE_TOOL_REF.test(ref) || /^grok:/.test(ref)) ? "private, no-store" : "private, max-age=86400, immutable";
      return new Response(output, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": cacheControl, "x-content-type-options": "nosniff" } });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/conversation/image") {
    setRequestRoute(pathname);
    const paneId = url.searchParams.get("pane_id");
    const ref = url.searchParams.get("ref");
    if (!paneId || !ref) return badRequest("missing_parameter", "pane_id and ref query parameters are required");
    try {
      const image = await conversationImage(paneId, ref, options.codexHome, options.opencodeDb, options.grokHome);
      if (image === null) return jsonResponse({ error: { code: "image_not_found", message: "no such image in this pane's conversation" } }, 404);
      // Claude and pi embed immutable bytes, omp, Grok and Copilot name a picture by its digest, and Agy by its step's
      // line digest (`agy-media:`, a file Agy writes once into the session's media/); Codex files and
      // OpenCode tool-image ordinals can change, and a Codex tool's picture (`codex-tool:`) loads with its row.
      const cacheControl = ref.startsWith("codex-") || ref.startsWith("opencode:") ? "private, no-store" : "private, max-age=86400, immutable";
      return new Response(image.bytes, { headers: { "content-type": image.mediaType, "cache-control": cacheControl, "x-content-type-options": "nosniff", "content-security-policy": FILE_POLICY } });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/summary") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const paneIds = [...new Set(url.searchParams.getAll("pane_id").filter((id) => id.trim() !== ""))];
    if (paneIds.length === 0) return badRequest("missing_pane_id", "pane_id query parameter is required");
    if (paneIds.length > PANE_SUMMARY_MAX_IDS) return badRequest("too_many_panes", `at most ${PANE_SUMMARY_MAX_IDS} pane_id values`);
    // no prototype: a pane id such as `__proto__` is a key like any other
    const summaries: PaneSummaries["summaries"] = Object.create(null);
    const deadline = Date.now() + PANE_SUMMARY_DEADLINE_MS;
    let leave = (): void => {};
    const gone = new Promise<"gone">((resolve) => { leave = () => resolve("gone"); });
    if (request.signal.aborted) leave(); else request.signal.addEventListener("abort", leave, { once: true });
    const store = summaryStoreFor(agents);
    const nowStart = Date.now();
    for (const [paneId, entry] of store.cache) if (nowStart - entry.settledAt >= PANE_SUMMARY_KEEP_MS) store.cache.delete(paneId);
    const results = new Array<PaneSummary | null | undefined>(paneIds.length);
    let nextIndex = 0;
    try {
      const worker = async (): Promise<void> => {
        for (;;) {
          if (request.signal.aborted) return;
          const index = nextIndex;
          if (index >= paneIds.length) return;
          const now = Date.now();
          const left = deadline - now;
          if (left <= 0) return;
          nextIndex = index + 1;
          const paneId = paneIds[index]!;
          const cached = store.cache.get(paneId);
          if (cached !== undefined) {
            if (now - cached.settledAt < PANE_SUMMARY_KEEP_MS) {
              store.cache.delete(paneId);
              store.cache.set(paneId, cached);
              results[index] = cached.value;
              continue;
            }
            store.cache.delete(paneId);
          }
          const running = store.reads.get(paneId);
          let entry: SummaryReadEntry;
          if (running !== undefined && now - running.startedAt < PANE_SUMMARY_DEADLINE_MS) entry = running;
          else {
            const started: SummaryReadEntry = {
              read: agents.conversation(paneId, { prompts: 1 })
                .then((conversation) => summaryOf(conversation.turns))
                .catch((error: unknown) => error instanceof ConversationUnavailable ? null : undefined)
                .then((value) => {
                  if (store.reads.get(paneId) === started) {
                    if (value !== undefined) cachePaneSummary(store, paneId, value, Date.now());
                    store.reads.delete(paneId);
                  }
                  return value;
                }),
              startedAt: now, waiting: 0, leftBehind: false,
            };
            store.reads.set(paneId, started);
            entry = started;
          }
          let timer: ReturnType<typeof setTimeout> | undefined;
          const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), Math.min(PANE_SUMMARY_PANE_MS, left)); });
          entry.waiting++;
          const summary = await Promise.race([entry.read, late, gone]);
          entry.waiting--;
          clearTimeout(timer);
          if (summary === "late" || summary === "gone") entry.leftBehind = true;
          if (summary === "gone") return;
          if (summary === "late" || summary === undefined) continue;
          results[index] = summary;
        }
      };
      await Promise.all(Array.from({ length: Math.min(PANE_SUMMARY_CONCURRENCY, paneIds.length) }, () => worker()));
    } finally {
      request.signal.removeEventListener("abort", leave);
    }
    for (let i = 0; i < paneIds.length; i++) if (results[i] !== undefined) summaries[paneIds[i]!] = results[i]!;
    const skipped = nextIndex < paneIds.length ? paneIds.slice(nextIndex) : undefined;
    return jsonResponse({ server_time: new Date().toISOString(), summaries, skipped } satisfies PaneSummaries, 200, { "cache-control": "no-store" });
  }

  if (pathname === "/api/pane/conversation") {
    setRequestRoute(pathname);
    const paneId = url.searchParams.get("pane_id");
    if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
    const page = {
      before: url.searchParams.get("before") ?? undefined,
      since: url.searchParams.get("since") ?? undefined,
      from: url.searchParams.get("from") ?? undefined,
      history_id: url.searchParams.get("history_id") ?? undefined,
      prompts: pagePromptsOf(url.searchParams.get("prompts")),
    };
    try {
      const { version, ...conversation } = await agents.conversation(paneId, page);
      conversationDiagnostics.recovered(paneId, requestIdContext.getStore()?.id);
      // local patch 29: the conversation and the Codex process it was read with, for a passing failure to come (codex-hold.ts)
      if (conversation.source === "codex-transcript") await noteCodexConversation(paneId, conversation.history_id).catch(() => undefined);
      // The live extension knows the current window and fill, which the session file does not record together.
      // Only read omp's status bar if its extension has never reported. An unknown sample leaves the file as-is.
      const kind = conversation.source === "omp-transcript" ? "omp" : conversation.source === "omo-transcript" ? "omo"
        : conversation.source === "pi-transcript" ? "pi" : null;
      let context = kind === null ? undefined : options.approvals?.contextOf(paneId, kind);
      if (kind === "omp" && context === undefined) {
        const screen = await ompScreenContext(paneId);
        // A report can arrive during the screen RPCs. Even a report of unknown beats the screen.
        const reported = options.approvals?.contextOf(paneId, kind);
        context = reported === undefined ? screen : reported;
      }
      context ??= null;
      const answer = context === null ? conversation
        : { ...conversation, metadata: { ...(conversation.metadata ?? { model: null, reasoning_effort: null }), context } };
      // no-store keeps the browser's own cache out of it, so the chat sees the 304.
      const etag = `W/"${version}${context === null ? "" : `-ctx${context.used}:${context.window}`}"`;
      const serverTime = new Date().toISOString();
      const headers = { etag, "cache-control": "no-store", "x-server-time": serverTime };
      if (request.headers.get("if-none-match")?.replace(/^W\//, "") === etag.slice(2)) return new Response(null, { status: 304, headers });
      return jsonResponse({ ...answer, server_time: serverTime }, 200, headers);
    } catch (error) {
      if (error instanceof HistoryChanged || error instanceof DevinHistoryChanged) return jsonResponse({ error: { code: "history_changed", message: error.message } }, 409);
      if (error instanceof ConversationReadPending) {
        conversationDiagnostics.unavailable(paneId, error, requestIdContext.getStore()?.id);
        return jsonResponse({ error: { code: "conversation_read_pending", message: error.message } }, 503, { "cache-control": "no-store" });
      }
      if (error instanceof ConversationUnavailable) {
        conversationDiagnostics.unavailable(paneId, error, requestIdContext.getStore()?.id);
        const recovery = page.history_id !== undefined && copilotRecoverable(error.diagnostic) ? { recovery: "waiting" } : {};
        const unavailable = await paneReason(paneId, unavailableReason(error));
        const hold = unavailable === "not_found" ? await codexHold(paneId).catch(() => null) : null;
        return jsonResponse({ source: "scrollback", turns: [], ...recovery, ...(error.hint ? { hint: error.hint } : {}), ...(unavailable ? { unavailable } : {}), ...(error.screen ? { metadata: error.screen, screen: true } : {}), ...(hold ? { codex_hold: hold } : {}) });
      }
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/input" || pathname === "/api/pane/keys") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ pane_id?: string; text?: string; keys?: string[] }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.pane_id !== "string" || !payload.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required");
    const paneId = payload.pane_id;
    try {
      if (pathname === "/api/pane/input") {
        if (typeof payload.text !== "string") return badRequest("missing_text", "text is required");
        const refusal = await agents.send(paneId, { text: payload.text }, options);
        if (refusal === "rewind_dialog_open") return conflictResponse(refusal, CLAUDE_REWIND_OPEN_MESSAGE);
      } else {
        const keys = payload.keys;
        if (!Array.isArray(keys) || !keys.every(key => typeof key === "string")) return badRequest("missing_keys", "keys must be an array");
        if (keys.length === 1 && keys[0] === "ctrl+c") await agents.interrupt(paneId, options);
        else await agents.send(paneId, { keys }, options);
      }
      invalidatePaneSummary(agents, paneId);
      return jsonResponse({ ok: true });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/close") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ pane_id?: string }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.pane_id !== "string" || !payload.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required");
    try {
      await agents.sessions.close({ paneId: payload.pane_id });
      invalidatePaneSummary(agents, payload.pane_id);
      options.broadcastAll?.({ type: "session-changed" });
      return jsonResponse({ ok: true });
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/layout/ratio") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ tab_id?: unknown; path?: unknown; ratio?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.tab_id !== "string" || !payload.tab_id.trim()) return badRequest("missing_tab_id", "tab_id is required");
    if (!Array.isArray(payload.path) || !payload.path.every((step) => typeof step === "boolean")) return badRequest("invalid_path", "path must be an array of booleans");
    if (typeof payload.ratio !== "number" || !Number.isFinite(payload.ratio) || payload.ratio < 0.1 || payload.ratio > 0.9) return badRequest("invalid_ratio", "ratio must be a number from 0.1 to 0.9");
    try {
      await layoutSetSplitRatio(payload.tab_id, payload.path, payload.ratio);
      return jsonResponse({ ok: true });
    } catch (error) { return errorResponse(error); }
  }

  // a pane put beside another pane, of its own tab or another one (client.ts `paneMoveBeside`): herdr's
  // focus stays where it was, and the layout reaches every client as a swap's does, through layout.updated
  if (pathname === "/api/pane/move") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ pane_id?: unknown; target_pane_id?: unknown; side?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.pane_id !== "string" || !payload.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required");
    if (typeof payload.target_pane_id !== "string" || !payload.target_pane_id.trim()) return badRequest("invalid_target_pane_id", "target_pane_id must be a non-empty string");
    if (!isPaneDirection(payload.side)) return badRequest("invalid_side", "side must be left, right, up or down");
    try {
      const move = await paneMoveBeside(payload.pane_id, payload.target_pane_id, payload.side);
      return layoutResponse({ ok: true, changed: move.changed, reason: move.reason } satisfies PaneMoved);
    } catch (error) {
      return errorResponse(error);
    }
  }

  // herdr's own layout operations, as its TUI has them: prefix+v and prefix+- (split), prefix+z
  // (zoom), prefix+shift+hjkl (swap), its resize mode, and pane clear. Explicit swaps also restore
  // herdr's prior focus; the browser's rearrangement must not select another workspace there. No
  // answer carries the layout: a new pane reaches every client through the collector's
  // pane.created subscription and a moved border, zoom or swap through its layout.updated one,
  // both as session-changed, the same way the TUI's own changes do.
  if (pathname === "/api/pane/split" || pathname === "/api/pane/zoom" || pathname === "/api/pane/swap" || pathname === "/api/pane/resize" || pathname === "/api/pane/clear" || pathname === "/api/pane/focus") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ pane_id?: unknown; direction?: unknown; target_pane_id?: unknown; focus?: unknown; mode?: unknown; amount?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.pane_id !== "string" || !payload.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required");
    const paneId = payload.pane_id;
    try {
      if (pathname === "/api/pane/focus") {
        await paneFocus(paneId);
        return jsonResponse({ ok: true });
      }
      if (pathname === "/api/pane/split") {
        if (payload.direction !== "right" && payload.direction !== "down") return badRequest("invalid_direction", "direction must be right or down");
        if (payload.focus !== undefined && typeof payload.focus !== "boolean") return badRequest("invalid_focus", "focus must be a boolean");
        const pane = await paneSplit(paneId, payload.direction, payload.focus === true);
        return jsonResponse({ ok: true, pane } satisfies PaneSplit);
      }
      if (pathname === "/api/pane/zoom") {
        if (payload.mode !== undefined && payload.mode !== "toggle" && payload.mode !== "on" && payload.mode !== "off") return badRequest("invalid_mode", "mode must be toggle, on or off");
        const zoom = await paneZoom(paneId, payload.mode ?? "toggle");
        return layoutResponse({ ok: true, zoomed: zoom.zoomed, changed: zoom.changed, reason: zoom.reason } satisfies PaneZoomed);
      }
      if (pathname === "/api/pane/clear") {
        await paneClear(paneId);
        return jsonResponse({ ok: true });
      }
      if (pathname === "/api/pane/swap") {
        if (payload.target_pane_id !== undefined && payload.direction !== undefined) return badRequest("invalid_pane_swap", "provide exactly one of direction or target_pane_id");
        if (payload.target_pane_id !== undefined) {
          if (typeof payload.target_pane_id !== "string" || !payload.target_pane_id.trim()) return badRequest("invalid_target_pane_id", "target_pane_id must be a non-empty string");
        } else if (!isPaneDirection(payload.direction)) return badRequest("invalid_direction", "direction must be left, right, up or down");
        const swap = typeof payload.target_pane_id === "string"
          ? await paneSwapWith(paneId, payload.target_pane_id)
          : await paneSwap(paneId, payload.direction as PaneDirection);
        return layoutResponse({ ok: true, changed: swap.changed, reason: swap.reason, target_pane_id: swap.target_pane_id } satisfies PaneSwapped);
      }
      if (!isPaneDirection(payload.direction)) return badRequest("invalid_direction", "direction must be left, right, up or down");
      // a share of the split the border belongs to, as herdr counts it, and no more than the
      // half herdr would quietly cap it to (packages/protocol/protocol.ts); its own default when absent
      if (payload.amount !== undefined && !(typeof payload.amount === "number" && Number.isFinite(payload.amount) && payload.amount > 0 && payload.amount <= 0.5)) {
        return badRequest("invalid_amount", "amount must be a number above 0 and at most 0.5");
      }
      const resize = await paneResize(paneId, payload.direction, payload.amount);
      return layoutResponse({ ok: true, changed: resize.changed, reason: resize.reason } satisfies PaneResized);
    } catch (error) {
      return errorResponse(error);
    }
  }

  if (pathname === "/api/pane/image") {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    let payload: { pane_id?: string; content_type?: string; data_base64?: string; name?: string };
    try {
      payload = JSON.parse(await readImageBody(request)) as typeof payload;
    } catch (error) {
      if (error instanceof PasteImageError) return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
      return badRequest("invalid_json", "request body must be JSON");
    }
    if (!isJsonObject(payload)) return badRequest("invalid_body", "request body must be a JSON object");
    if (typeof payload.pane_id !== "string" || !payload.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required");
    if ((payload.content_type !== undefined && typeof payload.content_type !== "string")
      || (payload.data_base64 !== undefined && typeof payload.data_base64 !== "string")
      || (payload.name !== undefined && typeof payload.name !== "string")) {
      return badRequest("invalid_image", "content_type, data_base64 and name must be strings");
    }
    try {
      const path = await savePaneImage({
        paneId: payload.pane_id,
        contentType: payload.content_type ?? "",
        dataBase64: payload.data_base64 ?? "",
        name: payload.name,
      });
      return jsonResponse({ ok: true, path });
    } catch (error) {
      if (error instanceof PasteImageError) {
        return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
      }
      return errorResponse(error);
    }
  }
  return null;
}

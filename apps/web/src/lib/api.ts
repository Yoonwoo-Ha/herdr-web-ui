import { beginSessionMove, currentCodexTarget, namesSession, paneKey, sessionNow } from "./liveSessions.ts";
import type { SeenFinish, SeenPresentation } from "../../../../packages/protocol/seen.ts";
import { resumeConnectionTraces } from "./connectionTrace.ts";
import type { SystemReport } from "../../../../packages/protocol/system.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { parseSystemReport } from "./systemReport.ts";
import { parseRelayUsage } from "./relayUsage.ts";
import { otherPcServer } from "./relay/otherPcs.ts";
import { LOCAL_MACHINE, machinePath } from "../../../../packages/protocol/machines.ts";
import type { ConversationResponse, InteractivePrompt, DeviceKind, PaneDirection, PaneReadResult, RelayUsage, SlashCommand, SplitPaneDirection } from "../../../../packages/protocol/protocol.ts";
import type { TelemetryChange, TelemetryStatus } from "../../../../packages/protocol/telemetry.ts";
import { MAX_ATTACHMENT_BYTES } from "../../../../packages/protocol/attachments.ts";
import { uploadableImage } from "./composerImageMime.ts";
import { t } from "./i18n.ts";
import { chatReadDeadlineMs, withChatReadDeadline } from "./chatReadDeadline.ts";
import { movingHerdrFocus } from "./followFocus.ts";
import { observeWaitingClock, waitingKey } from "./sentWaiting.ts";
import { host } from "./host.ts";
import { ApiError, conversationUrl, type ConversationPage } from "@ovis/sdk/host";

export const { getJson, postJson, sendJson, errorFrom } = host.http;

export const {
  fetchUsageLoginProviders, fetchUsageLoginAccounts, followUsageLogin, fetchUsageLoginPrompt, sendUsageLoginCode,
  cancelUsageLogin, startUsageLogin, fetchUsage, fetchSharedUsage, removeUsageAccount, restoreUsageAccount, fetchStatusline,
  setStatusline, cliProxyRequest, fetchUpdateStatus, fetchUpdateNotes, fetchInstalledNotes, requestUpdate,
  fetchHerdrUpdate, switchRuntime, fetchMoveSuggestion, answerMoveSuggestion, startMove, stopMovePane,
  prepareStopAll, confirmStopAll, prepareEndPrevious, confirmEndPrevious, reopenMoveAgents, installHerdrCore,
  cancelMove, requestHerdrUpdate, fetchPreferences, savePreferences, fetchVoiceStatus, fetchAlertWebhook,
  saveAlertWebhook, removeAlertWebhook, testAlertWebhook, saveVoiceConfig,
} = host.settings;

export const {
  fetchRemoteAccess, serveOnTailscale, openTailscaleApp, fetchPortal, requestPortal, issuePortalInvite,
  fetchRelay, requestRelayDirect, requestRelayOffer, requestRelayCode, cancelRelayCode, requestRelayLink,
  closeRelayLink, fetchOwnJoins, fetchListReason, decideOwnJoin, decideRelayPairing, openConfirmPage,
  declinePendingKey, fetchHealth, fetchDevices, startPairing, endPairing, renameDevice, markJoinSeen,
  fetchTailnetNodes, blockTailnetNodes, answerTailnetNode, revokeDevice, revokeAllDevices, signOut,
  signOutOfPortal, fetchPushKey, registerPushSubscription, unregisterPushSubscription, sendTestPush,
  fetchPushSubscriptionStatus,
} = host.access;

export const {
  fetchBridgeHealth, fetchMachines, verifySourceBoot, securityNoticeSeen, machineRequest, askMachineRetry,
  findSshCandidates, findTailnetPcs, addAddressPc, openAccountPc, closeAccountPc, accountPcSigns,
  answerAccountPcSign, checkAccountPcs, startAccountPc, pairAccountPc, startMachineSetup, fetchMachineSetup,
  answerMachineSetup, startPcInstall, fetchPcInstall,
} = host.machines;

export const {
  fetchSession, searchPaneConversation, fetchPluginActions, runPluginAction, fetchPluginActionStatus,
  fetchPaneScroll, scrollPane, findPane, fetchPaneSelection, closePane, focusPane, fetchPaneModel,
  fetchAgentModels, changePaneModel, renamePane, renameAgent, zoomPane, swapPane, setSplitRatio, resizePane,
  clearPane, fetchAgentKinds, fetchAgentCatalog, startAgentInstall, fetchIntegrations, fetchAgentSkills, changeAgentSkills, fetchAgentCommands,
  fetchPaneOmoActivity, fetchPaneBackgroundAgent, fetchPaneArtifacts, fetchPaneBtw, askSideQuestion,
  closeSideQuestion, fetchPanePlan, fetchPaneFiles, fetchPaneDocuments, answerPanePrompt,
} = host.panes;

// the move's answer, body included, within this or not at all: Settings > Runtime holds the herdr-core row's step on it
const MOVE_PLAN_DEADLINE_MS = 15_000;

export async function fetchMovePlan(signal?: AbortSignal): Promise<MovePlanResponse> {
  try {
    return await withChatReadDeadline((bounded) => host.settings.fetchMovePlan(bounded), MOVE_PLAN_DEADLINE_MS, signal);
  } catch (error) {
    // the move dialog shows this error as it is: the deadline's words are the move's, not chat's
    if (error instanceof DOMException && error.name === "TimeoutError") throw new DOMException(t("The move's details did not come in time. Try again."), "TimeoutError");
    throw error;
  }
}

/**
 * A server that predates it (404) or a watching device (403) keeps the read to this browser; one that
 * predates `presented` ignores it.
 */
export async function shareSeen(finish: SeenFinish, presented?: SeenPresentation): Promise<void> {
  // another PC the hosted app opens itself (relay/otherPcs.ts) is told on its own session, of its own pane
  const other = otherPcServer(finish.pc) !== null;
  return host.panes.shareSeen(other ? { ...finish, pc: LOCAL_MACHINE } : finish, presented, other ? finish.pc : LOCAL_MACHINE);
}

const telemetryStatusListeners = new Set<(status: TelemetryStatus | null) => void>();

export function onTelemetryStatus(listener: (status: TelemetryStatus | null) => void): () => void {
  telemetryStatusListeners.add(listener);
  return () => { telemetryStatusListeners.delete(listener); };
}

function toldTelemetryStatus<T extends TelemetryStatus | null>(status: T): T {
  for (const listener of telemetryStatusListeners) listener(status);
  return status;
}

export async function fetchSystem(machineId = "local", signal?: AbortSignal): Promise<SystemReport> {
  const report = parseSystemReport(await host.settings.fetchSystem(machineId, signal));
  if (report === null) throw new ApiError(machinePath(machineId, "system"), 502, t("The other PC's answer could not be read"), "remote_response_invalid");
  return report;
}

/** What the PC `machineId` sent and received through the relay, as that PC counted itself. */
export async function fetchRelayUsage(machineId = "local", signal?: AbortSignal): Promise<RelayUsage> {
  const usage = parseRelayUsage(await host.access.fetchRelayUsage(machineId, signal));
  if (usage === null) throw new ApiError(machinePath(machineId, "relay/usage"), 502, t("The other PC's answer could not be read"), "remote_response_invalid");
  return usage;
}

/** PCs whose herdr rejected `recent_unwrapped`: an older herdr, read row by row from then on. */
const wrappedOnly = new Set<string>();

/**
 * GET /api/pane/read as the chat view reads it: herdr's own scrollback (up to
 * `lines`), ANSI-stripped text. herdr owns scrollback — the attach stream cannot
 * serve history, so the transcript reads it back instead. `recent_unwrapped`
 * rejoins the rows the terminal soft-wrapped, so a line reflows to the chat's
 * width instead of breaking where the pty's columns ended.
 */
export async function fetchPaneTranscript(paneId: string, lines: number, machineId = "local", signal?: AbortSignal): Promise<PaneReadResult> {
  const read = async (source: "recent" | "recent_unwrapped"): Promise<PaneReadResult> => {
    return withChatReadDeadline((bounded) => host.panes.readTranscript(paneId, lines, source, machineId, bounded), chatReadDeadlineMs(machineId), signal);
  };
  if (wrappedOnly.has(machineId)) return read("recent");
  try {
    return await read("recent_unwrapped");
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "invalid_request") throw error;
    wrappedOnly.add(machineId);
    return read("recent");
  }
}

export type ConversationPageQuery = ConversationPage & {
  history_id?: string | undefined;
  fresh?: boolean;
  signal?: AbortSignal | undefined;
};

/**
 * The last answer per newest-page conversation URL and its ETag. The chat reads it again on
 * every transcript push (at most every 2s), every send and status edge, and a 10s backstop
 * (2s without pushes),
 * and a newest page can be megabytes: an unchanged one comes back as a bodyless 304,
 * and the chat gets the very same object back, which tells it nothing changed.
 */
interface ConversationAnswer {
  etag: string;
  body: ConversationResponse;
  bytes: number;
  pane: string;
  session: string | undefined;
}

const conversationAnswers = new Map<string, ConversationAnswer>();
export const CONVERSATION_ANSWERS_KEPT = 24;
/** …and this much of them: enough for the panes of ten open tabs at the default page size. */
export const CONVERSATION_ANSWERS_BYTES = 64 * 1024 * 1024;
export const CONVERSATION_ANSWER_MAX_BYTES = 8 * 1024 * 1024;
const pinnedConversations = new Set<string>();

/**
 * `String.length` counts UTF-16 code units, which under-reports CJK and emoji by up to three times;
 * a page's cap is bytes.
 */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    // a well-formed pair is four bytes as one character; a lone surrogate is escaped by JSON.stringify
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * The body a cache entry carries: the server's own count when it sends one for the body as it is,
 * else the JSON we parsed. A compressed answer's length counts the bytes on the wire, not these.
 */
export function conversationAnswerBytes(body: ConversationResponse, contentLength: string | null, contentEncoding: string | null = null): number {
  const declared = Number(contentLength);
  const identity = contentEncoding === null || contentEncoding.trim().toLowerCase() === "identity";
  if (identity && Number.isFinite(declared) && declared > 0) return declared;
  return utf8Length(JSON.stringify(body) ?? "");
}

/**
 * The pane, not its URL, is what is pinned: the chat reads its newest page at the page size the
 * setting names, so a pin taken on the URL alone would never match the entry the open pane actually holds.
 */
function trimConversationAnswers(keep: string): void {
  let total = 0;
  for (const answer of conversationAnswers.values()) total += answer.bytes;
  const over = (): boolean => conversationAnswers.size > CONVERSATION_ANSWERS_KEPT || total > CONVERSATION_ANSWERS_BYTES;
  while (over()) {
    let victim: string | undefined;
    for (const [url, answer] of conversationAnswers) {
      if (url === keep) continue;
      if (!pinnedConversations.has(answer.pane)) { victim = url; break; }
      victim ??= url;
    }
    if (victim === undefined) break;
    total -= conversationAnswers.get(victim)!.bytes;
    conversationAnswers.delete(victim);
  }
}

export function paneSessionsMoving(machineId: string): void {
  beginSessionMove(machineId);
  for (const [url, pressed] of pressReads) if (pressed.pane.startsWith(paneKey("", machineId))) pressReads.delete(url);
}

function currentAnswer(url: string, pane: string): ConversationAnswer | undefined {
  const answer = conversationAnswers.get(url);
  if (answer === undefined || answer.session === sessionNow(pane)) return answer;
  conversationAnswers.delete(url);
  return undefined;
}

export function pinPaneConversation(paneId: string, machineId = "local"): void {
  pinnedConversations.add(paneKey(paneId, machineId));
}

export function unpinPaneConversation(paneId: string, machineId = "local"): void {
  pinnedConversations.delete(paneKey(paneId, machineId));
}

export function peekPaneConversation(paneId: string, machineId = "local", prompts?: number): ConversationResponse | undefined {
  const answer = conversationAnswers.get(conversationUrl(paneId, machineId, prompts === undefined ? {} : { prompts }));
  // A replacement Grok process can inherit the same terminal key while only the host knows its session.
  if (answer?.body.source === "grok-transcript" && !namesSession(paneId, machineId)) return undefined;
  return answer?.session === sessionNow(paneKey(paneId, machineId)) ? answer?.body : undefined;
}

interface PressRead { at: number; pane: string; session: string | undefined; controller: AbortController; read: Promise<ConversationResponse>; answer?: ConversationResponse }
const pressReads = new Map<string, PressRead>();
export const PRESS_READ_MS = 1000;
const lastNewestRead = new Map<string, number>();
let newestReads = 0;

/**
 * Starts the first read of a chat that a press is about to open (a tab or a sidebar row, before
 * the pick renders), with the query ChatView's mount read sends. Sent at the press, it answers
 * before the herdr calls the pick sets off, which herdr 0.9.0 holds about 250 ms when they overlap.
 * A pane whose chat is mounted (pinned: shown, or kept in the tab cache) reads it itself, so
 * nothing starts for it.
 */
export function prefetchPaneConversation(paneId: string, machineId: string, prompts: number): void {
  const pane = paneKey(paneId, machineId);
  if (pinnedConversations.has(pane) || !namesSession(paneId, machineId)) return;
  const url = conversationUrl(paneId, machineId, { prompts });
  if (pressReads.has(url)) return;
  const cached = currentAnswer(url, pane)?.body;
  const historyId = cached?.source === "scrollback" ? undefined : cached?.history_id;
  const controller = new AbortController();
  const pressed: PressRead = { controller, at: performance.now(), pane, session: sessionNow(pane), read: fetchPaneConversation(paneId, machineId, { prompts, history_id: historyId, fresh: true, signal: controller.signal }) };
  pressed.read.then((answer) => { pressed.answer = answer; }, () => { if (pressReads.get(url) === pressed) pressReads.delete(url); });
  pressReads.set(url, pressed);
  setTimeout(() => { if (pressReads.get(url) === pressed) pressReads.delete(url); }, PRESS_READ_MS);
}

export async function fetchPaneConversation(paneId: string, machineId = "local", page: ConversationPageQuery = {}): Promise<ConversationResponse> {
  return readPaneConversation(paneId, machineId, page, false);
}

async function readPaneConversation(paneId: string, machineId: string, page: ConversationPageQuery, retried: boolean): Promise<ConversationResponse> {
  if (page.signal?.aborted) throw page.signal.reason ?? new DOMException("The read was cancelled.", "AbortError");
  const url = conversationUrl(paneId, machineId, page);
  const pane = paneKey(paneId, machineId);
  const session = sessionNow(pane);
  const codex = currentCodexTarget(paneId, machineId);
  const polled = page.before === undefined;
  const pressed = polled ? pressReads.get(url) : undefined;
  if (pressed !== undefined) {
    pressReads.delete(url);
    if (performance.now() - pressed.at < PRESS_READ_MS && pressed.session === session && namesSession(paneId, machineId)) {
      if (pressed.answer !== undefined) return { ...pressed.answer };
      const abort = () => pressed.controller.abort(page.signal?.reason);
      page.signal?.addEventListener("abort", abort, { once: true });
      try {
        const answer = await pressed.read;
        if (page.signal?.aborted) throw page.signal.reason ?? new DOMException("The read was cancelled.", "AbortError");
        return answer;
      }
      finally { page.signal?.removeEventListener("abort", abort); }
    }
  }
  const plain = polled && page.from !== undefined ? conversationUrl(paneId, machineId, page.prompts === undefined ? {} : { prompts: page.prompts }) : undefined;
  const read = ++newestReads;
  if (polled) lastNewestRead.set(url, read);
  if (plain !== undefined) lastNewestRead.set(plain, read);
  const known = polled ? currentAnswer(url, pane) : undefined;
  const { response, body } = await withChatReadDeadline(async (signal) => {
    const response = await host.panes.readPage(url, { signal, historyId: page.history_id, etag: known?.etag });
    const received = performance.now(), receivedWall = Date.now();
    if (response.status === 304 && known) {
      observeWaitingClock(waitingKey(machineId, paneId), response.headers.get("x-server-time"), received, receivedWall, true);
      return { response, body: known.body };
    }
    if (!response.ok) throw await errorFrom(url, response);
    const body = (await response.json()) as ConversationResponse;
    observeWaitingClock(waitingKey(machineId, paneId), response.headers.get("x-server-time") ?? body.server_time, received, receivedWall);
    return { response, body };
  }, chatReadDeadlineMs(machineId), page.signal).catch((cause: unknown) => {
    if (polled && lastNewestRead.get(url) === read) lastNewestRead.delete(url);
    if (plain !== undefined && lastNewestRead.get(plain) === read) lastNewestRead.delete(plain);
    if (cause instanceof ApiError && cause.status === 409 && sessionNow(pane) === session) {
      for (const [cached, answer] of conversationAnswers) if (cached === url || answer.pane === pane) conversationAnswers.delete(cached);
    }
    throw cause;
  });
  const ownsPlain = plain !== undefined && lastNewestRead.get(plain) === read;
  if (ownsPlain) lastNewestRead.delete(plain);
  const ownsUrl = polled && lastNewestRead.get(url) === read;
  if (ownsUrl) lastNewestRead.delete(url);
  if (page.signal?.aborted) throw page.signal.reason ?? new DOMException("The read was cancelled.", "AbortError");
  if (codex !== currentCodexTarget(paneId, machineId)) throw new DOMException("The Codex conversation changed.", "AbortError");
  if (sessionNow(pane) !== session) return polled && !retried ? readPaneConversation(paneId, machineId, { prompts: page.prompts, fresh: true, signal: page.signal }, true) : body;
  if (polled && !ownsUrl) return response.status === 304 && page.fresh ? { ...body } : body;
  if (response.status === 304 && known) {
    conversationAnswers.delete(url);
    conversationAnswers.set(url, known);
    return page.fresh ? { ...known.body } : body;
  }
  const etag = response.headers.get("etag");
  if (!polled || body.recovery === "waiting") return body;
  conversationAnswers.delete(url);
  if (etag !== null) {
    const bytes = conversationAnswerBytes(body, response.headers.get("content-length"), response.headers.get("content-encoding"));
    if (bytes <= CONVERSATION_ANSWER_MAX_BYTES) {
      const answer = { etag, body, bytes, pane, session };
      conversationAnswers.set(url, answer);
      if (plain !== undefined && ownsPlain) {
        conversationAnswers.delete(plain);
        conversationAnswers.set(plain, answer);
      }
      trimConversationAnswers(url);
    }
  }
  return body;
}

function base64FromBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

const megabytes = (bytes: number): string => `${Math.ceil((bytes / (1024 * 1024)) * 10) / 10} MB`;

export class AttachmentTooLargeError extends Error {
  readonly fileName: string;
  readonly size: number;

  constructor(fileName: string, size: number) {
    super(t("Too large to attach: {name} ({size}). A file can be up to {limit}.", { name: fileName, size: megabytes(size), limit: megabytes(MAX_ATTACHMENT_BYTES) }));
    this.name = "AttachmentTooLargeError";
    this.fileName = fileName;
    this.size = size;
  }
}

export function assertAttachable(file: Blob): void {
  if (file.size > MAX_ATTACHMENT_BYTES) throw new AttachmentTooLargeError(file instanceof File && file.name ? file.name : file.type || "file", file.size);
}

/** Any file: an image is stored as a paste, anything else under its own (sanitised) name. */
export async function uploadPaneImage(paneId: string, file: Blob, machineId = "local"): Promise<string> {
  assertAttachable(file);
  const image = await uploadableImage(file);
  const data = base64FromBytes(new Uint8Array(await image.arrayBuffer()));
  return (await host.panes.uploadAttachment(paneId, data, image.type, machineId, image instanceof File ? image.name : undefined)).path;
}

export async function fetchPaneCommands(paneId: string, machineId = "local"): Promise<SlashCommand[]> {
  // a read that never answers would be shared by every later caller for good: it fails at a deadline instead,
  // past the 45 s the server waits for a scan before it answers 503 (apps/host/panes/commands.ts COMMANDS_WAIT_MS)
  return withChatReadDeadline((signal) => host.panes.fetchPaneCommands(paneId, machineId, signal), 4 * chatReadDeadlineMs(machineId));
}

export async function fetchPanePrompt(paneId: string, machineId = "local"): Promise<InteractivePrompt | null> {
  return (await fetchPanePromptState(paneId, machineId)).prompt;
}

export function fetchPanePromptState(paneId: string, machineId = "local", signal?: AbortSignal) {
  return withChatReadDeadline((bounded) => host.panes.fetchPanePromptState(paneId, machineId, bounded), chatReadDeadlineMs(machineId), signal);
}

export function splitPane(paneId: string, direction: SplitPaneDirection, focus = false, machineId = "local") {
  const request = host.panes.splitPane(paneId, direction, focus, machineId);
  return focus ? movingHerdrFocus(machineId, request) : request;
}

export function swapPaneWith(paneId: string, targetPaneId: string, machineId = "local") {
  return movingHerdrFocus(machineId, host.panes.swapPaneWith(paneId, targetPaneId, machineId));
}

export function movePaneBeside(paneId: string, targetPaneId: string, side: PaneDirection, machineId = "local") {
  return movingHerdrFocus(machineId, host.panes.movePaneBeside(paneId, targetPaneId, side, machineId));
}

export async function authenticate(token: string): Promise<void> {
  await host.access.authenticate(token);
  resumeConnectionTraces();
}

export async function pairDevice(code: string, label: string, kind?: DeviceKind): Promise<void> {
  await host.access.pairDevice(code, label, kind);
  resumeConnectionTraces();
}

export function requestRelay(action: "start" | "stop" | "reset-identity") {
  return host.access.requestRelay(action, t("No answer"));
}

export async function fetchTelemetry() {
  return toldTelemetryStatus(await host.settings.fetchTelemetry());
}

export async function changeTelemetry(change: TelemetryChange, options?: { keepalive?: boolean }) {
  return toldTelemetryStatus(await host.settings.changeTelemetry(change, options));
}

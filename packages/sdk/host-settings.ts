import { parsePreferencesConflict, type PreferencesConflict, type PreferencesPut, type SharedPreferences } from "../protocol/preferences.ts";
import type { AlertWebhookSave, AlertWebhookView } from "../protocol/alert-webhook.ts";
import { MOVE_SUGGESTION_PATH, type MoveEndPreviousOffer, type MoveEndPreviousRequest, type MoveEndPreviousResponse, type MovePlanResponse, type MoveReopenRequest, type MoveReopenResponse, type MoveStartRequest, type MoveStopAllOffer, type MoveStopAllRequest, type MoveStopRequest, type MoveSuggestionFacts } from "../protocol/runtime-move.ts";
import { machinePath, type RuntimeName } from "../protocol/machines.ts";
import type { UpdateInstallRequest, StatuslineState, UsageReport } from "../protocol/protocol.ts";
import { readInstalledNotes, readUpdateNotes, type HerdrUpdateStatus, type InstalledNotes, type UpdateNotes, type UpdateRequest, type UpdateStatus } from "../protocol/update.ts";
import type { TelemetryChange, TelemetryStatus } from "../protocol/telemetry.ts";
import type { VoiceConfigUpdate, VoiceStatus } from "../protocol/voice.ts";
import type { UsageAccountRemoval, UsageLoginAccounts, UsageLoginCode, UsageLoginFollowed, UsageLoginPrompt, UsageLoginProvider, UsageLoginRequest, UsageLoginStarted } from "../protocol/usage-login.ts";
import { ApiError, type HostHttp } from "./host-http.ts";
import { USAGE_PROVIDERS_QUERY } from "./resource-requests.ts";

export class PreferencesConflictError extends ApiError {
  readonly current: SharedPreferences;

  constructor(url: string, conflict: PreferencesConflict) {
    super(url, 409, conflict.error.message, conflict.error.code);
    this.current = conflict.current;
  }
}

export function createSettingsRequests(http: HostHttp) {
  const { getJson, sendJson, apiFetch, errorFrom } = http;

  function fetchUsageLoginProviders(signal: AbortSignal): Promise<{ providers: readonly UsageLoginProvider[] }> {
    return getJson(`/api/usage/login?${USAGE_PROVIDERS_QUERY}`, { signal });
  }

  function fetchUsageLoginAccounts(provider: string, signal: AbortSignal): Promise<UsageLoginAccounts> {
    return getJson(`/api/usage/login?provider=${encodeURIComponent(provider)}`, { signal });
  }

  function followUsageLogin(request: Extract<UsageLoginRequest, { provider: "claude" | "codex" }>, signal: AbortSignal): Promise<UsageLoginFollowed> {
    return getJson<UsageLoginFollowed>("/api/usage/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...request, follow: true }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
  }

  function fetchUsageLoginPrompt(login: string, signal: AbortSignal): Promise<UsageLoginPrompt> {
    return getJson(`/api/usage/login/prompt?login=${encodeURIComponent(login)}&${USAGE_PROVIDERS_QUERY}`, { signal, cache: "no-store" });
  }

  async function sendUsageLoginCode(request: UsageLoginCode): Promise<void> {
    await sendJson("/api/usage/login/code", "POST", request);
  }

  /** A handoff must see a failure rather than start beside it. */
  async function cancelUsageLogin(login: string): Promise<void> {
    await sendJson("/api/usage/login/cancel", "POST", { login }, true);
  }

  function startUsageLogin(request: UsageLoginRequest, signal?: AbortSignal): Promise<UsageLoginStarted> {
    const timeout = AbortSignal.timeout(30_000);
    return getJson<UsageLoginStarted>("/api/usage/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }

  function fetchUsage(refresh = false, signal?: AbortSignal): Promise<UsageReport> {
    return getJson<UsageReport>(`/api/usage?${USAGE_PROVIDERS_QUERY}${refresh ? "&refresh=1" : ""}`, signal ? { signal } : undefined);
  }

  function fetchSharedUsage(machineId: string, refresh = false, signal?: AbortSignal): Promise<UsageReport> {
    return getJson<UsageReport>(`${machinePath(machineId, "usage/shared")}?${USAGE_PROVIDERS_QUERY}${refresh ? "&refresh=1" : ""}`, { cache: "no-store", ...(signal ? { signal } : {}) });
  }

  async function removeUsageAccount(account: string): Promise<void> {
    await sendJson("/api/usage/accounts", "DELETE", { account } satisfies UsageAccountRemoval);
  }

  async function restoreUsageAccount(account: string): Promise<void> {
    await sendJson("/api/usage/accounts", "POST", { account } satisfies UsageAccountRemoval);
  }

  function fetchStatusline(): Promise<StatuslineState> {
    return getJson<StatuslineState>("/api/usage/statusline", { cache: "no-store" });
  }

  async function setStatusline(enabled: boolean): Promise<StatuslineState> {
    return await (await sendJson("/api/usage/statusline", "POST", { enabled })).json() as StatuslineState;
  }

  /** Local server's CLIProxyAPI controls; secrets are only ever sent, never read back. */
  function cliProxyRequest<T>(path = "", init: RequestInit = {}): Promise<T> {
    return getJson<T>(`/api/cliproxy${path}`, { ...init, cache: "no-store", signal: init.signal ?? AbortSignal.timeout(60_000) });
  }

  function fetchUpdateStatus(): Promise<UpdateStatus> {
    return getJson<UpdateStatus>("/api/updates");
  }

  async function fetchUpdateNotes(): Promise<UpdateNotes> {
    return readUpdateNotes(await getJson<unknown>("/api/updates/notes"));
  }

  async function fetchInstalledNotes(): Promise<InstalledNotes> {
    return readInstalledNotes(await getJson<unknown>("/api/updates/installed"));
  }

  async function requestUpdate(request: UpdateRequest): Promise<void> {
    const url = `/api/updates/${request.command}`;
    const response = await apiFetch(url, request.command === "install"
      ? { method: "POST", headers: { "x-herdr-update": "1", "content-type": "application/json" }, body: JSON.stringify({ expected_revision: request.expected_revision } satisfies UpdateInstallRequest) }
      : { method: "POST", headers: { "x-herdr-update": "1" } });
    if (!response.ok) throw await errorFrom(url, response);
  }

  function fetchHerdrUpdate(): Promise<HerdrUpdateStatus> {
    return getJson<HerdrUpdateStatus>("/api/herdr/update");
  }

  async function switchRuntime(runtime: RuntimeName): Promise<void> {
    const url = "/api/runtime";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({ runtime }) });
    if (!response.ok) throw await errorFrom(url, response);
  }

  /** whether this PC's suggestion to move was answered, and whether a move was ever journaled here */
  async function fetchMoveSuggestion(signal?: AbortSignal): Promise<MoveSuggestionFacts> {
    return getJson<MoveSuggestionFacts>(MOVE_SUGGESTION_PATH, { cache: "no-store", ...(signal ? { signal } : {}) });
  }

  /** marks the suggestion answered on this PC; kept alive, so an answer given as the page goes still leaves */
  async function answerMoveSuggestion(signal?: AbortSignal): Promise<void> {
    const response = await apiFetch(MOVE_SUGGESTION_PATH, { method: "POST", keepalive: true, ...(signal ? { signal } : {}) });
    if (!response.ok) throw await errorFrom(MOVE_SUGGESTION_PATH, response);
  }

  async function startMove(revision: string): Promise<void> {
    const url = "/api/runtime/move";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({ revision } satisfies MoveStartRequest) });
    if (!response.ok) throw await errorFrom(url, response);
  }

  async function stopMovePane(paneId: string, command: string | null, force = false): Promise<void> {
    const url = "/api/runtime/move/stop";
    const body: MoveStopRequest = { pane_id: paneId, ...(command === null ? {} : { command }), ...(force ? { force: true } : {}) };
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify(body) });
    if (!response.ok) throw await errorFrom(url, response);
  }

  /** End all and move now, asked: the running commands it would end, under a token for exactly that list. */
  async function prepareStopAll(): Promise<MoveStopAllOffer> {
    const url = "/api/runtime/move/stop-all";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({} satisfies MoveStopAllRequest) });
    if (!response.ok) throw await errorFrom(url, response);
    return (await response.json()) as MoveStopAllOffer;
  }

  /** End all and move now, confirmed: refused when the panes changed since the offer, so the person is asked again. */
  async function confirmStopAll(token: string): Promise<void> {
    const url = "/api/runtime/move/stop-all";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({ token } satisfies MoveStopAllRequest) });
    if (!response.ok) throw await errorFrom(url, response);
  }

  /** The shells of this PC's earlier moves that a confirm may end, under a token for exactly those. */
  async function prepareEndPrevious(): Promise<MoveEndPreviousOffer> {
    const url = "/api/runtime/move/end-previous";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({} satisfies MoveEndPreviousRequest) });
    if (!response.ok) throw await errorFrom(url, response);
    return (await response.json()) as MoveEndPreviousOffer;
  }

  /** Ends the shells the token was given for: refused once they are no longer those, so the person is asked again. */
  async function confirmEndPrevious(token: string): Promise<MoveEndPreviousResponse> {
    const url = "/api/runtime/move/end-previous";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify({ token } satisfies MoveEndPreviousRequest) });
    if (!response.ok) throw await errorFrom(url, response);
    return (await response.json()) as MoveEndPreviousResponse;
  }

  /** Reopens in herdr the agents of the interrupted move shown, as shown: the server adds none and drops those no longer offered. */
  async function reopenMoveAgents(shown: MoveReopenRequest): Promise<MoveReopenResponse> {
    const url = "/api/runtime/move/reopen";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify(shown satisfies MoveReopenRequest) });
    if (!response.ok) throw await errorFrom(url, response);
    return (await response.json()) as MoveReopenResponse;
  }

  async function installHerdrCore(): Promise<void> {
    const url = "/api/runtime/move/install";
    const response = await apiFetch(url, { method: "POST", headers: { "x-herdr-update": "1" } });
    if (!response.ok) throw await errorFrom(url, response);
  }

  async function cancelMove(): Promise<void> {
    const url = "/api/runtime/move";
    const response = await apiFetch(url, { method: "DELETE", headers: { "x-herdr-update": "1" } });
    if (!response.ok) throw await errorFrom(url, response);
  }

  async function requestHerdrUpdate(): Promise<void> {
    const url = "/api/herdr/update";
    const response = await apiFetch(url, { method: "POST", headers: { "x-herdr-update": "1" } });
    if (!response.ok) throw await errorFrom(url, response);
  }

  async function fetchPreferences(): Promise<SharedPreferences | null> {
    try { return await getJson<SharedPreferences>("/api/preferences"); }
    catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; }
  }

  async function savePreferences(body: PreferencesPut, keepalive = false): Promise<SharedPreferences> {
    const url = "/api/preferences";
    const response = await apiFetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive });
    if (response.status === 409) {
      const conflict = parsePreferencesConflict(await response.clone().json().catch(() => null));
      if (conflict !== null) throw new PreferencesConflictError(url, conflict);
    }
    if (!response.ok) throw await errorFrom(url, response);
    return (await response.json()) as SharedPreferences;
  }

  async function fetchTelemetry(): Promise<TelemetryStatus | null> {
    try { return await getJson<TelemetryStatus>("/api/telemetry"); }
    catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; }
  }

  async function changeTelemetry(change: TelemetryChange, { keepalive = false }: { keepalive?: boolean } = {}): Promise<TelemetryStatus> {
    const url = "/api/telemetry";
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-herdr-update": "1" }, body: JSON.stringify(change), ...(keepalive ? { keepalive } : {}) });
    if (!response.ok) throw await errorFrom(url, response);
    return (await response.json()) as TelemetryStatus;
  }

  /** GET /api/voice: whether the server holds a key; the key itself never comes back. */
  async function fetchVoiceStatus(): Promise<VoiceStatus> {
    const response = await apiFetch("/api/voice", { cache: "no-store" });
    if (!response.ok) throw await errorFrom("/api/voice", response);
    return (await response.json()) as VoiceStatus;
  }

  /** Settings → Alerts → Also send to: the destination this PC also posts its alerts to, its URL or token masked. */
  function fetchAlertWebhook(): Promise<AlertWebhookView> {
    return getJson<AlertWebhookView>("/api/alerts/webhook", { cache: "no-store" });
  }

  async function saveAlertWebhook(save: AlertWebhookSave): Promise<AlertWebhookView> {
    const response = await apiFetch("/api/alerts/webhook", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(save) });
    if (!response.ok) throw await errorFrom("/api/alerts/webhook", response);
    return (await response.json()) as AlertWebhookView;
  }

  async function removeAlertWebhook(): Promise<void> {
    const response = await apiFetch("/api/alerts/webhook", { method: "DELETE" });
    if (!response.ok) throw await errorFrom("/api/alerts/webhook", response);
  }

  async function testAlertWebhook(): Promise<void> {
    const response = await apiFetch("/api/alerts/webhook/test", { method: "POST" });
    if (!response.ok) throw await errorFrom("/api/alerts/webhook/test", response);
  }

  /** PUT /api/voice/config: ApiError 409 `key_from_env` when the key comes from OVIS_OPENAI_API_KEY. */
  async function saveVoiceConfig(update: VoiceConfigUpdate): Promise<VoiceStatus> {
    const response = await apiFetch("/api/voice/config", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(update) });
    if (!response.ok) throw await errorFrom("/api/voice/config", response);
    return (await response.json()) as VoiceStatus;
  }

  function fetchMovePlan(signal: AbortSignal): Promise<MovePlanResponse> {
    return getJson("/api/runtime/move", { cache: "no-store", signal });
  }

  function fetchSystem(machineId: string, signal?: AbortSignal): Promise<unknown> {
    return getJson(machinePath(machineId, "system"), { cache: "no-store", ...(signal && { signal }) });
  }

  return {
    fetchUsageLoginProviders, fetchUsageLoginAccounts, followUsageLogin, fetchUsageLoginPrompt,
    sendUsageLoginCode, cancelUsageLogin, startUsageLogin, fetchUsage, fetchSharedUsage, removeUsageAccount, restoreUsageAccount,
    fetchStatusline, setStatusline, cliProxyRequest, fetchUpdateStatus, fetchUpdateNotes, fetchInstalledNotes,
    requestUpdate, fetchHerdrUpdate, switchRuntime, fetchMoveSuggestion, answerMoveSuggestion, startMove,
    stopMovePane, prepareStopAll, confirmStopAll, prepareEndPrevious, confirmEndPrevious, reopenMoveAgents,
    installHerdrCore, cancelMove, requestHerdrUpdate, fetchPreferences, savePreferences, fetchTelemetry,
    changeTelemetry, fetchVoiceStatus, fetchAlertWebhook, saveAlertWebhook, removeAlertWebhook, testAlertWebhook,
    saveVoiceConfig, fetchMovePlan, fetchSystem,
  };
}

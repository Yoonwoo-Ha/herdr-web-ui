import { isAgentBusy } from "./agent-status.ts";
import type { AgentStatus, PaneInfo, TabInfo } from "./runtime-api.ts";
import { MAX_LABEL_CHARS } from "./labels.ts";
import { HC_OTHER_WORKSPACE_ID, paneStorageId } from "./machines.ts";
import { shortPathTitle, stripPaneChrome } from "./pane-title.ts";
import { customTabLabel } from "./tab-name.ts";

export function shouldNotifyStatus(previous: AgentStatus | undefined, next: AgentStatus): boolean {
  if (previous === undefined) return false;
  if (previous === next) return false;
  return next === "blocked" || next === "done";
}

/**
 * How long a page counts as in use after the last key or pointer in it, while it is visible and has focus
 * (apps/web/src/lib/presence.ts): such a page holds back alerts, and one left open in front of nobody does not.
 */
export const PAGE_USE_LASTS_MS = 2 * 60_000;

export function alertStatus(status: AgentStatus, backgroundWorkRuns: boolean | undefined): AgentStatus {
  return backgroundWorkRuns === true && !isAgentBusy(status) ? "working" : status;
}

export function paneTitle(pane: Pick<PaneInfo, "pane_id" | "cwd" | "terminal_title" | "terminal_title_stripped"> & { title?: string | null | undefined }): string {
  const title = pane.terminal_title_stripped ?? pane.terminal_title;
  // an agent's own report of its title; herdr-core gives the terminal's as the pane's title too where there is none
  if (pane.title?.trim() && pane.title !== pane.terminal_title && pane.title !== pane.terminal_title_stripped) return pane.title;
  // herdr-core reports a title no program set as "": that is none, and the folder names the pane (#3231)
  return title?.trim() ? title : pane.cwd || pane.pane_id;
}

export function pushPaneTitle(pane: Parameters<typeof paneTitle>[0] & Pick<PaneInfo, "agent" | "label">): string {
  return pane.label?.trim() || shortPathTitle(stripPaneChrome(paneTitle(pane), pane.agent, true)) || shortPathTitle(pane.cwd ?? "") || pane.pane_id;
}

/**
 * The name the window (tab) holding a pane was given, or null while herdr names it by its place in
 * its workspace's row: an alert that names no window leaves two sessions of one project sending the same one.
 * herdr-core's "Other terminals" hold one terminal per tab, named after it (or its address): no window of its own.
 * A name longer than Ovis lets a tab have (herdr takes any) is cut there, to keep a push within its size: after `conceals`
 * took the secrets out, as half a one would not be known.
 */
export function paneWindowName(pane: Pick<PaneInfo, "tab_id" | "workspace_id">, tabs: readonly Pick<TabInfo, "tab_id" | "workspace_id" | "label" | "number">[], conceals = (name: string): string => name): string | null {
  if (pane.workspace_id === HC_OTHER_WORKSPACE_ID) return null;
  const row = tabs.filter((tab) => tab.workspace_id === pane.workspace_id);
  const place = row.findIndex((tab) => tab.tab_id === pane.tab_id);
  const label = place === -1 ? null : customTabLabel(row[place]!, place + 1), name = label === null ? null : conceals(label);
  const chars = name === null ? [] : [...name];
  return chars.length > MAX_LABEL_CHARS ? `${chars.slice(0, MAX_LABEL_CHARS - 1).join("")}…` : name;
}

/** A pane's name in an alert, with the window's own name when it has one: "distark_config · ovis". */
export function withWindowName(name: string, window: string | null): string {
  const own = name.trim();
  return window === null || window === own ? own : `${own} · ${window}`;
}

const STATUS_BODY: Readonly<Record<string, string>> = {
  blocked: "waiting for your input",
  done: "work finished",
};

export function statusNotificationBody(status: AgentStatus): string {
  return Object.hasOwn(STATUS_BODY, status) ? STATUS_BODY[status]! : String(status);
}

export const ENDED_NOTIFICATION_BODY = "terminal ended";
export const PERMISSION_NOTIFICATION_BODY = "waiting for your permission";
export const ERROR_NOTIFICATION_BODY = "stopped on an error";

/** herdr-core's holder died and took every terminal's program with it (apps/host/herdr-host/collector.ts onHolderLost): one alert for the PC */
export const TERMINALS_LOST_NOTIFICATION_BODY = "all terminals stopped, likely out of memory";

export const isAlertLanguage = (value: unknown): value is AlertLanguage => value === "en" || value === "ko" || value === "ja" || value === "zh";

/** An alert's words in the other languages, by the English ones: the states in the words the app's lists use for them. */
const ALERT_BODIES: Readonly<Record<Exclude<AlertLanguage, "en">, Readonly<Record<string, string>>>> = {
  ko: {
    [STATUS_BODY["blocked"]!]: "응답 필요", [PERMISSION_NOTIFICATION_BODY]: "권한 요청", [STATUS_BODY["done"]!]: "작업 완료",
    [ENDED_NOTIFICATION_BODY]: "터미널 종료됨", [ERROR_NOTIFICATION_BODY]: "오류로 멈춤", [TERMINALS_LOST_NOTIFICATION_BODY]: "모든 터미널이 멈춤 (메모리 부족 추정)",
  },
  ja: {
    [STATUS_BODY["blocked"]!]: "応答待ち", [PERMISSION_NOTIFICATION_BODY]: "許可待ち", [STATUS_BODY["done"]!]: "作業が完了しました",
    [ENDED_NOTIFICATION_BODY]: "ターミナルが終了しました", [ERROR_NOTIFICATION_BODY]: "エラーで停止しました", [TERMINALS_LOST_NOTIFICATION_BODY]: "すべてのターミナルが停止しました(メモリ不足の可能性)",
  },
  zh: {
    [STATUS_BODY["blocked"]!]: "需回应", [PERMISSION_NOTIFICATION_BODY]: "等待授权", [STATUS_BODY["done"]!]: "工作已完成",
    [ENDED_NOTIFICATION_BODY]: "终端已结束", [ERROR_NOTIFICATION_BODY]: "因出错而停止", [TERMINALS_LOST_NOTIFICATION_BODY]: "所有终端已停止(可能是内存不足)",
  },
};

/**
 * An alert's body in a device's language: the words above when the body is one of the alerts this file names, and the
 * body as it is for anything else (a pairing notice, a test push, a body a newer server writes) and for English.
 */
export function alertBodyIn(body: string, language: AlertLanguage | undefined): string {
  if (language === undefined || language === "en") return body;
  const table = Object.hasOwn(ALERT_BODIES, language) ? ALERT_BODIES[language] : undefined;
  return table !== undefined && Object.hasOwn(table, body) ? table[body]! : body;
}

/** The tag of a PC's own alert (no pane): a later one of the same PC replaces it. */
export function pcNotificationTag(machineId = "local"): string {
  return machineId === "local" ? "herdr-pc-terminals-lost" : `herdr-remote-${encodeURIComponent(machineId)}-terminals-lost`;
}

export function paneNotificationTag(paneId: string, machineId = "local"): string {
  return machineId === "local" ? `herdr-pane-${paneId}` : `herdr-remote-${encodeURIComponent(machineId)}-${encodeURIComponent(paneId)}`;
}

/**
 * What one device wants to be alerted about. `input`: an agent waiting on the user.
 * `done`: a finished turn: never, only after one that worked a while (`long`, the default:
 * a quick answer is read where it was asked), or every one.
 * `permission`: an agent that said it waits for a permission (herdr-core's `agent_kind`); absent,
 * it follows `input`, as it did before there was a choice. A blocked agent that does not say what it
 * waits for is `input`. `error`: a turn that stopped on an error (Claude Code, Codex, OmO
 * and Letta say so); absent is on.
 * `pcs_off`: the PCs whose panes this device hears nothing of, each by its relay ID where it has one
 * (one both its own server and every roster know it by), else by its name; absent is none.
 * `workers`: also the finish of an agent whose finish another agent hears of and goes on with (`FinishAlert`); absent is off.
 */
export type DoneAlerts = "off" | "long" | "always";
/** The languages an alert's words come in: the app's own (apps/web/bridge/lib/i18n/language.ts). */
export type AlertLanguage = "en" | "ko" | "ja" | "zh";
export interface AlertPrefs {
  input: boolean;
  done: DoneAlerts;
  permission?: boolean;
  error?: boolean;
  workers?: boolean;
  pcs_off?: string[];
  /** The language this device reads, for the words of an alert the server writes; absent is English, as before there was a choice. */
  language?: AlertLanguage;
}
export const DEFAULT_ALERTS: AlertPrefs = { input: true, done: "long" };

/**
 * How a pane's finish is alerted, where that is not as anybody's (HerdrPane `finish_alert`, decided by
 * apps/host/core/worker-finish.ts). `held`: another agent gave it the task, has its report and is to finish later, which is
 * alerted, so this one waits: it is `told` once that agent has told its own, and alerted after all when the word goes, as
 * that agent will not. `told`: that agent told it, so this one is not alerted. `long`: the agent finishes for the ones it
 * gave tasks to, so its turn counts as a long one, however short it was.
 */
export type FinishAlert = "told" | "held" | "long";

/** What a device that chose `prefs` does with a finish of which the pane says `alert`: a word it does not know is anybody's. */
export function finishDue(prefs: Pick<AlertPrefs, "workers">, alert: string | undefined): "now" | "wait" | "never" {
  if (prefs.workers === true) return "now";
  return alert === "told" ? "never" : alert === "held" ? "wait" : "now";
}

/** What an alert is about, as the push says (packages/protocol/push.ts PushPayload `kind`). */
export type AlertKind = "input" | "permission" | "done" | "ended" | "error";

export const ALERT_PCS_MAX = 64;

export function parseAlertPcs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((name): name is string => typeof name === "string" && name.length > 0 && name.length <= 200))].slice(0, ALERT_PCS_MAX);
}

export function parseAlerts(value: unknown): AlertPrefs {
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const done = record["done"];
  const pcsOff = parseAlertPcs(record["pcs_off"]);
  return {
    input: typeof record["input"] === "boolean" ? record["input"] : DEFAULT_ALERTS.input,
    done: done === "off" || done === "long" || done === "always" ? done : DEFAULT_ALERTS.done,
    ...(typeof record["permission"] === "boolean" ? { permission: record["permission"] } : {}),
    ...(typeof record["error"] === "boolean" ? { error: record["error"] } : {}),
    ...(typeof record["workers"] === "boolean" ? { workers: record["workers"] } : {}),
    ...(pcsOff.length > 0 ? { pcs_off: pcsOff } : {}),
    ...(isAlertLanguage(record["language"]) ? { language: record["language"] } : {}),
  };
}

/** What a blocked pane waits for, by what its agent reported (`agent_kind`, herdr-core only). */
export function blockedAlertKind(agentKind: string | null | undefined): "input" | "permission" {
  return agentKind === "permission" ? "permission" : "input";
}

export function alertKindAllowed(prefs: AlertPrefs, kind: AlertKind): boolean {
  switch (kind) {
    case "input": return prefs.input;
    case "permission": return prefs.permission ?? prefs.input;
    case "done":
    case "ended": return prefs.done !== "off";
    case "error": return prefs.error ?? true;
  }
}

export function alertPcAllowed(prefs: AlertPrefs, ...keys: readonly (string | undefined)[]): boolean {
  const off = prefs.pcs_off ?? [];
  return !keys.some((key) => key !== undefined && off.includes(key));
}

export function alertsAllow(prefs: AlertPrefs, status: AgentStatus, agentKind?: string | null): boolean {
  if (status === "blocked") return alertKindAllowed(prefs, blockedAlertKind(agentKind));
  if (status === "done") return prefs.done !== "off";
  return false;
}

export function paneAlertsMuted(mutedPanes: readonly string[] | null | undefined, machineId: string, paneId: string): boolean {
  return mutedPanes != null && mutedPanes.includes(paneStorageId(machineId, paneId));
}

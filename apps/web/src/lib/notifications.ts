import { isAgentBusy } from "../../../../packages/protocol/agent-status.ts";
import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import { alertBodyIn, blockedAlertKind, ENDED_NOTIFICATION_BODY, ERROR_NOTIFICATION_BODY, paneNotificationTag, pcNotificationTag, PERMISSION_NOTIFICATION_BODY, statusNotificationBody, TERMINALS_LOST_NOTIFICATION_BODY, type AlertKind } from "../../../../packages/protocol/notify-policy.ts";
import { currentLanguage } from "../../../../next/bridge/lib/i18n/current.ts";
import { callNative, hasNativeMethod, hasNativePlugin, PUSH_PLUGIN } from "../../../../next/bridge/lib/nativeApp.ts";

/**
 * Tab alerts: Web Notifications for pane status transitions while this page is open
 * but hidden. A device with a push subscription (lib/push.ts) gets the same alerts from
 * the server instead, and App skips these. Notification exists only in secure contexts
 * (https or localhost) - a plain-http LAN deployment reports "unsupported", and the bell
 * there switches only the in-app alerts.
 *
 * The phone app's web view has no Notification either: there the permission is the app's, asked
 * through its push plugin (next/bridge/lib/nativeApp.ts), and the app shows the server's pushes itself.
 */

export { alertPcAllowed, alertStatus, alertsAllow, paneAlertsMuted, shouldNotifyStatus } from "../../../../packages/protocol/notify-policy.ts";

export type NotificationState = "unsupported" | "default" | "granted" | "denied";

/** The app's permission, the newest of its push plugin's answers (`askApp`); the page cannot read it synchronously. */
let appPermission: NotificationState = "default";
/**
 * Orders the plugin's answers, so an out-of-date one never replaces a newer one. A check counts from
 * when it was asked: what it read can be older than an answer that overtakes it (the page came back
 * into view as the user tapped Alerts, and the check answers after the tap's request). A request
 * counts from when its answer came, as the user gave it then.
 */
let turns = 0;
let answeredTurn = 0;

export function notificationState(): NotificationState {
  if (hasNativePlugin(PUSH_PLUGIN)) return appPermission;
  if (typeof globalThis.Notification === "undefined") return "unsupported";
  return globalThis.Notification.permission;
}

/**
 * Capacitor's permission states as the app's push plugin answers them; Android's "prompt-with-rationale"
 * may still ask. Resolves to the newest permission known, which an answer that overtook this one set.
 */
async function askApp(method: "checkPermissions" | "requestPermissions"): Promise<NotificationState> {
  const asked = method === "checkPermissions" ? ++turns : 0;
  const { notifications } = await callNative<{ notifications?: string }>(PUSH_PLUGIN, method);
  const turn = method === "requestPermissions" ? ++turns : asked;
  if (turn > answeredTurn) {
    answeredTurn = turn;
    appPermission = notifications === "granted" ? "granted" : notifications === "denied" ? "denied" : "default";
  }
  return appPermission;
}

/** The app's permission read anew from its push plugin, as the phone's Settings can change it while the page is away; elsewhere notificationState(). */
export async function refreshNotificationState(): Promise<NotificationState> {
  return hasNativePlugin(PUSH_PLUGIN) ? askApp("checkPermissions") : notificationState();
}

const grantedListeners = new Set<() => void>();

/** `listener` runs whenever the phone app's notifications were just allowed (alerts turned on): the account's doorbell follows (account/doorbell.ts). */
export function onNotificationsGranted(listener: () => void): () => void {
  grantedListeners.add(listener);
  return () => { grantedListeners.delete(listener); };
}

export async function requestNotificationPermission(): Promise<NotificationState> {
  if (hasNativePlugin(PUSH_PLUGIN)) {
    const answer = await askApp("requestPermissions");
    if (answer === "granted") for (const listener of grantedListeners) listener();
    return answer;
  }
  if (typeof globalThis.Notification === "undefined") return "unsupported";
  const permission = await globalThis.Notification.requestPermission();
  return permission === "granted" ? "granted" : permission === "denied" ? "denied" : "default";
}

/** The alerts this page made itself, each under its pane's tag. */
const openPageNotifications = new Map<Notification, string>();

/** The worker that shows this page's alerts. */
async function alertWorker(): Promise<ServiceWorkerRegistration | undefined> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return undefined;
  return navigator.serviceWorker.getRegistration();
}

/**
 * Closes the phone app's alerts of this page's PC that `over` names: the app shows the PC's pushes itself and lists them
 * for its page, each with an ID of its own, so one that came meanwhile stays. An app from before `listAlerts` keeps them.
 */
async function closeAppAlerts(over: (alert: { machineId: string; paneId: string; kind: AlertKind | undefined }) => boolean): Promise<void> {
  if (!hasNativeMethod(PUSH_PLUGIN, "listAlerts") || !hasNativeMethod(PUSH_PLUGIN, "dismiss")) return;
  try {
    const { alerts } = await callNative<{ alerts: { id: string; pane_id: string; machine_id: string | null; kind: AlertKind | null }[] }>(PUSH_PLUGIN, "listAlerts");
    const ids = alerts.filter((alert) => over({ machineId: alert.machine_id ?? "local", paneId: alert.pane_id, kind: alert.kind ?? undefined })).map(({ id }) => id);
    if (ids.length > 0) await callNative(PUSH_PLUGIN, "dismiss", { ids });
  } catch {
    // an app that cannot list them leaves them alone
  }
}

type DismissibleStatus = "blocked" | "done" | "failed";
const alertIdOf = (alert: Notification) => (alert.data as { alert_id?: string } | null)?.alert_id;

/**
 * Whether a status transition means an earlier alert for this pane has been resolved elsewhere
 * (a prompt answered or a new turn started from another device) and its OS notification should clear.
 */
export function dismissedAlertStatus(previous: AgentStatus | undefined, next: AgentStatus): DismissibleStatus | undefined {
  if (previous === "blocked" && next !== "blocked") return "blocked";
  // a pane says it rests on a failed turn until it works, asks or answers again (HerdrPane.turn_failed)
  if (previous === "failed" && next !== "failed") return "failed";
  return previous === "done" && next === "working" ? "done" : undefined;
}

/**
 * Close only alerts for the resolved status. The pane's tag can already name a newer
 * alert, so re-list worker handles and match the original alert IDs, as when showing an alert.
 */
export async function dismissPaneNotifications(paneId: string, machineId: string, previous: DismissibleStatus): Promise<void> {
  const tag = paneNotificationTag(paneId, machineId);
  const kinds = { blocked: ["input", "permission"], done: ["done"], failed: ["error"] } satisfies Record<DismissibleStatus, AlertKind[]>;
  const matches = (alert: Notification) => {
    const data = alert.data as { pane_id?: string; machine_id?: string; kind?: AlertKind } | null;
    return data?.pane_id === paneId && data.machine_id === machineId && kinds[previous].some((kind) => kind === data.kind);
  };
  for (const [alert, shownAs] of openPageNotifications) {
    if (shownAs !== tag || !matches(alert)) continue;
    openPageNotifications.delete(alert);
    alert.close();
  }
  if (hasNativePlugin(PUSH_PLUGIN)) {
    await closeAppAlerts((alert) => alert.paneId === paneId && alert.machineId === machineId && kinds[previous].some((kind) => kind === alert.kind));
    return;
  }
  try {
    const registration = await alertWorker();
    if (!registration?.getNotifications) return;
    const earlier = new Set((await registration.getNotifications({ tag })).filter(matches).map(alertIdOf));
    earlier.delete(undefined);
    if (earlier.size === 0) return;
    for (const alert of await registration.getNotifications({ tag })) {
      if (earlier.has(alertIdOf(alert))) alert.close();
    }
  } catch {
    // If listing is unavailable, leave the worker's alerts alone.
  }
}

/**
 * Whether what an alert told is over, now that its pane has `status` (undefined: the pane is gone). A terminal that
 * ended has no pane any more: that alert is news, not something waiting, and stays.
 */
export function alertIsOver(kind: AlertKind | undefined, status: AgentStatus | undefined): boolean {
  if (kind === "ended") return false;
  if (status === undefined) return true;
  if (kind === "done") return isAgentBusy(status);
  if (kind === "error") return status !== "failed";
  return kind !== undefined && status !== "blocked";
}

/**
 * Closes each pane's alert up on this device that `over` says is over, asked once the worker has listed them. As in
 * dismissPaneNotifications, the worker's are listed again: an old handle can close the alert that took its tag meanwhile.
 */
export async function closeAlerts(over: (alert: { machineId: string; paneId: string; kind: AlertKind | undefined }) => boolean): Promise<void> {
  const isOver = (alert: Notification): boolean => {
    const data = alert.data as { pane_id?: string | null; machine_id?: string; kind?: AlertKind } | null;
    return data?.pane_id ? over({ machineId: data.machine_id ?? "local", paneId: data.pane_id, kind: data.kind }) : false;
  };
  for (const alert of openPageNotifications.keys()) {
    if (!isOver(alert)) continue;
    openPageNotifications.delete(alert);
    alert.close();
  }
  if (hasNativePlugin(PUSH_PLUGIN)) {
    await closeAppAlerts(over);
    return;
  }
  try {
    const registration = await alertWorker();
    if (!registration?.getNotifications) return;
    const ended = new Set((await registration.getNotifications()).filter(isOver).map(alertIdOf));
    ended.delete(undefined);
    if (ended.size === 0) return;
    for (const alert of await registration.getNotifications()) {
      if (ended.has(alertIdOf(alert)) && isOver(alert)) alert.close();
    }
  } catch {
    // If listing is unavailable, leave the worker's alerts alone.
  }
}

/**
 * Shown through the service worker when there is one: Android Chrome has no
 * `new Notification()`, and the worker's notificationclick (apps/web/public/sw.js) selects the
 * pane. The constructor is for a page without a worker.
 */
async function show(paneId: string | null, title: string, notice: { body: string; kind?: AlertKind | undefined }, onClick?: () => void, machineId = "local", workspaceId?: string): Promise<void> {
  if (typeof globalThis.Notification === "undefined") return;
  if (globalThis.Notification.permission !== "granted") return;
  if (typeof document !== "undefined" && !document.hidden) return;
  const tag = paneId === null ? pcNotificationTag(machineId) : paneNotificationTag(paneId, machineId);
  const alertId = crypto.randomUUID();
  const options: NotificationOptions = { body: notice.body, tag, data: { pane_id: paneId, machine_id: machineId, ...(workspaceId ? { workspace_id: workspaceId } : {}), alert_id: alertId, ...(notice.kind ? { kind: notice.kind } : {}) }, icon: "/icons/icon-192.png?v=sheep2" };
  try {
    const registration = await alertWorker();
    if (registration?.active) {
      // iOS keeps the pane's earlier alerts despite the tag: close them as a push does (apps/web/public/sw.js),
      // only the ones up before this alert, so one shown meanwhile stays
      const listed = async (): Promise<Notification[]> => {
        try {
          return await registration.getNotifications({ tag });
        } catch {
          return []; // an older browser without getNotifications: the alert still shows
        }
      };
      const earlier = new Set((await listed()).map(alertIdOf));
      await registration.showNotification(title, options);
      for (const alert of earlier.size ? await listed() : []) {
        if (earlier.has(alertIdOf(alert))) alert.close();
      }
      return;
    }
    // the tag takes its place, and the old handle could close the new alert
    for (const [alert, shownAs] of openPageNotifications) if (shownAs === tag) openPageNotifications.delete(alert);
    const notification = new globalThis.Notification(title, options);
    openPageNotifications.set(notification, tag);
    notification.addEventListener("close", () => openPageNotifications.delete(notification));
    notification.addEventListener("click", () => {
      window.focus();
      onClick?.();
    });
  } catch {
  }
}

/** The page can show its own notifications here: a browser's, not the phone app's web view (the app shows only the server's pushes). */
export function pageNotifications(): boolean {
  return !hasNativePlugin(PUSH_PLUGIN) && typeof globalThis.Notification !== "undefined";
}

const TEST_ANSWER_MS = 2_000;

export async function showTestNotification(title: string, body: string): Promise<boolean> {
  if (typeof globalThis.Notification === "undefined" || globalThis.Notification.permission !== "granted") return false;
  const options: NotificationOptions = { body, tag: "ovis-test", icon: "/icons/icon-192.png?v=sheep2" };
  try {
    const registration = await alertWorker();
    if (registration?.active) await registration.showNotification(title, options);
    else return await new Promise((resolve) => {
      const notification = new globalThis.Notification(title, options);
      notification.addEventListener("show", () => resolve(true));
      notification.addEventListener("error", () => resolve(false));
      // a browser that tells neither: made without a refusal, it counts as sent
      setTimeout(() => resolve(true), TEST_ANSWER_MS);
    });
    return true;
  } catch {
    return false;
  }
}

export function showPaneStatusNotification(paneId: string, title: string, status: AgentStatus, onClick?: () => void, machineId = "local", workspaceId?: string, agentKind?: string): Promise<void> {
  const kind = status === "blocked" ? blockedAlertKind(agentKind) : status === "done" ? "done" : status === "failed" ? "error" : undefined;
  const body = kind === "permission" ? PERMISSION_NOTIFICATION_BODY : kind === "error" ? ERROR_NOTIFICATION_BODY : statusNotificationBody(status);
  return show(paneId, title, { body: alertBodyIn(body, currentLanguage()), kind }, onClick, machineId, workspaceId);
}

export function showPaneEndedNotification(paneId: string, title: string, onClick?: () => void, machineId = "local", workspaceId?: string): Promise<void> {
  return show(paneId, title, { body: alertBodyIn(ENDED_NOTIFICATION_BODY, currentLanguage()), kind: "ended" }, onClick, machineId, workspaceId);
}

/** every terminal of the PC lost its program at once (herdr-core's holder died): one alert for the PC, named `title` */
export function showTerminalsLostNotification(title: string, machineId = "local"): Promise<void> {
  return show(null, title, { body: alertBodyIn(TERMINALS_LOST_NOTIFICATION_BODY, currentLanguage()) }, undefined, machineId);
}

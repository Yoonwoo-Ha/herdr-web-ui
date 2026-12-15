import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import { alertBodyIn, ENDED_NOTIFICATION_BODY, paneNotificationTag, pcNotificationTag, statusNotificationBody, TERMINALS_LOST_NOTIFICATION_BODY, type AlertKind } from "../../../../packages/protocol/notify-policy.ts";
import { currentLanguage } from "./i18n.ts";
import { callNative, hasNativePlugin, PUSH_PLUGIN } from "./nativeApp.ts";

/**
 * Tab alerts: Web Notifications for pane status transitions while this page is open
 * but hidden. A device with a push subscription (lib/push.ts) gets the same alerts from
 * the server instead, and App skips these. Notification exists only in secure contexts
 * (https or localhost) - a plain-http LAN deployment reports "unsupported", and the bell
 * there switches only the in-app alerts.
 *
 * The phone app's web view has no Notification either: there the permission is the app's, asked
 * through its push plugin (lib/nativeApp.ts), and the app shows the server's pushes itself.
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

const openPageNotifications = new Set<Notification>();
type DismissibleStatus = "blocked" | "done" | "failed";
const alertIdOf = (alert: Notification) => (alert.data as { alert_id?: string } | null)?.alert_id;

/**
 * Whether a status transition means an earlier alert for this pane has been resolved elsewhere
 * (a prompt answered or a new turn started from another device) and its OS notification should clear.
 */
export function dismissedAlertStatus(previous: AgentStatus | undefined, next: AgentStatus): DismissibleStatus | undefined {
  if (previous === "blocked" && next !== "blocked") return "blocked";
  if (next === "working") {
    if (previous === "done") return "done";
    if (previous === "failed") return "failed";
  }
  return undefined;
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
  for (const alert of openPageNotifications) {
    if (alert.tag !== tag || !matches(alert)) continue;
    openPageNotifications.delete(alert);
    alert.close();
  }
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const registration = await navigator.serviceWorker.getRegistration();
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
 * Shown through the service worker when there is one: Android Chrome has no
 * `new Notification()`, and the worker's notificationclick (apps/web/public/sw.js) selects the
 * pane. The constructor is the fallback for a page without a worker.
 */
async function show(paneId: string | null, title: string, notice: { body: string; kind?: AlertKind | undefined }, onClick?: () => void, machineId = "local", workspaceId?: string): Promise<void> {
  if (typeof globalThis.Notification === "undefined") return;
  if (globalThis.Notification.permission !== "granted") return;
  if (typeof document !== "undefined" && !document.hidden) return;
  const tag = paneId === null ? pcNotificationTag(machineId) : paneNotificationTag(paneId, machineId);
  const alertId = crypto.randomUUID();
  const options: NotificationOptions = { body: notice.body, tag, data: { pane_id: paneId, machine_id: machineId, ...(workspaceId ? { workspace_id: workspaceId } : {}), alert_id: alertId, ...(notice.kind ? { kind: notice.kind } : {}) }, icon: "/icons/icon-192.png?v=sheep2" };
  try {
    const registration = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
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
    const notification = new globalThis.Notification(title, options);
    if (notice.kind) {
      openPageNotifications.add(notification);
      notification.addEventListener("close", () => openPageNotifications.delete(notification));
    }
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

export async function showTestNotification(title: string, body: string): Promise<boolean> {
  if (typeof globalThis.Notification === "undefined" || globalThis.Notification.permission !== "granted") return false;
  const options: NotificationOptions = { body, tag: "ovis-test", icon: "/icons/icon-192.png?v=sheep2" };
  try {
    const registration = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (registration?.active) await registration.showNotification(title, options);
    else new globalThis.Notification(title, options);
    return true;
  } catch {
    return false;
  }
}

export function showPaneStatusNotification(paneId: string, title: string, status: AgentStatus, onClick?: () => void, machineId = "local", workspaceId?: string): Promise<void> {
  const kind = status === "blocked" ? "input" : status === "done" ? "done" : undefined;
  return show(paneId, title, { body: alertBodyIn(statusNotificationBody(status), currentLanguage()), kind }, onClick, machineId, workspaceId);
}

export function showPaneEndedNotification(paneId: string, title: string, onClick?: () => void, machineId = "local", workspaceId?: string): Promise<void> {
  return show(paneId, title, { body: alertBodyIn(ENDED_NOTIFICATION_BODY, currentLanguage()), kind: "ended" }, onClick, machineId, workspaceId);
}

/** every terminal of the PC lost its program at once (herdr-core's holder died): one alert for the PC, named `title` */
export function showTerminalsLostNotification(title: string, machineId = "local"): Promise<void> {
  return show(null, title, { body: alertBodyIn(TERMINALS_LOST_NOTIFICATION_BODY, currentLanguage()) }, undefined, machineId);
}

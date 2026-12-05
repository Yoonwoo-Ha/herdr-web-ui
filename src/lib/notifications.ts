import type { AgentStatus } from "../../shared/protocol.ts";
import { alertBodyIn, ENDED_NOTIFICATION_BODY, paneNotificationTag, pcNotificationTag, statusNotificationBody, TERMINALS_LOST_NOTIFICATION_BODY } from "../../shared/notify-policy.ts";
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

export { alertPcAllowed, alertStatus, alertsAllow, paneAlertsMuted, shouldNotifyStatus } from "../../shared/notify-policy.ts";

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

/**
 * Shown through the service worker when there is one: Android Chrome has no
 * `new Notification()`, and the worker's notificationclick (public/sw.js) selects the
 * pane. The constructor is the fallback for a page without a worker.
 */
async function show(paneId: string | null, title: string, body: string, onClick?: () => void, machineId = "local", workspaceId?: string): Promise<void> {
  if (typeof globalThis.Notification === "undefined") return;
  if (globalThis.Notification.permission !== "granted") return;
  if (typeof document !== "undefined" && !document.hidden) return;
  const tag = paneId === null ? pcNotificationTag(machineId) : paneNotificationTag(paneId, machineId);
  const alertId = crypto.randomUUID();
  const options: NotificationOptions = { body, tag, data: { pane_id: paneId, machine_id: machineId, ...(workspaceId ? { workspace_id: workspaceId } : {}), alert_id: alertId }, icon: "/icons/icon-192.png?v=mono1" };
  try {
    const registration = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (registration?.active) {
      // iOS keeps the pane's earlier alerts despite the tag: close them as a push does (public/sw.js),
      // only the ones up before this alert, so one shown meanwhile stays
      const listed = async (): Promise<Notification[]> => {
        try {
          return await registration.getNotifications({ tag });
        } catch {
          return []; // an older browser without getNotifications: the alert still shows
        }
      };
      const alertIdOf = (alert: Notification) => (alert.data as { alert_id?: string } | null)?.alert_id;
      const earlier = new Set((await listed()).map(alertIdOf));
      await registration.showNotification(title, options);
      for (const alert of earlier.size ? await listed() : []) {
        if (earlier.has(alertIdOf(alert))) alert.close();
      }
      return;
    }
    const notification = new globalThis.Notification(title, options);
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
  const options: NotificationOptions = { body, tag: "ovis-test", icon: "/icons/icon-192.png?v=mono1" };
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
  return show(paneId, title, alertBodyIn(statusNotificationBody(status), currentLanguage()), onClick, machineId, workspaceId);
}

export function showPaneEndedNotification(paneId: string, title: string, onClick?: () => void, machineId = "local", workspaceId?: string): Promise<void> {
  return show(paneId, title, alertBodyIn(ENDED_NOTIFICATION_BODY, currentLanguage()), onClick, machineId, workspaceId);
}

/** every terminal of the PC lost its program at once (herdr-core's holder died): one alert for the PC, named `title` */
export function showTerminalsLostNotification(title: string, machineId = "local"): Promise<void> {
  return show(null, title, alertBodyIn(TERMINALS_LOST_NOTIFICATION_BODY, currentLanguage()), undefined, machineId);
}

import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { recordConfirmation } from "../../../../next/bridge/lib/pushConfirm.ts";
import type { AlertPrefs } from "../../../../packages/protocol/notify-policy.ts";
import type { Settings } from "./settings-model.ts";
import { ApiError } from "@ovis/sdk/host";
import { sendTestPush } from "./api.ts";
import { notificationState, refreshNotificationState, requestNotificationPermission, type NotificationState } from "../../../../next/bridge/lib/notifications.ts";
import { visiting } from "./newScreens.ts";
import { ensurePushSubscription, heldPushSubscription, pushStillStands, pushSupported, registeredPushEndpoint, removeOtherPushSubscriptions, removePushSubscription } from "../../../../next/bridge/lib/push.ts";
import { refreshPushHealth, resetPushHealth, runPushAction, type PushActionOutcome, type PushActionResult } from "../../../../next/bridge/lib/pushHealth.ts";
import { hasNativePlugin, PUSH_PLUGIN } from "../../../../next/bridge/lib/nativeApp.ts";

/**
 * The PC's own answer is an ApiError (a retired endpoint the browser keeps handing over is "gone"), and a
 * fetch that never reached it a TypeError; anything else came from the browser's PushManager or the app's
 * push plugin, which would not make a subscription (Brave with its push service off, a phone without one).
 */
export function subscribeFailure(error: unknown): PushActionResult {
  if (error instanceof ApiError) return error.code === "subscription_gone" ? "gone" : "unregistered";
  return error instanceof TypeError ? "unregistered" : "refused";
}

const REGISTER_AGAIN_MS = 30_000;

/** The PC did not answer, or something in front of it said it is not there: it may be back in a moment. */
function pcAway(error: unknown): boolean {
  return error instanceof TypeError || error instanceof ApiError && error.status >= 500;
}

export function repairOutcome(result: PushActionResult): PushActionOutcome {
  return result === "sent" ? { result, endpoint: registeredPushEndpoint() } : { result };
}

export function useNotificationState() {
  const [notifications, setNotifications] = useState<NotificationState>(() => notificationState());
  // in the phone app the permission is the app's (next/bridge/lib/notifications.ts): read from the app at load,
  // and again whenever the page comes back, as it may have been changed in the phone's Settings
  // meanwhile. A browser page hears a permission taken back (in the site's settings: alerts are then not on,
  // #3907 review), when it comes back and while it stays in view. A grant there is not taken as alerts on: it
  // reads as not asked yet, so the Alerts item's tap still turns alerts on (Turn on alerts subscribes this device),
  // rather than becoming Turn off just before the user's finger lands (ui-regression's More menu Alerts step).
  useEffect(() => {
    const native = hasNativePlugin(PUSH_PLUGIN);
    let current = true;
    const taken = (): void => {
      const next = notificationState();
      setNotifications((known) => next !== "granted" ? next : known === "denied" ? "default" : known);
    };
    const read = () => {
      if (!native) { taken(); return; }
      refreshNotificationState().then(() => { if (current) setNotifications(notificationState()); }, (err) => console.warn("could not read the notification permission", err));
    };
    const onVisible = () => { if (document.visibilityState === "visible") read(); };
    if (native) read();
    document.addEventListener("visibilitychange", onVisible);
    // while it stays in view: the permission's change event (the address bar's site settings), a read, never a request
    let permissionStatus: PermissionStatus | null = null;
    if (!native && typeof navigator !== "undefined" && navigator.permissions?.query) {
      // a webview that throws rather than rejects is the same as one that cannot answer
      try {
        navigator.permissions.query({ name: "notifications" }).then((status) => {
          if (!current) return;
          permissionStatus = status;
          status.addEventListener("change", taken);
        }, () => { });
      } catch { }
    }
    return () => {
      current = false;
      permissionStatus?.removeEventListener("change", taken);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const [pushOn, setPushOn] = useState(false);
  const pushOnRef = useRef(pushOn);
  pushOnRef.current = pushOn;
  return { notifications, setNotifications, pushOn, setPushOn, pushOnRef };
}

export interface NotificationSwitchParams {
  updateSettings: (patch: Partial<Settings>) => void;
  locked: boolean | null;
  notifications: NotificationState;
  setNotifications: Dispatch<SetStateAction<NotificationState>>;
  alerts: AlertPrefs;
  alertsRef: RefObject<AlertPrefs>;
  alertsOn: boolean;
  setPushOn: Dispatch<SetStateAction<boolean>>;
}

export function useNotificationSwitch({ updateSettings, locked, notifications, setNotifications, alerts, alertsRef, alertsOn, setPushOn }: NotificationSwitchParams) {
  const alertsOnRef = useRef(alertsOn);
  alertsOnRef.current = alertsOn;
  const enableNotifications = useCallback(async (): Promise<PushActionResult> => {
    // in-app alerts need no permission: the switch goes on whatever the browser answers
    updateSettings({ alertsOn: true });
    const current = notificationState();
    const next = current === "default" ? await requestNotificationPermission() : current;
    setNotifications(next);
    if (next !== "granted") return "permission";
    try {
      let endpoint: string | null;
      try {
        endpoint = await ensurePushSubscription(alertsRef.current, visiting);
      } catch (err) {
        console.warn("web push unavailable, alerts stay tab-only", err);
        return subscribeFailure(err);
      }
      setPushOn(endpoint !== null);
      if (endpoint === null) return pushSupported() ? "no-worker" : "unsupported";
      try {
        await sendTestPush(endpoint);
        recordConfirmation(endpoint, true);
      } catch (err) {
        recordConfirmation(endpoint, false);
        // the subscription stays on the PC, and the next alert is tried through it as usual: the tab stays silent, so
        // one alert (with its answer buttons) arrives once delivery recovers, never two (#3907 review)
        console.warn("the confirmation push failed", err);
        return "failed";
      }
      return "sent";
    } finally {
      void refreshPushHealth(alertsOnRef.current);
    }
  }, [updateSettings]);

  // The browser's permission cannot be taken back from the page: turning alerts off drops
  // this device's push subscription (the server forgets it) and silences the tab's own.
  const disableNotifications = useCallback(async () => {
    updateSettings({ alertsOn: false });
    setPushOn(false);
    resetPushHealth();
    await removePushSubscription().catch((err) => console.warn("could not drop the push subscription", err));
  }, [updateSettings]);

  const repairNotifications = useCallback(() => {
    void runPushAction("repair", async () => repairOutcome(await enableNotifications()), () => alertsOnRef.current);
  }, [enableNotifications]);

  // Alerts off leaves no subscription behind: the switch is one for the site, so another PC's page may have been the
  // one to turn it, and in the phone app a PC that could not be told keeps the app's endpoint (next/bridge/lib/push.ts). What
  // could not be ended is tried again when the page is back in view.
  useEffect(() => {
    if (locked !== false || alertsOn) return;
    resetPushHealth();
    const retry = () => {
      if (alertsOnRef.current) return;
      setPushOn(false);
      removePushSubscription().catch((err) => console.warn("could not drop the push subscription", err));
      removeOtherPushSubscriptions(() => !alertsOnRef.current).catch((err) => console.warn("could not drop the other PCs' push subscriptions", err));
    };
    const onVisible = () => { if (document.visibilityState === "visible") retry(); };
    retry();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [locked, alertsOn]);

  useEffect(() => {
    if (locked !== false || !alertsOn) return;
    // the permission changed away from granted (taken back in the phone's Settings while the app was away,
    // read only once it is back): what is known of this device is read again, so no repair stays offered
    // that cannot help
    if (notifications !== "granted" || !pushSupported()) {
      void refreshPushHealth(true);
      return;
    }
    let cancelled = false;
    let failed = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    const register = (): void => {
      clearTimeout(again);
      ensurePushSubscription(alerts, visiting)
        .then((endpoint) => {
          failed = false;
          if (!cancelled) setPushOn(endpoint !== null);
        })
        .catch(async (error: unknown) => {
          failed = true;
          // a PC that restarts as the page loads still pushes to the subscription it has: this page then tells nothing itself
          const stands = await pushStillStands();
          if (cancelled) return;
          setPushOn(stands);
          // two tries can share one registration, and fail with it
          clearTimeout(again);
          if (pcAway(error)) again = setTimeout(register, REGISTER_AGAIN_MS);
        })
        .finally(() => {
          if (!cancelled) void refreshPushHealth(true);
        });
    };
    const onVisible = (): void => {
      if (document.visibilityState !== "visible" || !alertsOnRef.current) return;
      if (failed) { register(); return; }
      // ended meanwhile by another PC's page, where alerts went off and on again
      heldPushSubscription().then((held) => { if (held === null && !cancelled && alertsOnRef.current) register(); }, () => undefined);
    };
    register();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearTimeout(again);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [locked, notifications, alerts, alertsOn]);

  useEffect(() => {
    if (locked !== false || !alertsOn) return;
    const onVisible = (): void => {
      if (document.visibilityState === "visible" && alertsOnRef.current) void refreshPushHealth(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [locked, alertsOn]);
  return { enableNotifications, disableNotifications, repairNotifications };
}

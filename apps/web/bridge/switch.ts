import type { Way } from "../client/way.ts";
import type { Transport } from "./lib/transport.ts";

/** The app's plugin for alerts (apps/web/bridge/lib/nativeApp.ts, which would come before the first picture with it). */
const PLUGIN = "OvisPush";

/**
 * The switch of this device's alerts for the new screens, where the PC did not hand out the page or an app shows it. `reach` gives the
 * PC of the page, or fails while that is away; `stay` tells it anew what is wished for.
 */
export function alertSwitch(inApp: boolean, reach: () => Promise<Transport>, stay: () => Promise<void>): NonNullable<Way["alerts"]> {
  const can = inApp ? ((globalThis as { Capacitor?: { PluginHeaders?: readonly { name: string }[] } }).Capacitor?.PluginHeaders ?? []).some(({ name }) => name === PLUGIN)
    : "Notification" in window && "PushManager" in window && "serviceWorker" in navigator;
  /** What the phone said last. It is asked at the start and whenever somebody comes back, as its settings may have changed that, and what shows whether alerts are on looks again. */
  let allowed: NotificationPermission = "default";
  const asks = async (how: "refreshNotificationState" | "requestNotificationPermission"): Promise<NotificationPermission> => {
    const is = await (await import("./lib/notifications.ts"))[how](), was = allowed;
    allowed = is === "unsupported" ? "denied" : is;
    if (allowed !== was) window.dispatchEvent(new Event("ovis-alerts"));
    return allowed;
  };
  if (inApp && can) {
    const look = (): void => { if (!document.hidden) asks("refreshNotificationState").catch((error: unknown) => { console.warn(error); }); };
    look();
    document.addEventListener("visibilitychange", look);
  }
  const code = () => import("./alerts.ts");
  return {
    can, ...inApp && { phone: { now: () => allowed, ask: () => asks("requestNotificationPermission") } }, stay,
    on: async () => (await code()).turnOn(await reach()), anew: async () => (await code()).turnOn(await reach(), true),
    off: async () => (await code()).turnOff(await reach().catch(() => null)), test: async () => (await code()).test(await reach()),
  };
}

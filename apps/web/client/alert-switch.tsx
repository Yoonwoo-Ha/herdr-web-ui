import { Bell, BellOff, BellRing } from "lucide-react";
import { useSyncExternalStore } from "react";
import { alertsNow as pushed, canAlert, TURNED, turnOff, turnOn, turnsHere } from "./alerts.ts";
import { TOOL } from "./parts.tsx";
import { alertsOff, setAlerts } from "./settings.ts";
import { use } from "./used.ts";
import { t } from "./words.ts";

/** `here`: none reaches this device, but the open page tells of them all the same. */
const stands = (): "on" | "page" | "here" | "off" => { const is = pushed(); return is === "off" && !alertsOff() ? "here" : is; };
/** How it is with the alerts of this device, and what is to be said of that for a moment. To turn them on may take longer than somebody stays on the screen they did it from. */
let now = { is: stands(), said: "" }, silence: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const set = (change: Partial<typeof now>): void => { now = { ...now, ...change }; for (const listener of listeners) listener(); };
const listen = (listener: () => void): (() => void) => { listeners.add(listener); return () => listeners.delete(listener); };
// another window turned them on or off, perhaps one of the old client
for (const type of ["storage", TURNED]) window.addEventListener(type, () => set({ is: stands() }));

async function turn(): Promise<void> {
  const { is, said } = now, why = async (): Promise<string> => (await import("./no-alerts.ts")).whyNone();
  try {
    // pressed again while it is said why no more than those of the open page can be had
    if (is === "on" || is === "page" || is === "here" && said) { if (canAlert()) await turnOff(); else setAlerts(false); set({ said: t.alertsOff }); }
    else if (canAlert() && await turnOn()) set({ said: t.alertsOn });
    else {
      const words = canAlert() ? t.alertsBlocked : await why();
      // the open page needs nobody's leave
      if (!canAlert()) setAlerts(true);
      set({ said: `${words} ${t.alertsAgain}` });
    }
  } catch (error) { console.warn(error); const words = stands() === "page" ? await why().catch(() => t.alertsFailed) : t.alertsFailed; set({ said: stands() === "here" ? `${words} ${t.alertsAgain}` : words }); }
  set({ is: stands() });
  clearTimeout(silence);
  // as long as it takes to read it
  silence = setTimeout(() => set({ said: "" }), 3_000 + now.said.length * 60);
}

export function useAlerts() {
  const { is, said } = useSyncExternalStore(listen, () => now);
  // an app that shows a PC's own page has its own, and nothing of them can be turned here
  return { can: turnsHere, icon: is === "off" ? BellOff : is === "on" ? BellRing : Bell, is, turn: () => void turn(), said };
}

export const AlertButton = ({ can, icon: Icon, is, turn }: ReturnType<typeof useAlerts>) => can && <button type="button" {...use("pane_alerts")} className={TOOL} aria-label={t.alerts} title={`${t.alerts} · ${t.alertsNow(is)}`} aria-pressed={is === "page" || is === "here" ? "mixed" : is === "on"} onClick={turn}><Icon size={16} /></button>;

import { useEffect, useState, useSyncExternalStore } from "react";
import type { Awake } from "../../../packages/wire/v1.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { dw } from "./settings-devices-words.ts";
import { Card, SwitchRow, Toggle } from "./settings-parts.tsx";
import { sharedValue } from "./settings-sync.ts";
import { set, subscribeSettings } from "./settings.ts";
import { fetch } from "./way.ts";

/** An agent may begin or end, and a cable come or go, while somebody looks at it. */
const LOOK_MS = 5_000, WAIT_MS = 10_000;

/** How it stands, as the PC says it again and again; null where that knows no way to do it, or is an Ovis from before that. */
function useNow(own: PcView): Awake | null {
  const [now, setNow] = useState<Awake | null>(null), live = own.connection === "live";
  useEffect(() => {
    if (!live) return;
    const over = new AbortController();
    let next: ReturnType<typeof setTimeout> | undefined, asked = false;
    const look = async (): Promise<void> => {
      // undefined: it did not say. What it said before stands. The first time it is asked though nobody looks yet
      const said = document.hidden && asked ? undefined : await fetch(`${own.address}/v1/awake`, { cache: "no-store", signal: within(WAIT_MS, over.signal) }).then(async (r) => r.ok ? await r.json() as Awake : r.status === 404 ? null : undefined).catch(() => undefined);
      asked ||= said !== undefined;
      if (over.signal.aborted) return;
      if (said !== undefined) setNow(said);
      if (said !== null) next = setTimeout(() => void look(), LOOK_MS);
    };
    void look();
    return () => { over.abort(); clearTimeout(next); };
  }, [own.address, live]);
  return now;
}
const keeps = (): boolean => sharedValue("keepAwake") !== false;

/** The switch alone, in the small window of the desktop app (tray-window.tsx). */
export function AwakeSwitch({ own, watchOnly }: { own: PcView; watchOnly: boolean }) {
  const now = useNow(own);
  useSyncExternalStore(subscribeSettings, keeps);
  return now && <label className="flex min-h-11 items-center justify-between gap-3 px-1.5 text-sm text-strong">{dw.awake.keep}<Toggle label={dw.awake.keep} checked={keeps()} disabled={watchOnly || own.connection !== "live"} onChange={(v) => set("keepAwake", v, own)} /></label>;
}

/** Whether this PC stays awake while agents work, and on battery too where it has one. Nothing where the PC knows no way to do it. */
export function AwakeCard({ own, watchOnly }: { own: PcView; watchOnly: boolean }) {
  const now = useNow(own), live = own.connection === "live", disabled = watchOnly || !live, on = keeps(), onBattery = sharedValue("keepAwakeOnBattery") === true;
  if (!now) return null;
  const state = !on || !live ? undefined : now.is === "holds" ? dw.awake.holds(now.working) : now.is === "battery" ? dw.awake.sleeps : now.is === "refused" ? dw.awake.refused : undefined;
  return <Card group="awake" title={dw.devices.thisPc}>
    <SwitchRow label={dw.awake.keep} note={dw.awake.keepNote} state={state && <span role="status">{state}</span>} usual checked={on} disabled={disabled} onChange={(v) => set("keepAwake", v, own)} />
    {now.battery && on && <SwitchRow label={dw.awake.onBattery} note={dw.awake.onBatteryNote} usual={false} checked={onBattery} disabled={disabled} onChange={(v) => set("keepAwakeOnBattery", v, own)} />}
  </Card>;
}

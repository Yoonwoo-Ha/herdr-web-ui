import { useEffect, useState } from "react";
import type { Awake } from "../../../packages/wire/v1.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { dw } from "./settings-devices-words.ts";
import { Card, SwitchRow } from "./settings-parts.tsx";
import { sharedValue } from "./settings-sync.ts";
import { set } from "./settings.ts";
import { fetch } from "./way.ts";

/** An agent may begin or end, and a cable come or go, while somebody looks at it. */
const LOOK_MS = 5_000, WAIT_MS = 10_000;

/** Whether this PC stays awake while agents work, and on battery too where it has one. Nothing where the PC knows no way to do it, or is an Ovis from before that. */
export function AwakeCard({ own, watchOnly }: { own: PcView; watchOnly: boolean }) {
  const [now, setNow] = useState<Awake | null>(null), live = own.connection === "live", disabled = watchOnly || !live;
  const on = sharedValue("keepAwake") !== false, onBattery = sharedValue("keepAwakeOnBattery") === true;
  useEffect(() => {
    if (!live) return;
    const over = new AbortController();
    let next: ReturnType<typeof setTimeout> | undefined;
    const look = async (): Promise<void> => {
      // undefined: it did not say. What it said before stands
      const said = document.hidden ? undefined : await fetch(`${own.address}/v1/awake`, { cache: "no-store", signal: within(WAIT_MS, over.signal) }).then(async (r) => r.ok ? await r.json() as Awake : r.status === 404 ? null : undefined).catch(() => undefined);
      if (over.signal.aborted) return;
      if (said !== undefined) setNow(said);
      if (said !== null) next = setTimeout(() => void look(), LOOK_MS);
    };
    void look();
    return () => { over.abort(); clearTimeout(next); };
  }, [own.address, live]);
  if (!now) return null;
  const state = !on || !live ? undefined : now.is === "holds" ? dw.awake.holds(now.working) : now.is === "battery" ? dw.awake.sleeps : now.is === "refused" ? dw.awake.refused : undefined;
  return <Card group="awake" title={dw.devices.thisPc}>
    <SwitchRow label={dw.awake.keep} note={dw.awake.keepNote} state={state && <span role="status">{state}</span>} usual checked={on} disabled={disabled} onChange={(v) => set("keepAwake", v, own)} />
    {now.battery && on && <SwitchRow label={dw.awake.onBattery} note={dw.awake.onBatteryNote} usual={false} checked={onBattery} disabled={disabled} onChange={(v) => set("keepAwakeOnBattery", v, own)} />}
  </Card>;
}

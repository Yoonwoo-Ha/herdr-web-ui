import type { Counting } from "../../../packages/wire/v1.ts";
import type { Counts } from "../../../packages/api/counts.ts";
import { CONTROL_NAMES, DONE, NOTICE, PRESSED, SHOWN, VIEWS } from "../../../packages/wire/counted.ts";
import { type TelemetryIngress, type TelemetrySurface, telemetrySurface } from "../../../packages/protocol/telemetry.ts";
import type { SharedPreferences } from "../../../packages/protocol/preferences.ts";
import { NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import type { TelemetryVisit } from "./telemetry-records.ts";
import { changedOnDevice, changedShared } from "./telemetry-settings.ts";
import type { Telemetry } from "./telemetry.ts";

/** All that is counted of the screens, as used and as shown there: whatever else a page says is kept nowhere. */
const USED: ReadonlySet<string> = new Set<string>([...DONE, ...PRESSED, ...CONTROL_NAMES, ...VIEWS]), SEEN: ReadonlySet<string> = new Set<string>([...SHOWN, ...PRESSED, ...CONTROL_NAMES]);
/** The notice that the screens show is the one that is asked for here: another one does not compile. */
export const NEXT_NOTICE: typeof NOTICE_VERSION = NOTICE;

/** The way each request to the new Ovis came in, which only this host's door knows (nextRoutes). */
const ways = new WeakMap<Request, TelemetryIngress>();
export const cameBy = (request: Request, way: TelemetryIngress): void => { ways.set(request, way); };

/** The side of the counts for the window that `request` comes from; null where it does not say how wide that is. */
function sideOf(telemetry: Telemetry, request: Request) {
  const width = request.headers.get("x-ovis-screen");
  return width === "narrow" || width === "wide" ? telemetry.next[width] : null;
}

const PHONES: ReadonlySet<TelemetrySurface> = new Set(["android-app", "ios-app", "mobile-browser", "mobile-pwa"]);

/** Counts the screens among the anonymous counts, on sides of their own. `visit` is how a visit is counted, and `shared` are the settings that this PC keeps for all devices. */
export function nextCounts(telemetry: Telemetry, visit: (visit: TelemetryVisit) => void, shared: () => SharedPreferences["settings"]): Counts {
  /** Counting stops nothing: what cannot be counted is only said. */
  const safely = <T>(act: () => T, otherwise: T): T => { try { return act(); } catch (error) { console.error("telemetry: the screens were not counted", error); return otherwise; } };
  const now = (): Counting => {
    const { enabled, blocked_by_env, notice_seen, counts_generation = null } = telemetry.status();
    return { untold: enabled && !blocked_by_env && !notice_seen, since: enabled && !blocked_by_env && notice_seen ? counts_generation : null };
  };
  return {
    opened: (request, screen) => safely(() => {
      // one that is not counted would use up the look at the agents that the next one needs
      if (now().since === null) return;
      const surface = telemetrySurface(screen), side = sideOf(telemetry, request);
      if (!surface || !side) return;
      side.open();
      visit({ surface, ingress: ways.get(request), next: true });
    }, undefined),
    used: (request, names, shown = []) => safely(() => {
      const uses = sideOf(telemetry, request);
      if (!uses) return;
      for (const name of names) if (USED.has(name)) uses.count(name);
      for (const name of shown) if (SEEN.has(name)) uses.open().shown.add(name);
    }, undefined),
    settings: (screen, { list, device, changed }) => safely(() => {
      const surface = telemetrySurface(screen), own = changedOnDevice(device, changed), generation = now().since;
      if (surface && own && generation !== null) telemetry.tallySettings({ list, device, kind: PHONES.has(surface) ? "phone" : "computer", changed: { ...own, ...changedShared(shared()) }, generation });
    }, undefined),
    answering: (pane) => safely(() => {
      const ends = telemetry.answering(pane);
      // every card is read off the screen and answered with keys
      return (arrived: boolean) => safely(() => ends(arrived ? "screen" : null), undefined);
    }, () => {}),
    alert: (what, since) => safely(() => { telemetry.tally(`alerts_${what}`, since); }, undefined),
    now: () => safely(now, { untold: false, since: null }),
    told: (notice) => safely(() => { if (notice === NOTICE_VERSION) telemetry.change({ notice_seen: true, notice_version: notice }); }, undefined),
    // the one thing that must not fail in silence: who turns the counts off has to hear when they are not
    off: () => { telemetry.change({ enabled: false }); },
  };
}

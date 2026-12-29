import type { Counting } from "../../../packages/wire/v1.ts";
import type { Counts } from "../../../packages/api/counts.ts";
import { AGENTS, DONE, NOTICE, PRESSED, SHOWN } from "../../../packages/wire/counted.ts";
import { TELEMETRY_COUNTERS, type TelemetryCounter, type TelemetryHarness, type TelemetryIngress, type TelemetryShown, telemetrySurface } from "../../../packages/protocol/telemetry.ts";
import { NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import type { TelemetryVisit } from "./telemetry-records.ts";
import type { Telemetry } from "./telemetry.ts";

/** What the new client counts has a name here: another one does not compile. */
export const NEXT_COUNTED: readonly TelemetryCounter[] = [...DONE, ...PRESSED];
export const NEXT_SHOWN: readonly TelemetryShown[] = SHOWN;
export const NEXT_AGENTS: readonly TelemetryHarness[] = AGENTS;
/** And its notice is the one of today's client. */
export const NEXT_NOTICE: typeof NOTICE_VERSION = NOTICE;

/** The way each request to the new Ovis came in, which only this host's door knows (nextRoutes). */
const ways = new WeakMap<Request, TelemetryIngress>();
export const cameBy = (request: Request, way: TelemetryIngress): void => { ways.set(request, way); };

/** The side of the counts for the window that `request` comes from; null where it does not say how wide that is. */
function sideOf(telemetry: Telemetry, request: Request) {
  const width = request.headers.get("x-ovis-screen");
  return width === "narrow" || width === "wide" ? telemetry.next[width] : null;
}

const among = <T extends string>(names: readonly T[], given: readonly string[]): T[] => given.flatMap((name) => names.find((other) => other === name) ?? []);

/** Counts the new client (next/) among the anonymous counts, on sides of its own. `visit` is how a visit of today's is counted. */
export function nextCounts(telemetry: Telemetry, visit: (visit: TelemetryVisit) => void): Counts {
  /** Counting stops nothing: what cannot be counted is only said. */
  const safely = <T>(act: () => T, otherwise: T): T => { try { return act(); } catch (error) { console.error("telemetry: the new client was not counted", error); return otherwise; } };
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
      for (const name of among(TELEMETRY_COUNTERS, names)) uses.count(name);
      for (const name of among(NEXT_SHOWN, shown)) uses.open().shown.add(name);
    }, undefined),
    answering: (pane) => safely(() => {
      const ends = telemetry.answering(pane);
      // every card of the new client is read off the screen and answered with keys
      return (arrived: boolean) => safely(() => ends(arrived ? "screen" : null), undefined);
    }, () => {}),
    alert: (what, since) => safely(() => { telemetry.tally(`alerts_${what}`, since); }, undefined),
    now: () => safely(now, { untold: false, since: null }),
    told: (notice) => safely(() => { if (notice === NOTICE_VERSION) telemetry.change({ notice_seen: true, notice_version: notice }); }, undefined),
    // the one thing that must not fail in silence: who turns the counts off has to hear when they are not
    off: () => { telemetry.change({ enabled: false }); },
  };
}

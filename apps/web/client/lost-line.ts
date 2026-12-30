import { uuid, within } from "./outbox.ts";
import type { Pcs } from "./pcs.ts";
import { fetch, isReached } from "./way.ts";

/**
 * As the PC takes it (`ClientConnectionEvent` in packages/protocol/socket-frames.ts): `close` when it was heard last, after its line had stood for
 * `elapsed_ms`, and `open` when it was heard again, after so long without it.
 */
interface Step { seq: number; at: number; connection: number; kind: "close" | "open"; socket_state: null; visibility: "visible" | "hidden"; online: boolean; elapsed_ms: number }
/** `lost`: when its PC was heard last, while it does not stand. `steps`: what that PC has not taken yet. `isNew`: some of it was never told. `rests`: something was told just now. */
interface Line { connection: number; since: number; lost: number | null; steps: Step[]; isNew: boolean; rests: boolean }

/** It takes so many steps at once, none longer than a week, and four reports a minute from all windows of a device together. */
const MOST = 16, MOST_MS = 7 * 24 * 60 * 60_000, RESTS_MS = 60_000;

/**
 * Has each PC that this page reaches by itself write into its log when the page had lost it, for how long, whether somebody
 * looked then and whether the device had a network: nobody else can tell why a phone loses its PC again and again. It hears that
 * once the line stands again, and nothing else. What stands behind such a PC is for that one to say.
 */
export function tellLost(pcs: Pick<Pcs, "each" | "latest">): void {
  const id = uuid(), lines = new Map<string, Line>();
  let seq = 0, isHidden = document.hidden, shown = 0;
  document.addEventListener("visibilitychange", () => { isHidden = document.hidden; if (!isHidden) shown = Date.now(); });

  const step = (line: Line, kind: Step["kind"], at: number, ms: number, hidden: boolean): void => {
    const said: Step = { seq: ++seq, at, connection: line.connection, kind, socket_state: null, visibility: hidden ? "hidden" : "visible", online: navigator.onLine, elapsed_ms: Math.min(Math.max(ms, 0), MOST_MS) };
    line.steps = [...line.steps, said].slice(-MOST);
  };
  const tell = (address: string, line: Line): void => {
    if (!line.isNew || line.rests || line.lost !== null) return;
    const events = line.steps;
    line.isNew = false;
    line.rests = true;
    setTimeout(() => { line.rests = false; tell(address, line); }, RESTS_MS);
    void fetch(`${address}/api/connection-diagnostics`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: id, target: "local", events }), signal: within(10_000) })
      // what it refuses it takes at no other time either. What did not arrive goes with the next loss
      .then(({ status }) => { if (status < 500 && status !== 429) line.steps = line.steps.filter((one) => !events.includes(one)); }).catch(() => {});
  };
  const follow = (): void => {
    for (const { address, connection, seen } of pcs.latest()) {
      const line = lines.get(address), now = Date.now();
      if (connection === "lost" && line?.lost === null) {
        line.lost = seen ?? now;
        // on a phone that was put away it is found out only as somebody comes back
        step(line, "close", line.lost, line.lost - line.since, isHidden || shown > line.lost);
      } else if (connection === "live" && !line) {
        if (isReached(address)) lines.set(address, { connection: 1, since: now, lost: null, steps: [], isNew: false, rests: false });
      } else if (connection === "live" && line && line.lost !== null) {
        line.connection += 1;
        step(line, "open", now, now - line.lost, document.hidden);
        Object.assign(line, { since: now, lost: null, isNew: true });
        tell(address, line);
      }
    }
  };
  pcs.each(follow);
  follow();
}

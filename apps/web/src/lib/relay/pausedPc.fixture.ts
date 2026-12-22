import { installOtherPcs, otherPcId, OtherPcs, type OtherPcTransport } from "./otherPcs.ts";

/** Runs `check` with another PC in the list whose session ended as newer windows took its place there; `opens`: sessions opened so far. */
export async function withPausedPc(check: (machineId: string, opens: () => number) => Promise<void>): Promise<void> {
  const serverId = "0123456789abcdef0123456789abcdef";
  const ended = Promise.withResolvers<void>();
  let opens = 0;
  const pcs = new OtherPcs({
    open: () => {
      opens += 1;
      if (opens > 1) return new Promise(() => {});
      return Promise.resolve({
        route: undefined, unreached: "places", close: () => {}, fetch: async () => Response.json({}),
        onRouteChange(told: () => void) { queueMicrotask(told); return () => {}; },
      } as unknown as OtherPcTransport);
    },
    events: () => () => {}, hidden: () => false, onVisibility: () => () => {}, storage: null, foldKey: (id) => id, setTimeout: () => () => {},
  });
  installOtherPcs(pcs);
  const stop = pcs.subscribe(() => { if (pcs.failure(serverId) !== undefined) ended.resolve(); });
  try {
    pcs.setCandidates([{ server_id: serverId, name: "Desk", relay: "wss://relay.ovis.invalid" }]);
    pcs.setInUse(otherPcId(serverId));
    await ended.promise;
    await check(otherPcId(serverId), () => opens);
  } finally {
    stop();
    installOtherPcs(null);
  }
}

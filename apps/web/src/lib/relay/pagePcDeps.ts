import { rosterPath } from "@ovis/sdk/host";
import { collapsedKey } from "../../components/MachineHeader.tsx";
import { keepRosterFeed } from "../rosterFeed.ts";
import { RosterLedger } from "../rosterLedger.ts";
import { machineWithPaneStatus } from "../snapshot.ts";
import { defaultUrl } from "../socketUrl.ts";
import { currentSurface } from "../telemetrySurface.ts";
import { HerdrSocket } from "../ws.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import type { OtherPcsDeps } from "./otherPcs.ts";

/** Browser-owned PC trees use the same roster stream, fold state and connection lifetime on either kind of page. */
export function pagePcDeps(): Omit<OtherPcsDeps, "open" | "account"> {
  return {
    events: (machineId, transport, events) => {
      // that PC's rows as shown, its pane statuses on them: every roster of the feed goes through `ledger` onto them
      let shown: Machine[] = [];
      const ledger = new RosterLedger();
      const socket = new HerdrSocket(defaultUrl(machineId, currentSurface()));
      const stop = keepRosterFeed(socket, transport, {
        ledger,
        opened: () => events.live(true), lost: () => events.live(false), closed: () => events.live(false), polling: (on) => events.polling(on),
        message: (payload, _kept, answer) => {
          if (payload.type === "machines" && answer !== undefined) {
            shown = answer.over(shown);
            events.machines(shown);
          } else if (payload.type === "machine-message") {
            const status = payload.message;
            if (status.type === "pane-status") shown = shown.map((machine) => machine.id === payload.machine_id ? machineWithPaneStatus(machine, status) : machine);
            events.message(payload);
          }
        },
        previous: (id) => shown.find((machine) => machine.id === id),
        // a pushed roster this page could not read in full: that PC's own full read takes its place
        unreadable: () => {
          const ticket = ledger.begin();
          void transport.fetch(rosterPath({ actions: true })).then(async (response) => {
            const read = response.ok ? ((await response.json()) as { machines: Machine[] }).machines : null;
            const answer = read === null ? null : ledger.answer(read, ticket);
            if (read === null) ledger.end(ticket);
            if (answer === null) return;
            shown = answer.over(shown);
            events.machines(shown);
          }).catch(() => { ledger.end(ticket); });
        },
      }, { schedule: (run, ms) => { const timer = window.setInterval(run, ms); return () => window.clearInterval(timer); } });
      return () => { stop(); socket.close(); };
    },
    hidden: () => document.visibilityState === "hidden",
    onVisibility: (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    setTimeout: (run, ms) => { const timer = window.setTimeout(run, ms); return () => window.clearTimeout(timer); },
    storage: (() => { try { return localStorage; } catch { return null; } })(),
    foldKey: (machineId) => collapsedKey(machineId),
  };
}

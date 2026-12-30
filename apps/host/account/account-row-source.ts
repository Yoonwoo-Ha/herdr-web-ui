import { AccountDeviceStore } from "./account-devices.ts";
import type { AccountRowPorts, AccountRowSource } from "./account-device-state.ts";
import type { MuxClock } from "../../../packages/mux/relay-mux-engine.ts";

/**
 * The account rows of whichever relay identity this PC has now: the store is opened for that identity's server id on
 * first use and opened again when the identity changes, so rows written for another identity are never rows here.
 */
export function accountRowsFor(stateDir: string, serverId: () => string | null, ports: AccountRowPorts & { setTimeout?: MuxClock["setTimeout"] }) {
  let open: { serverId: string; store: AccountDeviceStore } | null = null;
  let stopped = false;
  let switching = false;
  const store = (): AccountDeviceStore | null => {
    const id = serverId();
    if (id === null || stopped) return null;
    if (open?.serverId !== id) {
      // a reader the switch's own writes call back (a write settles its notices) sees no rows: the old identity's are
      // ending and the new one's are not open yet. It never starts the switch again.
      if (switching) return null;
      switching = true;
      try {
        // the rows of the identity this PC had end here: their sessions close, and the file is the new identity's (T44)
        if (open !== null) {
          open.store.clear("identity_reset");
        }
        open = { serverId: id, store: new AccountDeviceStore(stateDir, id, ports) };
      } finally { switching = false; }
    }
    return open.store;
  };
  return {
    store,
    stop: () => { stopped = true; },
    blocked: () => store()?.blocked() ?? null,
    missing: () => store()?.missing() ?? true,
    startOver: () => store()?.startOver() ?? false,
    account: () => store()?.account() ?? null,
    observedRemoval: key => store()?.observedRemoval(key),
    rememberRemoved: list => store()?.rememberRemoved(list),
    accountUsedDay: key => store()?.accountUsedDay(key) ?? null,
    rows: () => store()?.rows() ?? [],
    forgetBinding: () => store()?.clear("remove"),
    row: (id) => store()?.row(id) ?? null,
    rename: (id, label) => store()?.rename(id, label) ?? null,
    rowsByKey: (key) => store()?.rowsByKey(key) ?? [],
    standing: (id) => store()?.standing(id) ?? false,
    access: (id) => store()?.access(id) ?? { refused: "not_listed" },
    removeRows: (ids, reason, close, durableDeny) => { store()?.removeRows(ids, reason, close, durableDeny); },
    seen: (id) => { store()?.seen(id); },
  } satisfies AccountRowSource & { store(): AccountDeviceStore | null; stop(): void };
}

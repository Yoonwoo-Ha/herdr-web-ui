import { coreConnection } from "../../herdr-core/runtime.ts";
import { openEventStream } from "../../herdr-core/event-stream.ts";
import { HcError } from "../../herdr-core/connection.ts";
import type { HcMethods, SendResult, Terminal, TerminalRunParams } from "../../herdr-core/hc-api.generated.ts";

/**
 * Every herdr-core call FAP makes, and no other (FAP design 2.2). Upstream hc as installed answers all of them; a core
 * of Ovis's own could implement this interface itself without any caller changing.
 */
export interface FapCore {
  run(spec: TerminalRunParams): Promise<Terminal>;
  /** null only when hc says there is no such terminal; a core that does not answer throws, so nothing reads as gone */
  get(terminal: string): Promise<Terminal | null>;
  /** `only`: hc types nothing unless the program's status is exactly that when it would type */
  send(terminal: string, text: string, only?: "idle" | "done"): Promise<SendResult>;
  interrupt(terminal: string, seconds: number): Promise<HcMethods["terminal.interrupt"]["result"]>;
  kill(terminal: string): Promise<void>;
  /** tells which terminal hc reported on (its status, turn, labels or end), and `null` after events were missed */
  events(listener: (terminal: string | null) => void): () => void;
}

/** how long a dropped event stream waits before it opens again */
const REOPEN_MS = 2_000;
/** The server's hc connection as a FapCore. No call passes `force` or `caller`: hc refuses a blocked program and tags nothing. */
export const hcFapCore: FapCore = {
  run: spec => coreConnection().call("terminal.run", spec),
  get: terminal => coreConnection().call("terminal.get", { terminal }).catch((error: unknown) => {
    if (error instanceof HcError && error.kind === "not_found") return null;
    throw error;
  }),
  send: (terminal, text, only) => coreConnection().call("terminal.send", { terminal, text, ...(only && { if: only }) }),
  interrupt: (terminal, seconds) => coreConnection().call("terminal.interrupt", { terminal, timeout: seconds }),
  kill: async terminal => { await coreConnection().call("terminal.kill", { terminal }); },
  events(listener) {
    let stopped = false, close: (() => void) | null = null, timer: ReturnType<typeof setTimeout> | null = null;
    const again = () => { close?.(); close = null; if (!stopped && !timer) timer = setTimeout(() => { timer = null; open(); }, REOPEN_MS); };
    const open = () => {
      openEventStream(coreConnection(), {
        event: event => { if (event.terminal && !event.machine) listener(event.terminal); },
        resync: () => { listener(null); again(); },
        tooLong: again,
      }).then(({ channel }) => { if (stopped) void channel.close(); else close = () => void channel.close(); }, again);
    };
    open();
    return () => { stopped = true; close?.(); if (timer) clearTimeout(timer); };
  },
};

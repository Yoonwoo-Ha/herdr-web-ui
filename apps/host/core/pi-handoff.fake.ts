import type { HcConnection } from "../../../packages/hc/connection.ts";
import { herdrSocketPath } from "../herdr/client.ts";
import { serveWire } from "../herdr/wire.ts";
import { createAnswers } from "../herdr-core/core-wire-answers.ts";

/** Only hc is simulated. The adapter, wire, write gate and byte handoff are real. */
export function piHandoff(path: string, hooks: {
  /** runs as a write's attach opens, after the write's checks and before its synchronous write gate */
  opening?(): Promise<void>;
  attach(): Promise<void>;
  write(enter: boolean): void;
}) {
  const terminal = { state: "live", cols: 120, rows: 32 };
  const hc = {
    async call(method: string) {
      if (method !== "terminal.get") throw new Error(method);
      return terminal;
    },
    async open(method: string, _params: unknown, _handlers: unknown, _timeout: unknown, beforeWrite?: () => void) {
      if (method !== "terminal.attach") throw new Error(method);
      await hooks.opening?.();
      beforeWrite?.();
      await hooks.attach();
      return { result: { terminal }, channel: {
        close: async () => {},
        write(bytes: string) { hooks.write(bytes === "\r"); return true; },
      } };
    },
  };
  const answer = createAnswers(hc as unknown as HcConnection, () => 0, () => {}, {}, () => {},
    {} as Parameters<typeof createAnswers>[5]);
  const saved = process.env.HERDR_SOCKET;
  process.env.HERDR_SOCKET = path + ".wire";
  const stop = serveWire(herdrSocketPath(), {
    call: (method, params, handOff, beforeWrite) => answer({ method, params, handOff, beforeWrite }),
    subscribe() { throw new Error("unexpected subscription"); },
  });
  return async () => {
    stop();
    if (saved === undefined) delete process.env.HERDR_SOCKET;
    else process.env.HERDR_SOCKET = saved;
  };
}

import type { HcConnection } from "../../../packages/hc/connection.ts";
import { HerdrError, herdrRpc, herdrSocketPath, paneSendKeys, paneSendText } from "../herdr/client.ts";
import { serveWire } from "../herdr/wire.ts";
import { createAnswers } from "../herdr-core/core-wire-answers.ts";
import { HERDR_CORE, serveRuntime } from "../runtime/capabilities.ts";

/** hc's first paint for a program that asked for kitty's keys (`kittyEvents`: with event types) or none; `conpty`: on Windows */
export const PAINTS = {
  kitty: "\u001b[=5;1u\u001b[?9001l", kittyEvents: "\u001b[=7;1u\u001b[?9001l", legacy: "\u001b[=0;1u\u001b[?9001l",
  conpty: "\u001b[=0;1u\u001b[?9001h", conptyKitty: "\u001b[=5;1u\u001b[?9001h",
} as const;

/**
 * The pane `p` on a stand-in for hc 0.1.23: the adapter, the wire and the client are real. hc holds a key sent by name
 * until nobody has typed for 3 s, our paste included, and presses it on whatever the box holds by then: here another
 * client has added a letter meanwhile. `input`: what reached the program, and on which box. `painted`: hc has painted the
 * attach a key goes on, and the key has not gone yet. `held`: hc holds a key sent by name. `reached`: the program got a
 * key, `typed`: as input hc counts as the person's typing. `herdr`: the socket of a stand-in for Herdr that answers every other call, for a pane without our paste.
 */
export function holdingCore(path: string, { paint = PAINTS.kitty, pasted, painted, held, reached, typed, cutsLine, herdr }: {
  paint?: string; pasted?: () => void; painted?: () => void; held?: () => void; reached?: (input: string) => void; typed?: () => void; cutsLine?: (input: string) => boolean; herdr?: string;
} = {}) {
  // a harness replaces the client's two writes with a list of its own: here they go to the pane
  for (const write of [paneSendText, paneSendKeys]) (write as { mockRestore?: () => void }).mockRestore?.();
  const input: string[] = [];
  const got = (key: string): void => { input.push(`${key} on ${box}`); reached?.(key); };
  const terminal = { state: "live", cols: 120, rows: 32 };
  let box = "the empty box";
  const hc = {
    async call(method: string, params: { keys?: string[] }, _timeout?: number, _signal?: AbortSignal, begin?: () => void, confirm?: () => Promise<void>) {
      if (method === "terminal.get") return terminal;
      if (method !== "terminal.keys") throw new Error(method);
      await confirm?.();
      begin?.();
      if (box === "the paste") box = "a changed box";
      held?.();
      got(`${params.keys!.join(" ")} by name`);
      return { turn: 0 };
    },
    async open(method: string, _params: unknown, handlers: { onData(bytes: Uint8Array): void; onClose(reason?: Record<string, unknown>): void }, _timeout: unknown, beforeWrite?: () => void) {
      if (method !== "terminal.attach") throw new Error(method);
      beforeWrite?.();
      queueMicrotask(() => {
        if (box === "the paste" || herdr !== undefined) painted?.();
        handlers.onData(new TextEncoder().encode(paint));
      });
      return { result: { terminal }, channel: {
        close: async () => {},
        write(bytes: string) {
          if (bytes.startsWith("\u001b[200~")) { box = "the paste"; pasted?.(); }
          else { typed?.(); got(JSON.stringify(bytes)); }
          return true;
        },
        // a card's own keys, typed as hc's automatic input
        writeAutomatic(bytes: string) {
          got(JSON.stringify(bytes));
          if (cutsLine?.(bytes)) handlers.onClose({ reason: "connection_lost" });
          return true;
        },
      } };
    },
  };
  const answer = createAnswers(hc as unknown as HcConnection, () => 0, () => {}, {}, () => {}, {} as Parameters<typeof createAnswers>[5]);
  const saved = process.env.HERDR_SOCKET;
  process.env.HERDR_SOCKET = `${path}.wire`;
  serveRuntime(HERDR_CORE);
  const stop = serveWire(herdrSocketPath(), {
    call: async (method, params, handOff, beforeWrite) => {
      if (method.startsWith("pane.send_")) return answer({ method, params, handOff, beforeWrite });
      if (herdr === undefined) return { error: { code: "unsupported", message: method } };
      return herdrRpc(method, params, herdr).then((result) => ({ result }),
        (error: unknown) => ({ error: { code: error instanceof HerdrError ? error.code : "socket_error", message: String(error) } }));
    },
    subscribe() { throw new Error("unexpected subscription"); },
  });
  return { input, [Symbol.dispose]() {
    stop();
    serveRuntime(null);
    if (saved === undefined) delete process.env.HERDR_SOCKET;
    else process.env.HERDR_SOCKET = saved;
  } };
}

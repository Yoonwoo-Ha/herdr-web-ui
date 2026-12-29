/** Chrome over its DevTools Protocol (packages/browser/cdp.ts), and how the agent's browser has that: on a pipe. */
import type { Readable, Writable } from "node:stream";
import { Cdp } from "../../../../packages/browser/cdp.ts";

export * from "../../../../packages/browser/cdp.ts";

/** Chrome on the pipe that it opens on two of its file descriptors: each message is ended by a NUL byte. */
export function overPipe(output: Writable, input: Readable): Cdp {
  // a write to a browser that is already gone fails. Its end, heard next, is what refuses the calls: the failed write
  // is no error of the host's own
  output.on("error", () => undefined);
  const cdp = new Cdp((message) => { output.write(`${JSON.stringify(message)}\0`); });
  let buffer = "";
  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\0"); at >= 0; at = buffer.indexOf("\0")) {
      const text = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      cdp.hears(text);
    }
  });
  return cdp;
}

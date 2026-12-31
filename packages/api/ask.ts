/** `kind`: the runtime's own word for why, as `conflict`; `unsure` where it was asked and nobody knows whether it was done; `not_running` where there is nobody to ask. */
export class Refusal extends Error { constructor(message: string, readonly kind?: string) { super(message); } }
/** Nothing came in time. A runtime that is busy for a moment is there all the same. */
export class Late extends Refusal {}

/**
 * Asks herdr or herdr-core one thing over its socket (on Windows, its pipe): one connection, one line of JSON each way.
 * Both read the same line, herdr passing over the `jsonrpc` it does not need. `still` throws where it is not to be asked any more: it is
 * called as the connection is there, right before the line goes out, so what it finds out about who listens is of whoever gets the line.
 */
export function ask(socket: string, method: string, params: object = {}, ms = 10_000, still = (): void => {}): Promise<unknown> {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const fail = (why: string, kind?: string, As = Refusal): void => reject(new As(`${method}: ${why}`, kind));
  const timer = setTimeout(() => fail(`no answer in ${ms} ms`, "unsure", Late), ms);
  let left = Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: "1", method, params })}\n`);
  const parts: Buffer[] = [];
  /** A socket may take only the first part, and asks for the rest with `drain`. */
  const send = (connection: Bun.Socket): void => { left = left.subarray(Math.max(0, connection.write(left))); };
  // herdr reads a connection as soon as it is there, and one without a word yet only 100 ms later. So the line goes out
  // from `open` itself: from the "connect" of node:net it came too late 9 times out of 10. And it connects in a turn of its
  // own, as `open` comes only after all that whoever got the answer before still does with it
  const connecting = new Promise((resolve) => setImmediate(resolve)).then(() => Bun.connect({ unix: socket, socket: {
    open(connection) {
      try { still(); } catch (error) { left = left.subarray(left.length); return reject(error as Error); }
      send(connection);
    },
    drain: send,
    data(_, part) {
      const end = part.indexOf("\n");
      parts.push(end < 0 ? part : part.subarray(0, end));
      if (end < 0) return;
      try {
        const answer = JSON.parse(Buffer.concat(parts).toString()) as { result?: unknown; error?: { message: string; code?: unknown; data?: { kind?: string } } };
        if (answer.error) fail(answer.error.message, answer.error.data?.kind ?? (typeof answer.error.code === "string" ? answer.error.code : undefined));
        else resolve(answer.result);
      } catch { fail("the answer is no JSON", "unsure"); }
    },
    error: (_, error) => fail(error.message, "unsure"),
    close: () => fail("closed without an answer", "unsure"),
  } }));
  connecting.catch((error: Error & { code?: string }) => fail(error.message, error.code === "ENOENT" || error.code === "ECONNREFUSED" ? "not_running" : undefined));
  return promise.finally(() => {
    clearTimeout(timer);
    // one that opens only now must not ask any more: who asked was told that it failed
    left = left.subarray(left.length);
    void connecting.then((connection) => connection.end(), () => {});
  });
}

/** For a terminal that was to be opened: the system's own words for a folder nobody may go into say nothing to whoever pressed a button. */
export function closedFolder(error: unknown): never {
  throw error instanceof Error && /permission denied|access is denied/i.test(error.message) ? new Error("This folder cannot be opened. Check its permissions on the PC", { cause: error }) : error;
}

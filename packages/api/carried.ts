import { AGAIN, type Wired } from "./terminals.ts";

/** So many parts go out before the page has read the first of them: with one, each would wait for a word to come back. */
const AHEAD = 4;

/** A stream of events over a WebSocket, for a page that has few connections (apps/web/client/over-socket.ts): it sends a message for each part that it has read. */
export function carried(begin: () => Response): Wired {
  let more = (): void => {}, stop = (): void => {};
  return {
    bind(wire) {
      const body = begin().body!.getReader(), end = (): void => wire.close(AGAIN);
      more = () => void body.read().then(({ value }) => { if (value) wire.send(value); else end(); }).catch(end);
      stop = () => void body.cancel().catch(() => {});
      for (let part = 0; part < AHEAD; part++) more();
    },
    message: () => more(),
    close: () => stop(),
  };
}

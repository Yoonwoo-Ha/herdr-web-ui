/** So long a proxy may take that never says that it knows no WebSockets. */
const OPEN_MS = 5_000;
/** So long a request takes the place of one that did not open, and then half as long again each time, to an hour. */
const FIRST_MS = 6_000, MOST_MS = 3_600_000;
/** Whether this page asked for one before, whether one opened at the last try, and how long the next request takes the place of one. */
let again = false, opened = false, stands = FIRST_MS;
/** For so long after somebody came back to the page their PC is taken to be there, if it was. */
const BACK_MS = 1_000;
let back = -BACK_MS;
globalThis.document?.addEventListener("visibilitychange", () => { back = performance.now(); });

/**
 * What a PC tells without an end, over a WebSocket, and as the answer to a request would have it. null where none opens:
 * a request then says why, or brings the same. `isThere` fails where the PC is off. It is asked before each but the first,
 * right after the page came from there, and the one for somebody who comes back, who would wait for that: a browser holds
 * WebSockets back for seconds after some that failed, Firefox for most of a minute after those of ten windows, also once
 * the PC is there again.
 */
export async function overSocket(open: () => WebSocket, isThere: () => Promise<unknown>, signal: AbortSignal): Promise<Response | null> {
  const asks = again && !(opened && performance.now() - back < BACK_MS);
  again = true;
  opened = false;
  if (asks) await isThere();
  // an old Safari throws where the page's rules name no WebSocket
  const answer = await answered(open, signal).catch(() => null);
  if (answer) { opened = true; stands = FIRST_MS; }
  return answer;
}

/** What a window of this browser has on its way: the requests that stand in the place of a WebSocket, each with when it began, and how many others. */
interface Has { from: string; stands: readonly (readonly [name: string, since: number])[]; others: number }
/** What the windows say to each other: one wants to know that of each, each tells it, and one of those requests is to end. */
type Said = { asks: true } | Has | { ends: string };
const nameless = (): string => `${Date.now()} ${Math.random()}`, ME = nameless();
const standing = new Map<string, { since: number; end: () => void }>(), windows = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("ovis-next-room");
let others = 0;
const mine = (): Has => ({ from: ME, stands: [...standing].map(([name, { since }]) => [name, since]), others });
windows?.addEventListener("message", ({ data }: MessageEvent<Said>) => {
  if ("ends" in data) standing.get(data.ends)?.end();
  if ("asks" in data) windows.postMessage(mine() satisfies Said);
});
/** So many connections has a browser for one address without https. */
const CONNECTIONS = 6;
/** So long an answer may take before somebody looks whether they are all gone, and half as long again before each further look, up to the last of these; and so long the other windows have to say what they have. */
const ROOM_MS = 300, MOST_ROOM_MS = 3_000, HEAR_MS = 50;
/** Who has waited so long takes it that one more connection is gone than the windows know of: to a picture, to a file that still comes, or to a window that the browser has put to sleep. */
const LONG_MS = 2_000;
/** Where all of the connections are gone to other requests than the one that waits, the one that has stood longest in the place of a WebSocket ends, and its window tries that anew. */
function makeRoom(isDue: (taken: number) => boolean): void {
  const all = new Map<string, Has>(), hear = ({ data }: MessageEvent<Said>): void => { if ("from" in data) all.set(data.from, data); };
  windows?.addEventListener("message", hear);
  windows?.postMessage({ asks: true } satisfies Said);
  setTimeout(() => {
    windows?.removeEventListener("message", hear);
    // counted only now: a busy page looks before it has taken the answers that are there already
    all.set(ME, mine());
    const stands = [...all.values()].flatMap((one) => one.stands), [first] = stands.sort(([, one], [, other]) => one - other);
    if (!isDue(stands.length + [...all.values()].reduce((sum, one) => sum + one.others, 0) - 1) || !first) return;
    const [ends] = first;
    if (standing.has(ends)) standing.get(ends)!.end(); else windows?.postMessage({ ends } satisfies Said);
  }, HEAR_MS);
}
/** Asks something that somebody waits for, as a message that goes out, and makes room for it among all windows until it is answered. Two looks in a row have to find no connection free: as a page begins it asks for many things at once, which are soon done. */
export async function withRoom<T>(ask: () => Promise<T>): Promise<T> {
  let looks: ReturnType<typeof setTimeout>, waits = true, was = false;
  const since = performance.now(), isDue = (taken: number): boolean => { const full = taken + (performance.now() - since > LONG_MS ? 1 : 0) >= CONNECTIONS, due = waits && was && full; was = full; return due; };
  const look = (after: number): void => { looks = setTimeout(() => { makeRoom(isDue); look(Math.min(1.5 * after, MOST_ROOM_MS)); }, after); };
  look(ROOM_MS);
  others += 1;
  try { return await ask(); } finally { waits = false; others -= 1; clearTimeout(looks!); }
}

/**
 * Ends the request that takes its place after a while, for another try: it keeps one of the browser's six connections,
 * and with six windows on such requests nothing else goes out of any of them. The PC or the network may only have been away.
 */
export function inItsPlace(left: AbortSignal): AbortSignal {
  const over = new AbortController(), name = nameless(), end = (): void => { standing.delete(name); over.abort(); };
  standing.set(name, { since: Date.now(), end });
  if (left.aborted) end();
  left.addEventListener("abort", end);
  // one that was refused at once says nothing of how long the next may stand
  setTimeout(() => { if (over.signal.aborted) return; stands = Math.min(1.5 * stands, MOST_MS); end(); }, stands);
  return over.signal;
}

/** The PC sends a few parts ahead, and one more for each that was read, so that it writes nothing for a page that does not read, as over a request (`streamed` in packages/api/index.ts). */
async function answered(open: () => WebSocket, signal: AbortSignal): Promise<Response | null> {
  if (signal.aborted) return null;
  const socket = open(), parts: Uint8Array[] = [];
  let body: ReadableStreamDefaultController<Uint8Array> | undefined, came = (): void => {};
  socket.binaryType = "arraybuffer";
  socket.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => { parts.push(new Uint8Array(data)); came(); };
  return await new Promise((resolve) => {
    // at once, also where the other end does not answer to that any more
    const end = (): void => {
      socket.onclose = socket.onmessage = null;
      signal.removeEventListener("abort", end);
      clearTimeout(late);
      socket.close(1000);
      resolve(null);
      body?.close();
    };
    const late = setTimeout(end, OPEN_MS);
    signal.addEventListener("abort", end);
    socket.onclose = end;
    socket.onopen = () => {
      clearTimeout(late);
      resolve(new Response(new ReadableStream<Uint8Array>({
        start(stream) { body = stream; },
        async pull(stream) {
          while (!parts.length) await new Promise<void>((next) => { came = next; });
          stream.enqueue(parts.shift()!);
          socket.send("more");
        },
      }, { highWaterMark: 0 })));
    };
  });
}

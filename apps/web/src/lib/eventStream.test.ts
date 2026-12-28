import { expect, it } from "bun:test";
import { getTransport, setTransport, type EventSourceLike } from "../../../../next/bridge/lib/transport.ts";
import { keepEventStream } from "./eventStream.ts";

// how a stream is kept is packages/sdk/event-source.test.ts's to say
it("opens a stream by the page's own line, hears it, and closes it", () => {
  const before = getTransport(), opened: { path: string; source: EventSourceLike; closed: boolean }[] = [], seen: string[] = [];
  setTransport({ ...before, openEventSource: (path) => {
    const one = { path, closed: false, source: { readyState: 1, onopen: null, onerror: null, onmessage: null, close: () => { one.closed = true; } } as unknown as EventSourceLike };
    opened.push(one);
    return one.source;
  } });
  try {
    const stop = keepEventStream("/api/machines/events", { opened: () => seen.push("opened"), lost: () => {}, closed: () => {}, message: ({ data }) => seen.push(data) });
    const { source } = opened[0]! as unknown as { source: { onopen(): void; onmessage(event: MessageEvent<string>): void } };
    source.onopen();
    source.onmessage(new MessageEvent("message", { data: "a" }));
    expect([opened.map(({ path }) => path), seen]).toEqual([["/api/machines/events"], ["opened", "a"]]);
    stop();
    expect(opened[0]!.closed).toBe(true);
  } finally { setTransport(before); }
});

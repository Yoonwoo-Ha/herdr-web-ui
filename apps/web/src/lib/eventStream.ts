import { keepEventSource, type OvisEventSourceHandlers } from "../../../../packages/sdk/event-source.ts";
import { getTransport, type EventSourceLike } from "../../../../next/bridge/lib/transport.ts";

export type EventStreamHandlers = OvisEventSourceHandlers<MessageEvent<string>>;

/** A replacement stream must use the page's current transport, including after a relay change. */
export function keepEventStream(url: string, handlers: EventStreamHandlers, open: (url: string) => EventSourceLike = (target) => getTransport().openEventSource(target)): () => void {
  return keepEventSource(url, handlers, open);
}

/**
 * How many agents of this PC are at work, or wait for what they left running, from what the status hub tells every page. A
 * frame that says so is enough. One that says that an agent rests does not tell what goes on in its background, so the panes
 * are read then: passively, as a reading that settles a turn would let a waiting message go.
 */
import type { HerdrPane, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { HerdrError } from "../../herdr/channel.ts";

type Row = Pick<HerdrPane, "pane_id" | "agent_status" | "background_tasks" | "background_wait">;

/** Several frames come with one change. */
const SETTLE_MS = 1_000;
/** And so often they are read in any case. What the hub finds as it starts, or once herdr is back, it tells no page: an end that was missed so must not keep the PC awake for ever, nor a beginning let it sleep. */
const AGAIN_MS = 60_000;
/** Where they cannot be read, what was known stands for so long after herdr was there last: it may be started anew, and come back with the same panes. */
const KNOWN_MS = 5 * 60_000;
/** Of an error of herdr's only these say that it is not there: one that answers too late, or what cannot be read, is at work. */
const GONE = new Set(["connect_failed", "closed", "socket_error"]);

/** One that asks its person something waits for them, however long: that keeps no PC awake. */
const isAtWork = ({ agent_status: status, background_tasks: tasks, background_wait: waits }: Partial<Row>): boolean => status === "working" || waits === true || (tasks ?? 0) > 0;

export function agentsAtWork(read: () => Promise<{ panes: readonly Row[] }>, tell: (count: number) => void, againMs = AGAIN_MS, knownMs = KNOWN_MS): { hear(message: ServerMessage): void; look(): Promise<void>; stop(): void } {
  let working = new Set<string>(), soon: ReturnType<typeof setTimeout> | undefined, reading: Promise<void> | undefined, more = false, stopped = false, wasThere = Date.now();
  const is = (now: Set<string>): void => {
    working = now;
    if (!stopped) tell(now.size);
  };
  const readOnce = async (): Promise<void> => {
    const panes = await read().then(({ panes }) => panes, (error: unknown) => { if (error instanceof HerdrError && !GONE.has(error.code)) wasThere = Date.now(); return null; });
    if (panes) wasThere = Date.now();
    else if (Date.now() - wasThere < knownMs) return;
    is(new Set((panes ?? []).filter(isAtWork).map(({ pane_id: id }) => id)));
  };
  const look = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    more = true;
    return reading ??= (async () => { try { while (more && !stopped) { more = false; await readOnce(); } } finally { reading = undefined; } })();
  };
  const lookSoon = (): void => {
    if (soon !== undefined || stopped) return;
    soon = setTimeout(() => { soon = undefined; void look(); }, SETTLE_MS);
    soon.unref();
  };
  const every = setInterval(() => void look(), againMs);
  every.unref();
  return {
    hear(message) {
      // every program of this PC's terminals has ended
      if (message.type === "terminals-lost") is(new Set());
      if (message.type === "session-changed" || message.type === "terminals-lost") return lookSoon();
      if (message.type !== "pane-status" && message.type !== "pane-exited") return;
      wasThere = Date.now();
      const { pane_id: id } = message, was = working.has(id);
      // what is being read now may be older than this
      more = true;
      if (message.type === "pane-exited") { if (was) is(new Set([...working].filter((one) => one !== id))); }
      else if (isAtWork(message)) { if (!was) is(new Set([...working, id])); }
      else if (was) lookSoon();
    },
    look,
    stop() { stopped = true; clearInterval(every); clearTimeout(soon); },
  };
}

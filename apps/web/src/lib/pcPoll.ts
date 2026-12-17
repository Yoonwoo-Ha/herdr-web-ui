import { useEffect, useRef, useState } from "react";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import { ApiError } from "@ovis/sdk/host";
import { usePageVisible } from "./visibility.ts";

const ASK_TIMEOUT_MS = 4000;

/**
 * This PC cannot say, and asking again will not change that until its bridge does. A bridge from
 * before the route answers 404 or 405; one that has a browser token set refuses what its allowlist does
 * not know with 401 or 403. For the PC this browser talks to itself, 401 means signed out, which
 * is not a reason to stop asking.
 */
function pcCannotSay(error: unknown, machineId: string): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 404 || error.status === 405) return true;
  return machineId !== LOCAL_MACHINE && (error.status === 401 || error.status === 403);
}

export interface PcPoll<T> {
  answer: T | null;
  unavailable: boolean;
}

/** `pollMs`: the pause between one answer and the next ask. `staleMs`: an answer this old is dropped once an ask fails or the asking starts again. */
export interface PcPollTiming {
  readonly pollMs: number;
  readonly staleMs: number;
}

/**
 * What a PC says of itself (its load, its relay usage), asked while `enabled` and the page is shown. A PC that cannot
 * say (pcCannotSay) is not asked again until `retryKey` changes. `ask` is the same function at every render.
 */
export function usePcPoll<T>(ask: (machineId: string, signal: AbortSignal) => Promise<T>, { pollMs, staleMs }: PcPollTiming, machineId: string, enabled: boolean, retryKey: string): PcPoll<T> {
  const [state, setState] = useState<PcPoll<T>>({ answer: null, unavailable: false });
  const visible = usePageVisible();
  const missing = useRef<string | null>(null);
  const answeredAt = useRef(0);

  useEffect(() => {
    if (!enabled || !visible || missing.current === retryKey) return;
    if (Date.now() - answeredAt.current > staleMs) setState((last) => last.answer === null ? last : { answer: null, unavailable: false });
    const abort = new AbortController();
    let timer: number | undefined;
    const load = async () => {
      try {
        const answer = await ask(machineId, AbortSignal.any([abort.signal, AbortSignal.timeout(ASK_TIMEOUT_MS)]));
        if (abort.signal.aborted) return;
        missing.current = null;
        answeredAt.current = Date.now();
        setState({ answer, unavailable: false });
      } catch (error) {
        if (abort.signal.aborted) return;
        if (pcCannotSay(error, machineId)) {
          missing.current = retryKey;
          setState({ answer: null, unavailable: true });
          return;
        }
        if (Date.now() - answeredAt.current > staleMs) setState((last) => last.answer === null ? last : { answer: null, unavailable: false });
      }
      timer = window.setTimeout(() => void load(), pollMs);
    };
    void load();
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [ask, pollMs, staleMs, machineId, enabled, visible, retryKey]);

  return state;
}

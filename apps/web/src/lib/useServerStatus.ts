import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { usePageVisible } from "./visibility.ts";

export interface ServerStatusOptions<T> {
  read: () => Promise<T>;
  delay: (status: T | null) => number;
  enabled?: boolean;
  clearWhenDisabled?: boolean;
  /** Return true when the poll should stop after this error. */
  onError?: (error: unknown) => boolean | void;
  onSuccess?: (status: T) => void;
}

export interface ServerStatus<T> {
  status: T | null;
  setStatus: Dispatch<SetStateAction<T | null>>;
  mounted: RefObject<boolean>;
  refresh: () => void;
}

/** Reads one server status while this page is visible, retaining the last answer across failures. */
export function useServerStatus<T>({ read, delay, enabled = true, clearWhenDisabled = true, onError, onSuccess }: ServerStatusOptions<T>): ServerStatus<T> {
  const [status, setStatus] = useState<T | null>(null);
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false);
  const visible = usePageVisible();

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const reread = useCallback(() => setRefresh((value) => value + 1), []);

  useEffect(() => {
    if (!enabled && clearWhenDisabled) {
      setStatus(null);
      return;
    }
    if (!enabled) return;
    if (!visible) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    async function poll(): Promise<void> {
      let nextDelay = delay(null);
      try {
        const next = await read();
        if (stopped) return;
        onSuccess?.(next);
        setStatus((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
        nextDelay = delay(next);
      } catch (error) {
        if (stopped) return;
        if (onError?.(error) === true) return;
      }
      if (!stopped) timer = setTimeout(() => void poll(), nextDelay);
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [clearWhenDisabled, delay, enabled, onError, onSuccess, read, refresh, visible]);

  return { status, setStatus, mounted, refresh: reread };
}

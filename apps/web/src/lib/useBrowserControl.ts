/**
 * An agent's control of the browser panel this window shows (packages/protocol/browser-control.ts), read from the
 * server for as long as the panel is shown: each read waits on the server until the control or its page changes, so
 * a panel nobody drives costs one waiting request. The person's input goes to the page through the server, which
 * gives the page to the person before it sends anything on.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "@ovis/sdk/host";
import type { ControlState, PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { host } from "./host.ts";

type Requests = Pick<typeof host.browser, "controlState" | "input" | "handBack">;

const RETRY_MS = 3_000;

interface Wheel { dx: number; dy: number; sending: boolean; live: boolean }
const newWheel = (): Wheel => ({ dx: 0, dy: 0, sending: false, live: true });

export interface BrowserControlView {
  state: ControlState | null;
  input: (input: PersonInput) => void;
  handBack: () => void;
}

export function useBrowserControl(panelId: string | null, requests: Requests = host.browser): BrowserControlView {
  const [read, setRead] = useState<{ panelId: string; state: ControlState } | null>(null);
  // the wheel steps added up while one is on its way, for one panel: a buffer that another panel or a hand-back
  // replaced sends nothing more
  const wheel = useRef<Wheel>(newWheel());
  useEffect(() => {
    if (panelId === null) return;
    const stop = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const next = (after?: number): void => {
      requests.controlState(panelId, after, stop.signal).then((state) => {
        if (stop.signal.aborted) return;
        setRead({ panelId, state });
        next(state.seq);
      }, (error: unknown) => {
        // a closed panel has no control to read; the panel itself leaves through the panel store
        if (stop.signal.aborted || (error instanceof ApiError && error.code === "browser_panel_closed")) return;
        retry = setTimeout(() => next(after), RETRY_MS);
      });
    };
    next();
    wheel.current = newWheel();
    return () => { stop.abort(); clearTimeout(retry); wheel.current.live = false; };
  }, [panelId, requests]);

  const input = useCallback((given: PersonInput): void => {
    if (panelId === null) return;
    if (given.kind !== "scroll") {
      void requests.input(panelId, given).catch(() => undefined);
      return;
    }
    const buffer = wheel.current;
    buffer.dx += given.dx;
    buffer.dy += given.dy;
    if (buffer.sending) return;
    const send = (): void => {
      const { dx, dy } = buffer;
      buffer.dx = 0;
      buffer.dy = 0;
      buffer.sending = true;
      void requests.input(panelId, { kind: "scroll", dx, dy }).catch(() => undefined).finally(() => {
        buffer.sending = false;
        if (buffer.live && (buffer.dx !== 0 || buffer.dy !== 0)) send();
      });
    };
    send();
  }, [panelId, requests]);

  const handBack = useCallback((): void => {
    if (panelId === null) return;
    // wheel steps still waiting would take the page straight back
    wheel.current.live = false;
    wheel.current = newWheel();
    void requests.handBack(panelId).catch(() => undefined);
  }, [panelId, requests]);

  return { state: read !== null && read.panelId === panelId ? read.state : null, input, handBack };
}

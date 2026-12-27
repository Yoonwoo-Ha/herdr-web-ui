/**
 * An agent's control of the browser panel this window shows (packages/protocol/browser-control.ts), read from the
 * server for as long as the panel is shown: each read waits on the server until the control or its page changes, so
 * a panel nobody drives costs one waiting request. The person's input goes to the page through the server, which
 * gives the page to the person before it sends anything on.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "@ovis/sdk/host";
import type { ControlState, PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { host } from "../../../../next/bridge/lib/host.ts";
import { usePageVisible } from "./visibility.ts";

type Requests = Pick<typeof host.browser, "controlState" | "input" | "handBack">;

const RETRY_MS = 3_000;

interface Wheel { dx: number; dy: number; meant: string | undefined; sending: boolean; live: boolean }
const newWheel = (): Wheel => ({ dx: 0, dy: 0, meant: undefined, sending: false, live: true });

export interface BrowserControlView {
  state: ControlState | null;
  /** `seen`: the page or the window that they had before them as they did it, where that matters (BrowserControlView.tsx). */
  input: (input: PersonInput, seen: string | undefined) => void;
  handBack: () => void;
}

/**
 * `pauseHidden`: nothing is read while this window is hidden (minimized, another browser tab in front), as for a paired
 * PC's page, whose frames cross the relay. What was read is forgotten whenever reading stops, and once the panel is
 * closed: the page shows, and takes input, only as a read made since answers it.
 */
export function useBrowserControl(panelId: string | null, requests: Requests = host.browser, pauseHidden = false): BrowserControlView {
  const [read, setRead] = useState<{ panelId: string; state: ControlState } | null>(null);
  const visible = usePageVisible();
  const reading = visible || !pauseHidden ? panelId : null;
  // the wheel steps added up while one is on its way, for one panel: a buffer that another panel or a hand-back
  // replaced sends nothing more
  const wheel = useRef<Wheel>(newWheel());
  useEffect(() => {
    if (reading === null) return;
    const stop = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const next = (after?: number): void => {
      requests.controlState(reading, after, stop.signal).then((state) => {
        if (stop.signal.aborted) return;
        setRead({ panelId: reading, state });
        next(state.seq);
      }, (error: unknown) => {
        if (stop.signal.aborted) return;
        // a closed panel has no control to read; the panel itself leaves through the panel store
        if (error instanceof ApiError && error.code === "browser_panel_closed") { setRead(null); return; }
        retry = setTimeout(() => next(after), RETRY_MS);
      });
    };
    next();
    wheel.current = newWheel();
    return () => { stop.abort(); clearTimeout(retry); wheel.current.live = false; setRead(null); };
  }, [reading, requests]);

  // the page as a read made since reading last started answered it: input goes to no page that is not shown
  const shown = read !== null && read.panelId === reading ? read : null;
  const target = shown?.panelId ?? null, state = shown?.state ?? null;
  const input = useCallback((given: PersonInput, seen: string | undefined): void => {
    if (target === null || state === null) return;
    // an Ovis that says nothing of windows takes no name of one
    const panelId = target, meant = state.control?.window === undefined ? undefined : seen;
    if (given.kind !== "scroll") {
      void requests.input(panelId, given, meant).catch(() => undefined);
      return;
    }
    const buffer = wheel.current;
    // what is left of the steps over another one goes nowhere
    if (buffer.meant !== meant) Object.assign(buffer, { dx: 0, dy: 0, meant });
    buffer.dx += given.dx;
    buffer.dy += given.dy;
    if (buffer.sending) return;
    const send = (): void => {
      const { dx, dy, meant } = buffer;
      buffer.dx = 0;
      buffer.dy = 0;
      buffer.sending = true;
      void requests.input(panelId, { kind: "scroll", dx, dy }, meant).catch(() => undefined).finally(() => {
        buffer.sending = false;
        if (buffer.live && (buffer.dx !== 0 || buffer.dy !== 0)) send();
      });
    };
    send();
  }, [target, state, requests]);

  const handBack = useCallback((): void => {
    if (target === null) return;
    // wheel steps still waiting would take the page straight back
    wheel.current.live = false;
    wheel.current = newWheel();
    void requests.handBack(target).catch(() => undefined);
  }, [target, requests]);

  return { state, input, handBack };
}

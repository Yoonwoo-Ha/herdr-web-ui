/**
 * A page as its controls meet it (controlled-page.ts ControlledPage), for tests of what drives one: `fakePage`.
 *
 * And its DevTools Protocol as an agent's connection meets it (PageWire), for tests of agent-cdp.ts
 * and of the controls that hand it out: `fakeWire`. It records each call sent on, each call cancelled and each session opened and
 * ended; each call is answered at once with its method, unless `hold` keeps its answer back, and `event` plays an event
 * of the browser to whoever listens. `holdAttach` keeps the next session, once it was `asked` for, from opening until
 * `open` is called; `failAttach` makes the next one fail. `stops` counts the pages on their way that were stopped.
 */
import { CONTROL_VIEWPORT } from "../../../../packages/protocol/browser-control.ts";
import type { CdpEvent, CdpReply } from "./chrome-cdp.ts";
import type { ControlledPage, PageView, PageWire } from "./controlled-page.ts";
import type { InputCall } from "./page-input.ts";

/** Input as a test reads it, one line for each thing done: `click 5,6`, `scroll 0,120`, `type hi`, `press Enter`. */
export const inputLines = (calls: readonly InputCall[]): string[] => calls.flatMap(([method, params]) => {
  const { type = method, x, y, deltaX, deltaY, key, text } = params as Record<string, string | number>;
  switch (type) {
    case "mousePressed": return [`click ${x},${y}`];
    case "mouseWheel": return [`scroll ${deltaX},${deltaY}`];
    case "keyDown": case "rawKeyDown": return [`press ${key}`];
    case "Input.insertText": return [`type ${text}`];
    // the mouse on its way there, and what was pressed let go
    default: return [];
  }
});

/** A page of `url` that does nothing but tell `sent` what it was given to do, but for what `given` has it do. It runs, and opens no window. */
export function fakePage(url: string, sent: (line: string) => void, given: Partial<ControlledPage> = {}): ControlledPage {
  let view: PageView | null = null;
  const size = () => ({ width: (view ?? CONTROL_VIEWPORT).width, height: (view ?? CONTROL_VIEWPORT).height });
  const page: ControlledPage = {
    targetId: "target-1", wire: fakeWire("target-1").wire, url: () => url, title: () => "App", document: () => "document-1", way: () => ({ loading: false, back: false, forward: false }), size,
    view: async (next) => { view = next; sent(next === null ? "view its own" : `view ${next.width}x${next.height}@${next.sharpness}`); },
    input: async (calls) => { for (const line of inputLines(calls)) sent(line); },
    go: async (to) => sent(typeof to === "string" ? to : `go ${to.url}`), navigate: async (to) => sent(`navigate ${to}`), arrives: async () => sent("arrives"), look: async () => undefined,
    evaluate: async () => ({ url, title: "App", text: "", cut: false, elements: [] }), screenshot: async () => ({ data: "", ...size() }), opened: async () => null, file: () => undefined, gives: async () => false, close: () => sent("closed"),
    windows: () => [], front: () => page, tabs: () => [page], shows: () => undefined, drops: () => false, dialog: () => undefined, answer: async () => false, isSaving: () => false, note: () => undefined, tells: () => undefined, reads: () => undefined, looked: () => undefined, waitsFor: () => false,
    ...given,
  };
  return page;
}

/** What a window waits for as it comes: `over` is there if something had it wait at once, and lasts as long as all of that. Once it `runs` nothing more does. */
export function coming() {
  const all: Promise<unknown>[] = [];
  let begun = false;
  return {
    waitsFor: (ready: Promise<unknown>): boolean => {
      if (!begun) all.push(ready);
      return !begun;
    },
    over: (): Promise<void> | undefined => all.length === 0 ? undefined : (async () => { for (const ready of all) await ready; })(),
    runs: (): void => { begun = true; },
  };
}

export interface Forwarded { method: string; params: Record<string, unknown>; sessionId: string }

/** Its sessions are named by `session` and a number: another one for a window beside its page. */
export function fakeWire(targetId = "page-1", session = "agent-session") {
  const forwarded: Forwarded[] = [];
  const cancelled: string[] = [];
  const attached: string[] = [];
  const detached: string[] = [];
  const listeners = new Set<(event: CdpEvent) => void>();
  const held = new Map<string, (reply: CdpReply) => void>();
  const holding = new Set<string>();
  let stopped = 0;
  let attachGate: { asked: PromiseWithResolvers<void>; opened: PromiseWithResolvers<void> } | null = null;
  let attachFails = false;
  const wire: PageWire = {
    targetId,
    attach: async (begins) => {
      if (attachFails) {
        attachFails = false;
        throw new Error("Target.attachToTarget got no answer");
      }
      const gate = attachGate;
      attachGate = null;
      gate?.asked.resolve();
      await gate?.opened.promise;
      const id = `${session}-${attached.length + 1}`;
      attached.push(id);
      return begins(id);
    },
    detach: (id) => { detached.push(id); },
    forward: (method, params, sessionId, answer) => {
      forwarded.push({ method, params, sessionId });
      if (holding.has(method)) held.set(method, answer);
      else answer({ result: { method } });
      return () => { if (held.delete(method)) cancelled.push(method); };
    },
    stopLoading: () => { stopped += 1; },
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: async () => ({ protocolVersion: "1.3", product: "HeadlessChrome/140.0.7339.0", revision: "@1", userAgent: "Mozilla/5.0 HeadlessChrome/140.0.7339.0", jsVersion: "14.0" }),
    info: async () => ({ targetId, type: "page", title: "Test page", url: "http://localhost:5173/", attached: true, browserContextId: "context-1" }),
  };
  return {
    wire, forwarded, cancelled, attached, detached,
    event: (event: CdpEvent): void => { for (const listener of [...listeners]) listener(event); },
    listening: (): number => listeners.size,
    stops: (): number => stopped,
    /** keeps the answer of the next call of `method` back; `answer` gives it */
    hold: (method: string): void => { holding.add(method); },
    answer: (method: string, reply: CdpReply): void => {
      holding.delete(method);
      const answer = held.get(method);
      held.delete(method);
      answer?.(reply);
    },
    /** the next session opens only once `open` is called; `asked` resolves as it is asked for */
    holdAttach: (): { asked: Promise<void>; open: () => void } => {
      const gate = { asked: Promise.withResolvers<void>(), opened: Promise.withResolvers<void>() };
      attachGate = gate;
      return { asked: gate.asked.promise, open: () => gate.opened.resolve() };
    },
    failAttach: (): void => { attachFails = true; },
  };
}

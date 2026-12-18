/**
 * A page's DevTools Protocol as an agent's connection meets it (headless-page.ts PageWire), for tests of agent-cdp.ts
 * and of the controls that hand it out. It records each call sent on, each call cancelled and each session opened and
 * ended; each call is answered at once with its method, unless `hold` keeps its answer back, and `event` plays an event
 * of the browser to whoever listens. `holdAttach` keeps the next session from opening until its release is called;
 * `failAttach` makes the next one fail.
 */
import type { CdpEvent, CdpReply, PageWire } from "./headless-page.ts";

export interface Forwarded { method: string; params: Record<string, unknown>; sessionId: string }

export function fakeWire(targetId = "page-1") {
  const forwarded: Forwarded[] = [];
  const cancelled: string[] = [];
  const attached: string[] = [];
  const detached: string[] = [];
  const listeners = new Set<(event: CdpEvent) => void>();
  const held = new Map<string, (reply: CdpReply) => void>();
  const holding = new Set<string>();
  let attachGate: Promise<void> | null = null;
  let attachFails = false;
  const wire: PageWire = {
    targetId,
    attach: async () => {
      if (attachFails) {
        attachFails = false;
        throw new Error("Target.attachToTarget got no answer");
      }
      const gate = attachGate;
      attachGate = null;
      await gate;
      const id = `agent-session-${attached.length + 1}`;
      attached.push(id);
      return id;
    },
    detach: (id) => { detached.push(id); },
    forward: (method, params, sessionId, answer) => {
      forwarded.push({ method, params, sessionId });
      if (holding.has(method)) held.set(method, answer);
      else answer({ result: { method } });
      return () => { if (held.delete(method)) cancelled.push(method); };
    },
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
    /** keeps the answer of the next call of `method` back; `answer` gives it */
    hold: (method: string): void => { holding.add(method); },
    answer: (method: string, reply: CdpReply): void => {
      holding.delete(method);
      const answer = held.get(method);
      held.delete(method);
      answer?.(reply);
    },
    /** the next session opens only once the returned function is called */
    holdAttach: (): (() => void) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      attachGate = promise;
      return () => resolve();
    },
    failAttach: (): void => { attachFails = true; },
  };
}

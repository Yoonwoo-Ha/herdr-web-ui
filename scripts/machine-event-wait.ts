import assert from "node:assert/strict";
import type { MachineEvent } from "../packages/protocol/machines.ts";

/**
 * Resolves once the server at `origin` tells an event `told` takes on its machine event stream; fails when the
 * stream ends first or `timeoutMs` runs out. The stream opens with the roster and the shared preferences as they
 * stand, so a state the server already holds is told at once. `what` names the state in the failure. The request is
 * aborted however the wait ends: a stream left open goes on queueing events on the server for a reader that is gone.
 */
export async function machineEventTold(origin: string, told: (event: MachineEvent) => boolean, what: string, timeoutMs: number): Promise<void> {
  const done = new AbortController();
  try {
    const response = await fetch(`${origin}/api/machines/events`, { signal: AbortSignal.any([done.signal, AbortSignal.timeout(timeoutMs)]) });
    assert.ok(response.ok && response.body, `the event stream opens (${response.status})`);
    const decoder = new TextDecoder();
    let buffered = "";
    for await (const chunk of response.body) {
      buffered += decoder.decode(chunk, { stream: true });
      const frames = buffered.split("\n\n");
      buffered = frames.pop() ?? "";
      for (const frame of frames) {
        const data = frame.split("\n").find((line) => line.startsWith("data: "));
        if (data !== undefined && told(JSON.parse(data.slice(6)) as MachineEvent)) return;
      }
    }
  } finally {
    done.abort();
  }
  assert.fail(`the event stream ended before ${what}`);
}

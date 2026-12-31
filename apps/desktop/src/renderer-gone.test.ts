import { describe, expect, it } from "bun:test";
import { RELOAD_GAP_MS, rendererGone } from "./renderer-gone.ts";

function window() {
  const done: number[] = [];
  const pending: { run: () => void; at: number }[] = [];
  let clock = 0;
  const window = rendererGone(() => done.push(clock), () => clock, (run, ms) => {
    const due = { run, at: clock + ms };
    pending.push(due);
    return () => { pending.splice(pending.indexOf(due), 1); };
  });
  const gone = (details: { reason: string }) => window.gone(details), loading = () => window.loading();
  const later = (ms: number) => {
    clock += ms;
    for (const due of pending.filter((each) => each.at <= clock)) {
      pending.splice(pending.indexOf(due), 1);
      due.run();
    }
  };
  return { done, gone, loading, later };
}

describe("rendererGone", () => {
  it("loads the page again at once when its renderer dies, and again for a death long after", () => {
    const { done, gone, later } = window();
    expect(gone({ reason: "oom" })).toBe(0);
    later(RELOAD_GAP_MS);
    expect(gone({ reason: "crashed" })).toBe(0);
    expect(done).toEqual([0, RELOAD_GAP_MS]);
  });

  it("loads a page that dies again at once only when the gap is up, once however often it dies meanwhile", () => {
    const { done, gone, later } = window();
    gone({ reason: "crashed" });
    later(1000);
    expect(gone({ reason: "crashed" })).toBe(RELOAD_GAP_MS - 1000);
    expect(gone({ reason: "killed" })).toBeNull();
    later(RELOAD_GAP_MS - 2000);
    expect(done).toEqual([0]);
    later(1000);
    expect(done).toEqual([0, RELOAD_GAP_MS]);
    // and the window is never left black: the next death loads it again too
    later(5000);
    expect(gone({ reason: "crashed" })).toBe(RELOAD_GAP_MS - 5000);
    later(RELOAD_GAP_MS - 5000);
    expect(done).toEqual([0, RELOAD_GAP_MS, 2 * RELOAD_GAP_MS]);
  });

  it("loads nothing more once the page started loading meanwhile (the person reloaded it)", () => {
    const { done, gone, loading, later } = window();
    gone({ reason: "crashed" });
    later(1000);
    gone({ reason: "crashed" });
    loading();
    later(RELOAD_GAP_MS);
    expect(done).toEqual([0]);
  });

  it("does nothing when the renderer ends cleanly", () => {
    const { done, gone } = window();
    expect(gone({ reason: "clean-exit" })).toBeNull();
    expect(done).toEqual([]);
  });
});

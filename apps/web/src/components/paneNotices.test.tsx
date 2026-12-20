import { afterEach, describe, expect, it } from "bun:test";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { isDismissible } from "../lib/composerNotices.ts";
import { answerLeftFor, clearAnswerLeft, noteAnswerLeft, paneNoticeItems, resetAnswerLeftForTest, subscribeAnswerLeft, type PaneNoticeInputs } from "./paneNotices.tsx";

const inputs = (answerLeft: PaneNoticeInputs["answerLeft"], paneId = "p1", machineId = "m1"): PaneNoticeInputs => ({
  paneId, machineId, observing: false, canTakeOver: false, onOpenHere: () => {}, held: false, outputError: null, ended: false, connected: true,
  draft: { text: "", truncated: false } as PaneNoticeInputs["draft"], secretActive: false, sendDraft: () => {}, discardDraft: () => {},
  clipboardNote: null, stillOpen: null, showStillOpen: () => {}, answerLeft, t: ((words: string) => words) as PaneNoticeInputs["t"],
});

describe("the notice of an answer that may be left in the agent's input", () => {
  afterEach(() => { resetAnswerLeftForTest(); });

  it("shows on the pane it was typed into alone, one a person may dismiss, new for each refusal", () => {
    const owner = paneStorageId("m1", "p1");
    const [notice] = paneNoticeItems(inputs({ owner, at: 5 }));
    expect(notice).toMatchObject({ id: `${owner}:answer-left`, priority: "urgent", revision: "5", warning: true });
    expect(isDismissible(notice!)).toBe(true);
    expect(paneNoticeItems(inputs({ owner, at: 6 }))[0]!.revision).toBe("6");
    expect(paneNoticeItems(inputs({ owner, at: 5 }, "p2"))).toEqual([]);
    expect(paneNoticeItems(inputs({ owner, at: 5 }, "p1", "m2"))).toEqual([]);
    expect(paneNoticeItems(inputs(null))).toEqual([]);
  });

  it("persists at page lifetime across remounts with monotonic revisions and persistent dismissal", () => {
    const m1p1 = paneStorageId("m1", "p1");
    const m2p1 = paneStorageId("m2", "p1");
    let notifications = 0;
    const unsubscribe = subscribeAnswerLeft(() => { notifications += 1; });
    try {
      // Consecutive refusals in the same millisecond still get strictly increasing revisions
      noteAnswerLeft("m1", "p1");
      const first = answerLeftFor(m1p1);
      noteAnswerLeft("m1", "p1");
      const second = answerLeftFor(m1p1);
      expect(first).not.toBeNull();
      expect(second).toBeGreaterThan(first!);
      expect(answerLeftFor(m2p1)).toBeNull();
      expect(notifications).toBe(2);

      // Unmounting/remounting (switching machines or tab-cache eviction) reads the same stored warning
      const [shown] = paneNoticeItems(inputs({ owner: m1p1, at: second! }, "p1", "m1"));
      expect(shown).toMatchObject({ id: `${m1p1}:answer-left`, revision: String(second) });

      // Dismissing (or pane ending) removes the stored warning so it stays dismissed on remount
      clearAnswerLeft(m1p1);
      expect(answerLeftFor(m1p1)).toBeNull();
      expect(notifications).toBe(3);
      // Clearing an already-absent owner is a no-op
      clearAnswerLeft(m1p1);
      expect(notifications).toBe(3);

      // A later refusal on the same pane shows again with a newer monotonic revision
      noteAnswerLeft("m1", "p1");
      const third = answerLeftFor(m1p1);
      expect(third).toBeGreaterThan(second!);
    } finally {
      unsubscribe();
    }
  });

  it("includes an interactive pending-copy notice when an OSC 52 copy was blocked", () => {
    const owner = paneStorageId("m1", "p1");
    const items = paneNoticeItems({ ...inputs(null), pendingCopy: { copy: () => {}, dismiss: () => {} } });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: `${owner}:pending-copy`, priority: "notice", text: "Copy terminal text to this device?" });
  });
});

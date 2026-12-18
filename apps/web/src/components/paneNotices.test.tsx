import { describe, expect, it } from "bun:test";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { isDismissible } from "../lib/composerNotices.ts";
import { paneNoticeItems, type PaneNoticeInputs } from "./paneNotices.tsx";

const inputs = (answerLeft: PaneNoticeInputs["answerLeft"], paneId = "p1", machineId = "m1"): PaneNoticeInputs => ({
  paneId, machineId, observing: false, canTakeOver: false, onOpenHere: () => {}, held: false, outputError: null, ended: false, connected: true,
  draft: { text: "", truncated: false } as PaneNoticeInputs["draft"], secretActive: false, sendDraft: () => {}, discardDraft: () => {},
  clipboardNote: null, stillOpen: null, showStillOpen: () => {}, answerLeft, t: ((words: string) => words) as PaneNoticeInputs["t"],
});

describe("the notice of an answer that may be left in the agent's input", () => {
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
});

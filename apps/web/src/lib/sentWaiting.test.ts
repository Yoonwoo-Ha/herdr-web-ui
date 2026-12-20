import { afterEach, describe, expect, it } from "bun:test";
import { stubGlobals } from "./test-helpers.ts";

import { clearMachineWaitingSends, currentWaitingSends, dismissWaitingSend, forgetMachineWaitingSends, forgetWaitingBaseline, forgetWaitingSends, expireWaitingSends, markUnanswered, observeWaitingClock, pruneWaitingSends, rememberWaitingSend, restingSince, settleWaitingSends, stampedBaseline, WAITING_SEND_MS, WAITING_STUCK_MS, waitingBaseline, waitingKey } from "./sentWaiting.ts";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { paneLifetimes } from "./paneLifetime.ts";

const user = (text: string, at = 2): ConversationTurn => ({ role: "user", ts: new Date(at).toISOString(), parts: [{ kind: "text", text }] });
const assistant = (text: string): ConversationTurn => ({ ...user(text), role: "assistant" });

let probes = 0;
function transcriptHolds(send: { text: string; at: number }, turns: readonly ConversationTurn[]): boolean {
  const key = waitingKey("local", `probe-${++probes}`);
  try {
    rememberWaitingSend(key, send.text, send.at);
    settleWaitingSends(key, turns, send.at + 1);
    return currentWaitingSends(key).length === 0;
  } finally { forgetWaitingSends(key); }
}
const waitingText = (send: { text: string; at: number } | null, turns: readonly ConversationTurn[]): string | null =>
  send === null || transcriptHolds(send, turns) ? null : send.text;

describe("waitingText", () => {
  const key = waitingKey("local", "w1:p1");
  const pc = Date.parse("2026-10-29T10:00:00Z");
  const second = pc + 2_000;
  afterEach(() => forgetWaitingSends(key));

  const send = { pane: "p1", text: "还有发消息提示：未确认。重新发送前请检查终端。", at: 1 };

  it("keeps a sent message in view until the transcript has it", () => {
    // Claude writes the user turn only when its next turn starts: until then the chat shows nothing
    expect(waitingText(send, [assistant("earlier")])).toBe(send.text);
    expect(waitingText(send, [assistant("earlier"), user(send.text)])).toBeNull();
  });

  it("reads the copy the terminal writes as the same message", () => {
    expect(transcriptHolds({ ...send, text: "ask @alice" }, [user("ask @alice ")])).toBe(true);
    expect(transcriptHolds({ ...send, text: "one\ntwo" }, [user("one  \r\ntwo")])).toBe(true);
    expect(transcriptHolds(send, [user(`  ${send.text}  `)])).toBe(true);
  });

  it("does not take a message that differs only in its spaces for this one", () => {
    expect(transcriptHolds({ ...send, text: "change a b to c" }, [user("change ab to c")])).toBe(false);
    expect(transcriptHolds({ ...send, text: "rename user id" }, [user("renameuserid")])).toBe(false);
  });

  const leftWaiting = (sends: readonly string[], recorded: string, source: "pi-transcript" | "agy-transcript" | "claude-transcript"): string[] => {
    const key = waitingKey("local", `probe-${++probes}`);
    try {
      sends.forEach((text, index) => rememberWaitingSend(key, text, index + 1));
      settleWaitingSends(key, [user(recorded, sends.length + 1)], sends.length + 2, true, source);
      return currentWaitingSends(key).map((waiting) => waiting.text);
    } finally { forgetWaitingSends(key); }
  };

  it("matches a tab-expanded paste once and only in a Pi transcript (#4333)", () => {
    for (const text of ["compare A\tB", "1\t22\t333\t한\t글\t👋\t4\t5"]) {
      const recorded = text.replaceAll("\t", "    ");
      expect(leftWaiting([text], recorded, "pi-transcript")).toEqual([]);
      expect(leftWaiting([text, recorded], recorded, "pi-transcript")).toEqual([recorded]);
      expect(leftWaiting([text], recorded, "claude-transcript")).toEqual([text]);
      expect(leftWaiting([text, recorded], recorded, "claude-transcript")).toEqual([text]);
      expect(leftWaiting([recorded, text], text, "claude-transcript")).toEqual([recorded]);
    }
  });

  it("reads an Agy transcript without the private-use icons Agy drops, and only an Agy one", () => {
    const pasted = "\uE0A0 \uF113 main \u2262 ?26 \u{F0C8E} & adb devices -l";
    expect(leftWaiting([pasted], "  main \u2262 ?26  & adb devices -l", "agy-transcript")).toEqual([]);
    expect(leftWaiting([pasted], "  main \u2262 ?26  & adb devices -l", "claude-transcript")).toEqual([pasted]);
    expect(leftWaiting(["compare A\tB"], "compare A    B", "agy-transcript")).toEqual(["compare A\tB"]);
  });

  it("does not take another turn's words for it", () => {
    expect(transcriptHolds(send, [user("还有发消息提示")])).toBe(false);
    expect(transcriptHolds(send, [assistant(send.text)])).toBe(false);
  });

  it("says nothing for an empty message or no message", () => {
    expect(waitingText(null, [])).toBeNull();
    expect(waitingText({ ...send, text: "   " }, [])).toBeNull();
    expect(waitingText({ ...send, text: "x" }, [])).toBe("x");
  });

  it("keeps a repeated message waiting when only an earlier matching user turn exists", () => {
    const repeated = { ...send, at: Date.parse("2026-10-29T10:00:01Z") };
    const earlier = { ...user(send.text), ts: "2026-10-29T10:00:00Z" };
    expect(waitingText(repeated, [earlier])).toBe(send.text);
  });

  it("requires the entire message, even for a plausible prefix or an ellipsis", () => {
    const sentence = "Please inspect the deployment configuration and then apply safe changes";
    const prefix = "Please inspect the deployment configuration";
    for (const shown of [prefix, prefix + "…", prefix + "..."]) {
      expect(transcriptHolds({ ...send, text: sentence }, [user(shown)]), shown).toBe(false);
    }
    expect(waitingText({ ...send, text: "yes" }, [user("yes, please proceed with the changes")])).toBe("yes");
  });

  it("gives a command no waiting line: Claude writes it as a command, never as this user turn", () => {
    for (const command of ["/cost", "  /model sonnet", "! ls"]) rememberWaitingSend(key, command, 1);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("settles a send from a browser whose clock runs ahead of the PC, by the turns the chat held when it was sent", () => {
    const earlier = user("earlier", pc);
    settleWaitingSends(key, [earlier], pc + 60_000 + 200);
    rememberWaitingSend(key, "hello", pc + 60_000 + 500, waitingBaseline(key));
    settleWaitingSends(key, [earlier, user("hello", pc + 800)], pc + 60_000 + 900);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("retains the reading time through streamed text but refreshes it on a changed timestamp or user turn", () => {
    const page = { current: null };
    const first = user("first", 5);
    const read = (turns: ConversationTurn[], at: number) => settleWaitingSends(key, turns, at, true, undefined, page);
    read([first, assistant("working")], 10);
    const baseline = waitingBaseline(key);
    read([first, assistant("working…")], 20);
    expect(waitingBaseline(key)).toEqual(baseline);
    const reply = { ...assistant("finished"), ts: new Date(7).toISOString() };
    read([first, reply], 30);
    expect(waitingBaseline(key)).toMatchObject({ latest: 7, takenAt: 30 });
    const edited = user("edited", 5);
    read([edited, reply], 40);
    expect(waitingBaseline(key)).toMatchObject({ latest: 7, takenAt: 40 });
    forgetWaitingBaseline(key);
    read([edited, reply], 50);
    expect(waitingBaseline(key)).toMatchObject({ latest: 7, takenAt: 50 });
  });

  it("waits through a streamed reply until a repeated user turn has its own occurrence", () => {
    const page = { current: null };
    const first = user("repeat", 1_000);
    const read = (turns: ConversationTurn[]) => settleWaitingSends(key, turns, 1_000, true, undefined, page);
    read([first, assistant("working")]);
    read([first, assistant("finished")]);
    rememberWaitingSend(key, "repeat", 1_000, waitingBaseline(key));
    read([first, assistant("finished")]);
    expect(currentWaitingSends(key)).toHaveLength(1);
    read([first, first]);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("counts a read that changes only an assistant reply when a late send receipt arrives", () => {
    const page = { current: null };
    settleWaitingSends(key, [assistant("working")], 100, true, undefined, page);
    restingSince(key, 110);
    observeWaitingClock(key, undefined, 0, 120);
    settleWaitingSends(key, [assistant("finished")], 120, true, undefined, page);
    rememberWaitingSend(key, "absent", 105);
    markUnanswered(key, 105 + WAITING_SEND_MS);
    expect(currentWaitingSends(key).map((send) => send.unanswered)).toEqual([true]);
  });

  it("reads an in-place edit when the caller did not opt into immutable turns", () => {
    const turns = [user("first")];
    settleWaitingSends(key, turns, 10);
    turns[0]!.parts[0] = { kind: "text", text: "changed" };
    settleWaitingSends(key, turns, 20);
    expect(waitingBaseline(key)?.takenAt).toBe(20);
  });

  it("keeps a repeated send waiting past the identical turn the chat held when it was sent, whatever the browser's clock", () => {
    const earlier = user("repeat", pc);
    settleWaitingSends(key, [earlier], pc - 60_000 + 200);
    rememberWaitingSend(key, "repeat", pc - 60_000 + 500, waitingBaseline(key));
    settleWaitingSends(key, [earlier], pc - 60_000 + 700);
    expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["repeat"]);
    settleWaitingSends(key, [earlier, user("repeat", pc + 5_000)]);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it.each([["first", "second"], ["repeat", "repeat"]])("settles only one send per turn across refreshes (%s, %s)", (first, next) => {
    rememberWaitingSend(key, first, 1);
    rememberWaitingSend(key, next, first === next ? 1 : 2);
    const original = currentWaitingSends(key);
    expect(original.map(send => send.text)).toEqual([first, next]);
    const turn = user(first, 3);
    for (let read = 0; read < 2; read++) {
      settleWaitingSends(key, [turn]);
      expect(currentWaitingSends(key)).toEqual([original[1]!]);
    }
    settleWaitingSends(key, [turn, user(next, 4)]);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("keeps a send with no transcript turn and settles it when its delayed turn appears", () => {
    rememberWaitingSend(key, "delayed", 1);
    const before = currentWaitingSends(key);
    settleWaitingSends(key, []);
    expect(currentWaitingSends(key)).toBe(before);
    expect(currentWaitingSends(key)).toHaveLength(1);
    settleWaitingSends(key, [user("delayed", 10_000)]);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("never treats an undated or invalidly dated turn as evidence for a new send", () => {
    expect(transcriptHolds(send, [{ ...user(send.text), ts: null }])).toBe(false);
    expect(transcriptHolds(send, [{ ...user(send.text), ts: "invalid" }])).toBe(false);
    expect(transcriptHolds({ ...send, text: "Please review the complete implementation and report issues", at: 10 }, [user("Please review the complete implementation…", 9)])).toBe(false);
  });

  it("keeps a send waiting past an identical turn written before it that the chat had not shown yet", () => {
    settleWaitingSends(key, [user("earlier", 1000)], 1500);
    rememberWaitingSend(key, "repeat", 3000, waitingBaseline(key));
    settleWaitingSends(key, [user("earlier", 1000), user("repeat", 2037)], 3200);
    expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["repeat"]);
    settleWaitingSends(key, [user("earlier", 1000), user("repeat", 2037), user("repeat", 3500)], 3600);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it.each([-90_000, 1_000, 90_000])("ignores another device's earlier identical turn with %i ms of clock skew (#2898)", (skew) => {
    const earlier = user("earlier", pc + 37);
    const other = user("repeat", pc + 11_037);
    const read = (turns: ConversationTurn[], elapsed: number) => {
      observeWaitingClock(key, new Date(pc + elapsed - 63).toISOString(), elapsed, pc + elapsed + skew);
      settleWaitingSends(key, turns, pc + elapsed + skew, true);
    };
    read([earlier], 10_100);
    const sent = pc + 12_500 + skew;
    rememberWaitingSend(key, "repeat", sent, waitingBaseline(key, 12_500, sent));
    read([earlier, other], 13_000);
    expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["repeat"]);
    read([earlier, other, user("repeat", pc + 12_800)], 13_200);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("bounds an idle chat's send by its last read, a 304 from a bridge upgraded since its turns were read too", () => {
    const earlier = user("earlier", pc + 37);
    settleWaitingSends(key, [earlier], pc + 602_100, true);
    observeWaitingClock(key, undefined, 0);
    observeWaitingClock(key, new Date(pc + 1_200_000).toISOString(), 600_050);
    rememberWaitingSend(key, "same words", pc + 1_207_000, waitingBaseline(key, 605_000));
    settleWaitingSends(key, [earlier, user("same words", pc + 1_204_700)], pc + 1_207_300, true);
    expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["same words"]);
    settleWaitingSends(key, [earlier, user("same words", pc + 1_204_700), user("same words", pc + 1_205_200)], pc + 1_207_500, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("keeps the clock of the answer that arrived last, though an older read's body was parsed after it", () => {
    settleWaitingSends(key, [], pc, true);
    observeWaitingClock(key, new Date(pc).toISOString(), 300);
    observeWaitingClock(key, new Date(pc + 10_000).toISOString(), 200);
    rememberWaitingSend(key, "after the correction", pc + 500, waitingBaseline(key, 500));
    settleWaitingSends(key, [user("after the correction", pc + 301)], pc + 700, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("counts a sleep the monotonic clock missed: another device's identical turn during it is not this send's", () => {
    settleWaitingSends(key, [], pc, true);
    observeWaitingClock(key, new Date(pc).toISOString(), 1_000, pc);
    rememberWaitingSend(key, "repeat", pc + 3_600_000, waitingBaseline(key, 2_000, pc + 3_600_000));
    settleWaitingSends(key, [user("repeat", pc + 3_590_000)], pc + 3_600_300, true);
    expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["repeat"]);
    settleWaitingSends(key, [user("repeat", pc + 3_590_000), user("repeat", pc + 3_600_200)], pc + 3_600_500, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("allows for the two clocks drifting apart since the chat's last read", () => {
    const earlier = user("earlier", pc + 37);
    settleWaitingSends(key, [earlier], pc + 600_000, true);
    observeWaitingClock(key, new Date(pc + 600_000).toISOString(), 0);
    rememberWaitingSend(key, "an hour later", pc + 4_200_000, waitingBaseline(key, 3_600_000));
    settleWaitingSends(key, [earlier, user("an hour later", pc + 4_199_900)], pc + 4_200_300, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("settles an immediate send by the PC's stamp though the PC's clock was set back since the chat's last read", () => {
    const earlier = user("earlier", pc + 37);
    settleWaitingSends(key, [earlier], pc + 10_100, true);
    observeWaitingClock(key, new Date(pc + 10_037).toISOString(), 100);
    const sent = stampedBaseline(waitingBaseline(key, 2_100), new Date(pc - 17_963).toISOString(), pc + 12_100);
    rememberWaitingSend(key, "after the correction", pc + 12_100, sent);
    settleWaitingSends(key, [earlier, user("after the correction", pc - 17_800)], pc + 12_400, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("keeps an immediate send past an identical turn written just before it an hour after the chat's last read", () => {
    const earlier = user("earlier", pc + 37);
    settleWaitingSends(key, [earlier], pc + 600_000, true);
    observeWaitingClock(key, new Date(pc + 600_000).toISOString(), 0);
    const sent = stampedBaseline(waitingBaseline(key, 3_600_000), new Date(pc + 4_199_037).toISOString(), pc + 4_200_000);
    rememberWaitingSend(key, "repeat", pc + 4_200_000, sent);
    settleWaitingSends(key, [earlier, user("repeat", pc + 4_198_037)], pc + 4_200_300, true);
    expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["repeat"]);
    settleWaitingSends(key, [earlier, user("repeat", pc + 4_198_037), user("repeat", pc + 4_199_237)], pc + 4_200_500, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("settles a send by its own turn though this browser's wall clock stepped since the chat's read", () => {
    const earlier = user("earlier", pc + 37);
    settleWaitingSends(key, [earlier], pc + 10_100, true);
    observeWaitingClock(key, new Date(pc + 10_037).toISOString(), 100);
    rememberWaitingSend(key, "after the step", pc + 13_500, waitingBaseline(key, 2_500));
    settleWaitingSends(key, [earlier, user("after the step", pc + 12_600)], pc + 13_700, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("bounds an empty chat's read by the PC's clock too: another device's identical first message is not this send's", () => {
    settleWaitingSends(key, [], pc + 60_100, true);
    observeWaitingClock(key, new Date(pc + 37).toISOString(), 0);
    rememberWaitingSend(key, "first", pc + 68_000, waitingBaseline(key, 7_963));
    settleWaitingSends(key, [user("first", pc + 5_037)], pc + 68_500, true);
    expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["first"]);
    settleWaitingSends(key, [user("first", pc + 5_037), user("first", pc + 8_300)], pc + 68_900, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("waits for the text that was typed: paste markers the composer strips are not part of it", () => {
    rememberWaitingSend(key, "\u001b[200~/cost\u001b[201~", 1);
    expect(currentWaitingSends(key)).toEqual([]);
    rememberWaitingSend(key, "hello\u001b[201~", 1);
    settleWaitingSends(key, [user("hello", 2)]);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  const readAt = (key: string, turns: ConversationTurn[], at: number) => {
    observeWaitingClock(key, new Date(at).toISOString(), 0, at);
    settleWaitingSends(key, turns, at, true);
  };

  it.each([WAITING_SEND_MS, WAITING_STUCK_MS, 15 * 60_000])("keeps an unread send recoverable at %i ms until the resting agent's chat is read (#3738)", (elapsed) => {
    const earlier = user("earlier", 500);
    readAt(key, [earlier], 900);
    rememberWaitingSend(key, "the turn the agent failed before writing it", 1_000);
    const then = 1_000 + elapsed;
    markUnanswered(key, then);
    expect(currentWaitingSends(key).map((send) => send.unanswered)).toEqual([undefined]);
    restingSince(key, then);
    expireWaitingSends(key, then);
    markUnanswered(key, then + 1);
    expect(currentWaitingSends(key).map((send) => send.unanswered)).toEqual([undefined]);
    readAt(key, [earlier], then + 2);
    markUnanswered(key, then + 3);
    expect(currentWaitingSends(key).map((send) => [send.text, send.unanswered])).toEqual([["the turn the agent failed before writing it", true]]);
    readAt(key, [earlier, user("the turn the agent failed before writing it", then + 5)], then + 10);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("counts an unchanged read (a 304) as a read since the agent came to rest", async () => {
    readAt(key, [user("earlier", 500)], 900);
    rememberWaitingSend(key, "never recorded", 1_000);
    restingSince(key, 1_000 + WAITING_SEND_MS);
    observeWaitingClock(key, new Date(1_000 + WAITING_SEND_MS + 5).toISOString(), 0, Date.now(), true);
    await Promise.resolve();
    expect(currentWaitingSends(key).map((send) => send.unanswered)).toEqual([true]);
  });

  it("judges a send by the turns of the read that came at rest, once the chat holds them, not by the read before", async () => {
    readAt(key, [user("earlier", 500)], 900);
    rememberWaitingSend(key, "the turn", 1_000);
    restingSince(key, 1_500);
    observeWaitingClock(key, new Date(1_000 + WAITING_SEND_MS).toISOString(), 0, 1_000 + WAITING_SEND_MS);
    await Promise.resolve();
    expect(currentWaitingSends(key).map((send) => send.unanswered)).toEqual([undefined]);
    settleWaitingSends(key, [user("earlier", 500), user("the turn, reworded", 2_000)], 1_000 + WAITING_SEND_MS, true);
    await Promise.resolve();
    expect(currentWaitingSends(key)).toEqual([]);
    rememberWaitingSend(key, "another", 1_000 + WAITING_SEND_MS + 1);
    restingSince(key, null);
    restingSince(key, 1_000 + 2 * WAITING_SEND_MS);
    settleWaitingSends(key, [user("earlier", 500), user("the turn, reworded", 2_000)], 1_000 + 3 * WAITING_SEND_MS, true);
    markUnanswered(key, 1_000 + 3 * WAITING_SEND_MS);
    expect(currentWaitingSends(key).map((send) => send.unanswered)).toEqual([undefined]);
  });

  it("takes no other send's own turn for the one an earlier send never got", () => {
    readAt(key, [user("earlier", 500)], 900);
    rememberWaitingSend(key, "failed first", 1_000);
    rememberWaitingSend(key, "answered second", 1_100);
    restingSince(key, 1_500);
    readAt(key, [user("earlier", 500), user("answered second", 1_200)], 1_000 + WAITING_SEND_MS);
    markUnanswered(key, 1_000 + WAITING_SEND_MS + 1);
    expect(currentWaitingSends(key).map((send) => [send.text, send.unanswered])).toEqual([["failed first", true]]);
  });

  it("gives the same words sent again after one went unanswered their own turn, and keeps the first said unanswered", () => {
    const earlier = assistant("earlier");
    readAt(key, [earlier], 900);
    rememberWaitingSend(key, "fix the bug", 1_000, waitingBaseline(key, 0, 1_000));
    restingSince(key, 1_500);
    readAt(key, [earlier], 1_000 + WAITING_SEND_MS);
    markUnanswered(key, 1_000 + WAITING_SEND_MS + 1);
    const again = 1_000 + 2 * WAITING_SEND_MS;
    restingSince(key, null);
    rememberWaitingSend(key, "fix the bug", again, waitingBaseline(key, 0, again));
    const answered = [earlier, user("fix the bug", again + 100), { ...user("fixed", again + 200), role: "assistant" as const }];
    readAt(key, answered, again + 300);
    expect(currentWaitingSends(key).map((send) => [send.at, send.unanswered])).toEqual([[1_000, true]]);
    restingSince(key, again + 400);
    readAt(key, answered, again + WAITING_SEND_MS + 500);
    markUnanswered(key, again + WAITING_SEND_MS + 501);
    expect(currentWaitingSends(key).map((send) => [send.at, send.unanswered])).toEqual([[1_000, true]]);
  });

  it("keeps a send on its way while the agent rests, past the long while, until a read says what became of it", () => {
    readAt(key, [assistant("earlier")], 900);
    rememberWaitingSend(key, "sent, then the chat was closed", 1_000);
    const reopened = 1_000 + WAITING_STUCK_MS + 5 * 60_000;
    restingSince(key, reopened);
    markUnanswered(key, reopened);
    expireWaitingSends(key, reopened);
    expect(currentWaitingSends(key).map((send) => send.unanswered)).toEqual([undefined]);
    readAt(key, [assistant("earlier")], reopened + 1);
    markUnanswered(key, reopened + 2);
    expect(currentWaitingSends(key).map((send) => [send.text, send.unanswered])).toEqual([["sent, then the chat was closed", true]]);
  });

  it("lets a send go, not unanswered, when the agent wrote a turn for it the chat does not match", () => {
    for (const written of [user("the turn, as the agent rewrote it", 2_000), { ...user("the turn"), ts: null }]) {
      const key = waitingKey("local", "rewritten");
      try {
        readAt(key, [user("earlier", 500)], 900);
        rememberWaitingSend(key, "the turn", 1_000);
        restingSince(key, 1_500);
        readAt(key, [user("earlier", 500), written], 1_000 + WAITING_SEND_MS);
        markUnanswered(key, 1_000 + WAITING_SEND_MS + 1);
        expect(currentWaitingSends(key)).toEqual([]);
      } finally { forgetWaitingSends(key); }
    }
  });

  it("lets a send still on its way go after a long while, the agent never at rest", () => {
    rememberWaitingSend(key, "sent while it works", 1_000);
    expireWaitingSends(key, 1_000 + WAITING_STUCK_MS - 1);
    expect(currentWaitingSends(key)).toHaveLength(1);
    expireWaitingSends(key, 1_000 + WAITING_STUCK_MS);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  const unanswered = (api: typeof import("./sentWaiting.ts"), machine: string, key: string, text: string, at: number) => {
    paneLifetimes.observe([{ id: machine, snapshot: { panes: [], herdr_lifetime: `${machine}-herdr` } } as unknown as Machine], (item) => item.pane_id);
    api.settleWaitingSends(key, [], at - 1, true);
    api.rememberWaitingSend(key, text, at);
    api.restingSince(key, at + 1);
    api.observeWaitingClock(key, new Date(at + WAITING_SEND_MS).toISOString(), 0, at + WAITING_SEND_MS);
    api.settleWaitingSends(key, [], at + WAITING_SEND_MS, true);
    api.markUnanswered(key, at + WAITING_SEND_MS + 1);
  };

  it("keeps an unanswered send through a lost connection, and lets it go once the user dismisses it", async () => {
    const machine = "unanswered-pc";
    const key = waitingKey(machine, "kept");
    try {
      unanswered(await import("./sentWaiting.ts"), machine, key, "first", 1_000);
      rememberWaitingSend(key, "second", 1_000 + WAITING_SEND_MS);
      clearMachineWaitingSends(machine);
      expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["first"]);
      dismissWaitingSend(key, currentWaitingSends(key)[0]!.id);
      expect(currentWaitingSends(key)).toEqual([]);
    } finally { forgetWaitingSends(key); }
  });

  function openTab() {
    const items = new Map<string, string>();
    const restore = stubGlobals({ sessionStorage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => { items.set(key, value); },
      removeItem: (key: string) => { items.delete(key); },
    } });
    const load = (page: string): Promise<typeof import("./sentWaiting.ts")> => import(`./sentWaiting.ts?${page}`);
    return { items, load, [Symbol.dispose]: restore };
  }

  it("reads this tab's unanswered sends back after a reload, under the herdr they were kept under only", async () => {
    using tab = openTab();
    const before = await tab.load("before-reload");
    const now = Date.now();
    const same = before.waitingKey("reload-same", "w1:p1");
    const replaced = before.waitingKey("reload-replaced", "w1:p1");
    unanswered(before, "reload-same", same, "lost on reload before", now - WAITING_SEND_MS);
    unanswered(before, "reload-replaced", replaced, "said to another herdr's pane", now - WAITING_SEND_MS);
    before.rememberWaitingSend(same, "still on its way", now);
    paneLifetimes.observe([{ id: "reload-replaced", snapshot: { panes: [], herdr_lifetime: "a-new-herdr" } } as unknown as Machine], (item) => item.pane_id);
    const after = await tab.load("after-reload");
    expect(after.currentWaitingSends(same).map((send) => [send.text, send.unanswered])).toEqual([["lost on reload before", true]]);
    expect(after.currentWaitingSends(replaced)).toEqual([]);
    after.dismissWaitingSend(same, after.currentWaitingSends(same)[0]!.id);
    expect(tab.items.size).toBe(0);
  });

  const readOn = (api: typeof import("./sentWaiting.ts"), key: string, turns: ConversationTurn[], at: number, source?: "agy-transcript") => {
    api.observeWaitingClock(key, new Date(at).toISOString(), 0, at);
    api.settleWaitingSends(key, turns, at, true, source);
  };

  it("matches an unanswered send after a reload to no turn it would not have taken before", async () => {
    using tab = openTab();
    const before = await tab.load("kept-turns-before");
    paneLifetimes.observe([{ id: "kept-turns", snapshot: { panes: [], herdr_lifetime: "kept-turns-herdr" } } as unknown as Machine], (item) => item.pane_id);
    const sent = Date.now() - 10 * WAITING_SEND_MS;
    const taken = before.waitingKey("kept-turns", "taken");
    const takenTurns = [assistant("earlier"), user("yes", sent + 200)];
    readOn(before, taken, [assistant("earlier")], sent - 50);
    before.rememberWaitingSend(taken, "yes", sent, before.waitingBaseline(taken, 0, sent));
    before.rememberWaitingSend(taken, "yes", sent + 100, before.waitingBaseline(taken, 0, sent + 100));
    before.restingSince(taken, sent + 300);
    readOn(before, taken, takenTurns, sent + WAITING_SEND_MS + 100);
    before.markUnanswered(taken, sent + WAITING_SEND_MS + 101);
    const held = before.waitingKey("kept-turns", "held");
    const heldTurns = [user("go", sent + 3_000), assistant("ok")];
    readOn(before, held, heldTurns, sent);
    before.rememberWaitingSend(held, "go", sent + 10, before.waitingBaseline(held, 0, sent + 10));
    before.restingSince(held, sent + 20);
    readOn(before, held, heldTurns, sent + WAITING_SEND_MS + 100);
    before.markUnanswered(held, sent + WAITING_SEND_MS + 101);
    const after = await tab.load("kept-turns-after");
    after.currentWaitingSends(taken);
    after.currentWaitingSends(held);
    readOn(after, taken, takenTurns, sent + WAITING_SEND_MS + 500);
    readOn(after, held, heldTurns, sent + WAITING_SEND_MS + 500);
    expect(after.currentWaitingSends(taken).map((send) => [send.text, send.unanswered])).toEqual([["yes", true]]);
    expect(after.currentWaitingSends(held).map((send) => [send.text, send.unanswered])).toEqual([["go", true]]);
  });

  it("keeps an Agy turn recorded before the send barred after a reload, though Agy dropped the send's icons", async () => {
    using tab = openTab();
    const before = await tab.load("kept-agy-before");
    paneLifetimes.observe([{ id: "kept-agy", snapshot: { panes: [], herdr_lifetime: "kept-agy-herdr" } } as unknown as Machine], (item) => item.pane_id);
    const sent = Date.now() - 10 * WAITING_SEND_MS;
    const held = before.waitingKey("kept-agy", "held");
    const heldTurns = [user("go", sent + 3_000), assistant("ok")];
    readOn(before, held, heldTurns, sent, "agy-transcript");
    before.rememberWaitingSend(held, "\uE0A0 go", sent + 10, before.waitingBaseline(held, 0, sent + 10));
    before.restingSince(held, sent + 20);
    readOn(before, held, heldTurns, sent + WAITING_SEND_MS + 100, "agy-transcript");
    before.markUnanswered(held, sent + WAITING_SEND_MS + 101);
    const after = await tab.load("kept-agy-after");
    after.currentWaitingSends(held);
    readOn(after, held, heldTurns, sent + WAITING_SEND_MS + 500, "agy-transcript");
    expect(after.currentWaitingSends(held).map((send) => [send.text, send.unanswered])).toEqual([["\uE0A0 go", true]]);
  });

  it("keeps the sends read back after a reload through a lost connection, before the page knows the PC's herdr", async () => {
    using tab = openTab();
    const machine = "kept-offline";
    const before = await tab.load("kept-offline-before");
    const key = before.waitingKey(machine, "w1:p1");
    unanswered(before, machine, key, "said before the reload", Date.now() - WAITING_SEND_MS);
    const kept = new Map(tab.items);
    paneLifetimes.observe([{ id: machine, snapshot: { panes: [] } } as unknown as Machine], (item) => item.pane_id);
    for (const [name, value] of kept) tab.items.set(name, value);
    const after = await tab.load("kept-offline-after");
    expect(after.currentWaitingSends(key)).toEqual([]);
    after.settleWaitingSends(key, [], Date.now(), true);
    after.clearMachineWaitingSends(machine);
    paneLifetimes.observe([{ id: machine, snapshot: { panes: [], herdr_lifetime: `${machine}-herdr` } } as unknown as Machine], (item) => item.pane_id);
    expect(after.currentWaitingSends(key).map((send) => [send.text, send.unanswered])).toEqual([["said before the reload", true]]);
  });

  it("lets a replaced herdr's waiting sends go: the new herdr gives the same pane ids to other panes", () => {
    const roster = (lifetime: string) => [{ id: "local", snapshot: { panes: [], herdr_lifetime: lifetime } } as unknown as Machine];
    paneLifetimes.observe(roster("waiting-herdr-a"), (item) => item.pane_id);
    rememberWaitingSend(key, "deploy it", Date.now());
    paneLifetimes.observe(roster("waiting-herdr-b"), (item) => item.pane_id);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("bounds an unshown earlier turn by the newest turn the chat showed, the agent's included", () => {
    const shownTurns = [user("earlier", 1_000), { ...assistant("answer"), ts: new Date(100_000).toISOString() }];
    settleWaitingSends(key, shownTurns, 101_000, true);
    rememberWaitingSend(key, "yes", 151_123, waitingBaseline(key));
    settleWaitingSends(key, [...shownTurns, user("yes", 150_123)], 152_000, true);
    expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["yes"]);
    settleWaitingSends(key, [...shownTurns, user("yes", 150_123), user("yes", 151_500)], 153_000, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("settles the first message of an empty chat whatever the browser's clock says", () => {
    settleWaitingSends(key, [], pc + 60_000, true);
    rememberWaitingSend(key, "first", pc + 60_500, waitingBaseline(key));
    settleWaitingSends(key, [user("first", pc + 900)], pc + 61_000, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("keeps the time the chat first showed its turns: settling again for the waiting list is no new read", () => {
    settleWaitingSends(key, [user("earlier", 1_000)], 1_500, true);
    rememberWaitingSend(key, "first follow-up", 3_000, waitingBaseline(key));
    settleWaitingSends(key, [user("earlier", 1_000)], 3_200, true);
    rememberWaitingSend(key, "repeat", 3_300, waitingBaseline(key));
    settleWaitingSends(key, [user("earlier", 1_000), user("repeat", 2_037)], 3_400, true);
    expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["first follow-up", "repeat"]);
  });

  it("settles a send by its own turn when the transcript keeps whole seconds", () => {
    settleWaitingSends(key, [user("earlier", 1_000)], 1_500, true);
    rememberWaitingSend(key, "next", 2_500, waitingBaseline(key));
    settleWaitingSends(key, [user("earlier", 1_000), user("next", 2_000)], 2_700, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  const sameSecond = { ...assistant("ok"), ts: new Date(second).toISOString() };
  const later = { ...assistant("more"), ts: new Date(second + 1_000).toISOString() };

  it.each([1, 500, 999])("accepts a final whole-second match on the first read (offset %i ms)", offset => {
    const text = "check 한😀 now";
    rememberWaitingSend(key, text, second + offset, waitingBaseline(key));
    const turns = offset === 500 ? [user("earlier", second - 60_000), user(text, second)] : [user(text, second)];
    settleWaitingSends(key, turns, second + offset + 1, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it.each([
    ["undated", { ...assistant("ok"), ts: null }],
    ["in the same second", sameSecond],
  ] as const)("waits when the first read has another turn %s after the match", (_when, reply) => {
    const turns = [user("next", second), reply];
    rememberWaitingSend(key, "next", second + 500, waitingBaseline(key));
    settleWaitingSends(key, turns, second + 800, true);
    expect(currentWaitingSends(key).map(send => send.text)).toEqual(["next"]);
    settleWaitingSends(key, [...turns, later], second + 1_400, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it.each([[false, 700], [true, 1], [true, 700], [true, 999]] as const)(
    "ignores an older exchange in the same second on the first read (stamped %p, offset %i ms, #3192)", (stamped, offset) => {
      const earlier = [user("repeat", second), sameSecond];
      const at = second + offset;
      const baseline = waitingBaseline(key);
      rememberWaitingSend(key, "repeat", at, stamped ? stampedBaseline(baseline, new Date(at).toISOString(), at) : baseline);
      settleWaitingSends(key, earlier, at + 1, true);
      expect(currentWaitingSends(key).map(send => send.text)).toEqual(["repeat"]);
      settleWaitingSends(key, [...earlier, user("repeat", second), later], second + 1_400, true);
      expect(currentWaitingSends(key)).toEqual([]);
    },
  );

  it("settles a stamped send after the chat's read by its own whole-second turn though the answer began in that second", () => {
    const earlier = user("earlier", second - 60_000);
    settleWaitingSends(key, [earlier], second, true);
    // stamped at 02.400, written at 02.600 and answered from 02.800: Grok keeps both as 02
    rememberWaitingSend(key, "next", second + 400, stampedBaseline(waitingBaseline(key), new Date(second + 400).toISOString(), second + 400));
    settleWaitingSends(key, [earlier, user("next", second), sameSecond], second + 900, true);
    expect(currentWaitingSends(key)).toEqual([]);
  });

  it("drops every waiting send of a PC whose connection went, and only that PC's", () => {
    const here = waitingKey("local", "w1:p1"), other = waitingKey("local", "w2:p1"), away = waitingKey("remote", "w1:p1");
    try {
      for (const key of [here, other, away]) rememberWaitingSend(key, "deploy it", Date.now());
      forgetMachineWaitingSends("local");
      expect([currentWaitingSends(here), currentWaitingSends(other), currentWaitingSends(away).length]).toEqual([[], [], 1]);
    } finally { for (const key of [here, other, away]) forgetWaitingSends(key); }
  });

  it("connection cleanup clears that PC's waiting copies while retaining loaded transcript baselines", () => {
    const here = waitingKey("cleanup-PC", "cleanup-owner"), other = waitingKey("cleanup-PC", "cleanup-sibling"), away = waitingKey("cleanup-away", "cleanup-owner");
    const keys = [here, other, away];
    paneLifetimes.observe(["cleanup-PC", "cleanup-away"].map((id) => ({ id, snapshot: { panes: [], herdr_lifetime: `${id}-herdr` } } as unknown as Machine)));
    try {
      for (const key of keys) {
        settleWaitingSends(key, [user("earlier", 1)], 10, true);
        rememberWaitingSend(key, "next", 20, waitingBaseline(key));
      }
      const baselines = keys.map((key) => waitingBaseline(key));
      clearMachineWaitingSends("cleanup-PC");
      expect(keys.map((key) => currentWaitingSends(key).length)).toEqual([0, 0, 1]);
      for (const [index, key] of keys.entries()) expect(waitingBaseline(key)).toEqual(baselines[index]!);
      // A replaced Herdr must still forget those baselines before its pane IDs are reused.
      forgetMachineWaitingSends("cleanup-PC");
      expect(keys.map((key) => waitingBaseline(key) === null)).toEqual([true, true, false]);
    } finally { for (const key of keys) forgetWaitingSends(key); }
  });

  it("prunes only panes proved closed by a connected PC's fresh snapshot", () => {
    const keys = [waitingKey("local", "closed"), waitingKey("local", "active"), waitingKey("local", "sibling"), waitingKey("remote", "closed"), waitingKey("local", "not-listed-yet")];
    const roster = (state: Machine["state"], snapshot: Machine["snapshot"]) => [{ id: "local", state, snapshot } as Machine];
    const snapshot = { panes: [{ pane_id: "active" }, { pane_id: "sibling" }] } as Machine["snapshot"];
    try {
      for (const key of keys) {
        settleWaitingSends(key, [user("earlier", 1)], 10, true);
        rememberWaitingSend(key, "next", 20, waitingBaseline(key));
      }
      const baselines = keys.map((key) => waitingBaseline(key));
      pruneWaitingSends(roster("connected", { panes: [{ pane_id: "closed" }, { pane_id: "active" }, { pane_id: "sibling" }] } as Machine["snapshot"]));
      expect(waitingBaseline(keys[4]!)).toEqual(baselines[4]!);
      for (const machines of [[], roster("disconnected", snapshot), roster("connecting", snapshot), roster("reconnecting", snapshot), roster("error", snapshot), roster("connected", null)]) {
        pruneWaitingSends(machines);
        expect(keys.map((key) => waitingBaseline(key))).toEqual(baselines);
        expect(keys.map((key) => currentWaitingSends(key).length)).toEqual([1, 1, 1, 1, 1]);
      }
      pruneWaitingSends(roster("connected", snapshot));
      expect(keys.map((key) => currentWaitingSends(key).length)).toEqual([0, 1, 1, 1, 1]);
      expect(waitingBaseline(keys[0]!)).toBeNull();
      for (const index of [1, 2, 3, 4]) expect(waitingBaseline(keys[index]!)).toEqual(baselines[index]!);
      pruneWaitingSends(roster("connected", { panes: [...snapshot!.panes, { pane_id: "not-listed-yet" }] } as Machine["snapshot"]));
      pruneWaitingSends(roster("connected", snapshot));
      expect(waitingBaseline(keys[4]!)).toBeNull();
      expect(currentWaitingSends(keys[4]!)).toEqual([]);
    } finally { for (const key of keys) forgetWaitingSends(key); }
  });

  it("forgets roster closure evidence when a PC's Herdr is retired", () => {
    const key = waitingKey("retired-PC", "reused");
    const roster = (panes: { pane_id: string }[]) => [{ id: "retired-PC", state: "connected", snapshot: { panes } } as Machine];
    try {
      pruneWaitingSends(roster([{ pane_id: "reused" }]));
      forgetMachineWaitingSends("retired-PC");
      settleWaitingSends(key, [user("new lifetime", 1)], 10, true);
      const baseline = waitingBaseline(key);
      pruneWaitingSends(roster([]));
      expect(waitingBaseline(key)).toEqual(baseline);
    } finally { forgetMachineWaitingSends("retired-PC"); }
  });

  it("a bridge that names no herdr loses its baselines with the connection: a replacement could reuse its pane ids", () => {
    const key = waitingKey("unnamed-PC", "reused");
    paneLifetimes.observe([{ id: "unnamed-PC", snapshot: { panes: [] } } as unknown as Machine]);
    try {
      settleWaitingSends(key, [], 10, true);
      clearMachineWaitingSends("unnamed-PC");
      expect(waitingBaseline(key)).toBeNull();
    } finally { forgetMachineWaitingSends("unnamed-PC"); }
  });

  it("does not prune by a roster read from a herdr the page already left", () => {
    const key = waitingKey("moved-PC", "new-pane");
    const roster = (lifetime: string, panes: { pane_id: string }[]) => [{ id: "moved-PC", state: "connected", snapshot: { panes, herdr_lifetime: lifetime } } as unknown as Machine];
    try {
      paneLifetimes.observe(roster("moved-a", []));
      paneLifetimes.observe(roster("moved-b", [{ pane_id: "new-pane" }]));
      pruneWaitingSends(roster("moved-b", [{ pane_id: "new-pane" }]));
      rememberWaitingSend(key, "still mine", Date.now());
      const stale = roster("moved-a", []);
      paneLifetimes.observe(stale);
      pruneWaitingSends(stale);
      expect(currentWaitingSends(key).map((send) => send.text)).toEqual(["still mine"]);
    } finally { forgetMachineWaitingSends("moved-PC"); }
  });

  it("keeps a chat's baseline while it remounts empty before its read", () => {
    settleWaitingSends(key, [user("earlier", 1_000)], 3_000, true);
    const baseline = waitingBaseline(key);
    settleWaitingSends(key, [], 9_000, false);
    settleWaitingSends(key, [user("earlier", 1_000)], 9_100, true);
    expect(waitingBaseline(key)).toEqual(baseline);
  });

  it("forgets a replaced transcript's baseline before the next send", () => {
    const key = waitingKey("local", "replaced"), sibling = waitingKey("local", "retained-sibling");
    const turn = user("repeat", 10_000);
    try {
      for (const pane of [key, sibling]) settleWaitingSends(pane, [turn], 3_000, true);
      const retained = waitingBaseline(sibling);
      forgetWaitingBaseline(key);
      expect(waitingBaseline(key)).toBeNull();
      expect(waitingBaseline(sibling)).toEqual(retained);
      rememberWaitingSend(key, "repeat", 3_100, waitingBaseline(key));
      settleWaitingSends(key, [turn], 3_200, true);
      expect(currentWaitingSends(key)).toEqual([]);
    } finally { for (const pane of [key, sibling]) forgetWaitingSends(pane); }
  });

  it("records no baseline for a chat that has not read its transcript", () => {
    settleWaitingSends(key, [], 1_000, false);
    expect(waitingBaseline(key)).toBeNull();
  });
});

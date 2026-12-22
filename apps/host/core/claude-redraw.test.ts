import { describe, expect, it } from "bun:test";
import { type ClaudeInputLook, type ClaudeLook, claudeLookSays, ClaudeRedraw, REDRAW_POLL_MS, REDRAW_WAIT_MS } from "./claude-redraw.ts";

/** A clock that moves only while the send pauses, and `late` ms more each time. */
function clocked(late = 0) {
  let now = 0;
  const pauses: number[] = [];
  const redraw = new ClaudeRedraw(() => now, async (ms) => { pauses.push(ms); now += ms + late; });
  return { redraw, pauses, waited: () => now };
}
const over = (at: number, now: () => number) => async (): Promise<ClaudeInputLook> => now() >= at ? "ready" : "redrawing";

it("answers at once when the first look does", async () => {
  const { redraw, pauses } = clocked();
  expect(await redraw.passes(async () => "ready", () => { throw new Error("asked"); })).toBe(true);
  expect(await redraw.passes(async () => "refused", () => { throw new Error("asked"); })).toBe(false);
  expect(pauses).toEqual([]);
  expect(redraw.waited).toBe(false);
});

it("shares one second among all the checks of a send", async () => {
  const { redraw, waited } = clocked();
  expect(await redraw.passes(over(600, waited), () => true)).toBe(true);
  expect(waited()).toBe(600);
  // the Enter's redraw never ends: what is left of the second, and no more
  expect(await redraw.passes(async () => "redrawing", () => true)).toBe(false);
  expect(waited()).toBe(REDRAW_WAIT_MS);
  let looks = 0;
  expect(await redraw.passes(async () => { looks++; return "redrawing"; }, () => true)).toBe(false);
  expect(looks).toBe(1);
  expect(waited()).toBe(REDRAW_WAIT_MS);
});

it("counts what a slow PC's timers and looks take, not how often it looked", async () => {
  const { redraw, pauses, waited } = clocked(460);
  expect(await redraw.passes(async () => "redrawing", () => true)).toBe(false);
  expect(pauses).toEqual([REDRAW_POLL_MS, REDRAW_POLL_MS]);
  expect(waited()).toBe(REDRAW_WAIT_MS);
});

it("looks once more when the wait's last pause ends", async () => {
  const { redraw, waited } = clocked();
  expect(await redraw.passes(over(REDRAW_WAIT_MS, waited), () => true)).toBe(true);
});

it.each([1, 2, 3])("ends without another write once it may not go on (asked %i times)", async (asked) => {
  const { redraw } = clocked();
  let still = 0;
  let looks = 0;
  expect(await redraw.passes(async () => looks++ === 0 ? "redrawing" : "ready", () => ++still < asked)).toBe(false);
  // before the pause, after it, and after the look that passed
  expect(looks).toBe(asked === 3 ? 2 : 1);
});

it("asks whether it may go on in every later check of a write that waited, also when that one passes at once", async () => {
  const { redraw, waited } = clocked();
  let typed = false;
  const still = () => !typed;
  expect(await redraw.passes(over(80, waited), still)).toBe(true);
  expect(await redraw.passes(async () => "ready", still)).toBe(true);
  typed = true;
  expect(await redraw.passes(async () => "ready", still)).toBe(false);
});

it("takes a folded paste for ours only while its box showed no other words", () => {
  const { redraw } = clocked();
  redraw.untyped('❯ Try "fix lint errors"');
  redraw.shows('❯ Try "fix lint errors"');
  redraw.shows(null);
  redraw.shows("❯ ");
  redraw.shows("❯ [Pasted text #1 +2 lines]");
  expect(redraw.only("❯ [Pasted text #1\n  +2 lines]")).toBe(true);
  expect(redraw.only("❯ [Pasted text #2 +2 lines]")).toBe(false);
  redraw.shows("❯ [Pasted text #2 +2 lines]");
  expect(redraw.only("❯ [Pasted text #2 +2 lines]")).toBe(false);
});

it.each([[true, false], [null, true], [false, true]])("counts Claude's own suggestion for other words only when its colours say a person typed it (%p)", (typed, ours) => {
  const { redraw } = clocked();
  redraw.untyped("❯ run the tests");
  redraw.shows("❯ run the tests", typed);
  redraw.shows("❯ [Pasted text #1 +2 lines]");
  expect(redraw.only("❯ [Pasted text #1 +2 lines]")).toBe(ours);
});

describe("one look", () => {
  type Picture = Partial<ClaudeLook> & Pick<ClaudeLook, "reads">;
  const says = (at: ClaudeLook["at"], picture: Picture): ClaudeInputLook => claudeLookSays({ at, settled: true, typed: false, holds: false, again: false, ...picture });
  const go = "ready", again = "redrawing", refuse = "refused";

  it.each<[string, Picture, paste: ClaudeInputLook, enter: ClaudeInputLook]>([
    // whatever else is known of the picture
    ["a card", { reads: ["waits"] }, refuse, refuse],
    ["a card in one read, gone in the last", { reads: ["waits", "empty"] }, refuse, refuse],
    ["a card in a picture that moves", { reads: ["empty", "waits"], settled: false, typed: null }, refuse, refuse],
    ["a command", { reads: ["foreign"], typed: true }, refuse, refuse],
    ["a command in one read, our message in the last", { reads: ["foreign", "words"], holds: true }, refuse, refuse],
    ["a command in a picture that moves", { reads: ["foreign"], settled: false, typed: null }, refuse, refuse],
    ["a folded paste", { reads: ["folded"], typed: true }, refuse, again],
    ["a folded paste in one read, an empty box in the last", { reads: ["folded", "empty"], again: true }, refuse, again],
    ["a folded paste in a picture that moves", { reads: ["words", "folded"], settled: false, typed: null }, refuse, again],
    ["our folded paste", { reads: ["folded"], typed: null, holds: true }, refuse, go],
    // while it moves nothing else counts
    ["an empty box in a picture that moves", { reads: ["words", "empty"], settled: false }, again, again],
    ["our message in a picture that moves", { reads: ["words"], settled: false, holds: true }, again, again],
    // a settled picture
    ["an empty box", { reads: ["empty"] }, go, again],
    ["an empty box after a redraw", { reads: ["empty"], again: true }, go, again],
    ["our folded paste in one read, an empty box in the last", { reads: ["folded", "empty"] }, refuse, again],
    ["an empty box in one read, our folded paste in the last", { reads: ["empty", "folded"], typed: null, holds: true }, refuse, go],
    ["no box", { reads: ["none"] }, go, again],
    ["no box after a redraw", { reads: ["none"], again: true }, again, again],
    ["Claude's own suggestion", { reads: ["words"] }, go, again],
    ["words whose colours cannot be checked", { reads: ["words"], typed: null }, again, again],
    ["words a person typed", { reads: ["words"], typed: true }, refuse, again],
  ])("%s", (_picture, picture, paste, enter) => {
    expect([says("paste", picture), says("Enter", picture)]).toEqual([paste, enter]);
  });

  it.each<[string, Picture, paste: ClaudeInputLook, enter: ClaudeInputLook]>([
    ["a card", { reads: ["waits"], holds: true }, refuse, refuse],
    ["the command the person saw", { reads: ["foreign"], typed: true, holds: true }, go, go],
    ["the box the person saw, while the picture moves", { reads: ["words"], settled: false, holds: true }, again, again],
    ["another box than the person saw", { reads: ["words"], typed: null }, refuse, again],
    ["an empty box", { reads: ["empty"] }, refuse, again],
  ])("over a box the person agreed to: %s", (_picture, picture, paste, enter) => {
    expect([says("paste", { over: true, ...picture }), says("Enter", { over: true, ...picture })]).toEqual([paste, enter]);
  });
});

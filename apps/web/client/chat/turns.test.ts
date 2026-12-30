import { expect, it } from "bun:test";
import type { Entry } from "../../../../packages/wire/v1.ts";
import type { Sent } from "../outbox.ts";
import { rowsOf } from "./rows.ts";
import { fold, idsOf, isIn, type Line, type Seen, toolsOf, type Watched, watched, wholeFrom } from "./turns.ts";

const entry = (id: string, at: number, type: string, more: object = {}): Entry => ({ id, at, type, files: [], name: "Bash", summary: "", ok: true, detail: true, text: id, ...more }) as unknown as Entry;
const user = (id: string, at: number): Entry => entry(id, at, "user"), tool = (id: string, at: number, more?: object): Entry => entry(id, at, "tool", more), text = (id: string, at: number, more?: object): Entry => entry(id, at, "text", more), note = (id: string, at: number, more?: object): Entry => entry(id, at, "note", more);
const NONE = (): boolean => false;
const rows = (all: Entry[], { sent = [], ...more }: { sent?: Sent[]; resting?: boolean; begun?: boolean; thinking?: boolean } = {}) => rowsOf(all, sent, { resting: true, thinking: false, ...more });
/** What stands there: the line of a turn by what is in it, and what belongs to an open one behind a `>`. */
const told = (lines: readonly Line[]): string[] => lines.map(({ row, within }) => `${within === undefined ? "" : "> "}${row.kind === "turn" ? `(${idsOf(row).join(" ")})` : row.kind === "foot" ? `= ${row.text}` : row.id}`);
const folded = (all: Entry[], more?: Parameters<typeof rows>[1], isOpen: (id: string) => boolean = NONE, isWhole: (id: string) => boolean = NONE): string[] => told(fold(rows(all, more), isOpen, isWhole));
const took = (all: Entry[]): (number | null)[] => fold(rows(all), NONE, NONE).flatMap(({ row }) => row.kind === "turn" ? [row.took] : []);

const ONE = [user("go", 1_000), text("I look.", 2_000, { update: true }), tool("t1", 3_000), tool("t2", 4_000), text("Found it.", 9_000, { update: true }), tool("t3", 10_000, { ok: false }), text("It is done.", 61_000)];

it("puts what led to the last words of a turn into one line, with how long all of it took", () => {
  expect(folded(ONE)).toEqual(["go", "(I look. t1 t2 Found it. t3)", "It is done.", "= It is done."]);
  expect([took(ONE), fold(rows(ONE), NONE, NONE).flatMap(({ row }) => row.kind === "turn" ? [toolsOf(row.way).length] : [])]).toEqual([[60_000], [3]]);
  // opened by any entry in it, all of it is there in its order
  for (const id of ["I look.", "t2", "t3"]) expect(folded(ONE, {}, (one) => one === id)).toEqual(["go", "(I look. t1 t2 Found it. t3)", "> I look.", "> t1", "> Found it.", "> t3", "It is done.", "= It is done."]);
  expect(folded(ONE, {}, NONE, (one) => one === "t2")).toEqual(["go", "I look.", "t1", "Found it.", "t3", "It is done.", "= It is done."]);
  // the beginning is further up: nobody can tell how long it took, and it is the same line once that is here
  const [cut, whole] = [ONE.slice(3), ONE].map((all) => fold(rows(all, { begun: all === ONE }), NONE, NONE).map(({ row }) => row).find(({ kind }) => kind === "turn")!);
  expect([cut!.id, cut!.kind === "turn" && cut!.took]).toEqual([whole!.id, null]);
});

it("leaves a single step, thoughts and an answer alone, and what an agent still is at", () => {
  expect(folded([user("go", 1), tool("t1", 2), text("Done.", 3)])).toEqual(["go", "t1", "Done.", "= Done."]);
  expect(folded([user("go", 1), tool("t1", 2), tool("t2", 3), text("Done.", 4)])).toEqual(["go", "(t1 t2)", "Done.", "= Done."]);
  expect(folded([user("go", 1), entry("I think.", 2, "thinking"), text("Yes.", 3), text("And no.", 4)], { thinking: true })).toEqual(["go", "I think.", "Yes.", "And no.", "= Yes.\n\nAnd no."]);
  // it was stopped, or closed: the line stands for what came after its last words too, and opened that is below them again
  const stopped = [user("go", 1_000), tool("t1", 2_000), text("Half.", 3_000), tool("t2", 4_000), text("More.", 5_000), tool("t3", 6_000), tool("t4", 7_000), note("stop", 9_000, { of: "stop" })];
  expect([folded(stopped), took(stopped)]).toEqual([["go", "(t1 Half. t2 t3 t4)", "More.", "stop", "= More."], [8_000]]);
  expect(folded(stopped, {}, (one) => one === "t4")).toEqual(["go", "(t1 Half. t2 t3 t4)", "> t1", "> Half.", "> t2", "> More.", "> t3", "stop", "= Half.\n\nMore."]);
  expect([folded(stopped.slice(0, -1)), took(stopped.slice(0, -1))]).toEqual([["go", "(t1 Half. t2 t3 t4)", "More.", "= More."], [null]]);
  // that it was cut off stays in sight as well, whatever comes after it
  expect(folded([user("go", 1), tool("t1", 2), tool("t2", 3), text("Half.", 4), note("cut", 5, { of: "cut", failed: true }), text("No.", 6)])).toEqual(["go", "(t1 t2)", "Half.", "cut", "No.", "= Half.\n\nNo."]);
  // nothing led to those words
  expect(folded([user("go", 1), text("I look.", 2), tool("t1", 3), tool("t2", 4), note("stop", 5, { of: "stop" })])).toEqual(["go", "I look.", "t1", "stop", "= I look."]);
});

it("keeps an answer in sight that a last step and a few words on that follow", () => {
  const long = "The page is slow because it reads the whole table each time. ".repeat(8).trim(), list = `Three reasons:\n\n1. ${"It asks the same thing again. ".repeat(3)}\n2. ${"There is no index. ".repeat(5)}`, korean = "결제 화면을 열 때마다 같은 내역을 세 번 불러와서 느립니다. ".repeat(7).trim();
  const turn = (answer: Entry, ...after: Entry[]): Entry[] => [user("go", 1), text("I look.", 2), tool("t1", 3), tool("t2", 4), answer, ...after], plan = tool("p", 6, { name: "TodoWrite" });
  for (const words of [long, list, korean]) expect(folded(turn(text(words, 5), tool("t3", 6), text("Noted.", 7)))).toEqual(["go", "(I look. t1 t2 t3)", words, "Noted.", `= ${words}\n\nNoted.`]);
  // a list of what is to be done is no step, and a few words between are passed over
  expect(folded(turn(text(long, 5), plan, text("I note it.", 7), tool("t3", 8), text("Noted.", 9)))).toEqual(["go", "(I look. t1 t2 p I note it. t3)", long, "Noted.", `= ${long}\n\nNoted.`]);
  // opened, all of it is in its order
  expect(folded(turn(text(long, 5), tool("t3", 6), text("Noted.", 7)), {}, (one) => one === "t3").map((one) => one.replace(long, "long"))).toEqual(["go", "(I look. t1 t2 t3)", "> I look.", "> t1", "> long", "> t3", "Noted.", "= I look.\n\nlong\n\nNoted."]);
  const hidden = (all: Entry[]): boolean => folded(all).some((one) => one.startsWith("(") && one.includes(long));
  // said on the way, followed by more work or a question, or by an answer of its own, it is folded as before
  expect([
    turn(text(long, 5, { update: true }), tool("t3", 6), text("Noted.", 7)), turn(text(long, 5), tool("t3", 6), tool("t4", 7), text("Noted.", 8)),
    turn(text(long, 5), tool("q", 6, { name: "AskUserQuestion" }), tool("t3", 7), text("Noted.", 8)), turn(text(long, 5), tool("t3", 6), text(`${long} And more.`, 7)), turn(text(long, 5), tool("t3", 6), text(list, 7)),
  ].map(hidden)).toEqual([true, true, true, true, true]);
  expect(folded(turn(text("I found it.", 5), tool("t3", 6), text("Noted.", 7)))).toEqual(["go", "(I look. t1 t2 I found it. t3)", "Noted.", "= Noted."]);
  // asked in words it is a question too, and what is in order is no mere end, however it is written
  for (const end of ["~~~\nx\n~~~", "Result\n======", "a | b\n--- | ---\n1 | 2"]) expect(hidden(turn(text(long, 5), tool("t3", 6), text(end, 7)))).toBe(true);
  expect(hidden(turn(text(long, 5), text("Which one?", 6, { asks: true }), tool("t3", 7), text("Noted.", 8)))).toBe(true);
  // only letters that say more count twice, and what is not in sight does not count
  const signs = (n: number, last: string): string => `${"a".repeat(n - 1)}${last}`;
  expect(hidden(turn(text(long, 5), tool("t3", 6), text(signs(260, "—"), 7)))).toBe(false);
  expect([signs(259, "𠀀"), signs(260, "𠀀")].map((end) => hidden(turn(text(long, 5), tool("t3", 6), text(end, 7))))).toEqual([false, true]);
  expect(folded(turn(text(signs(399, "—"), 5), tool("t3", 6), text("Noted.", 7)))).toHaveLength(4);
  expect(hidden(turn(text(long, 5), tool("t3", 6), text("Noted.", 7), text("b".repeat(400), 8, { update: true }), text("Done.", 9)))).toBe(false);
  // where nothing else led to it a single step stands there itself
  expect(folded([user("go", 1), text(long, 2), tool("t1", 3), text("Noted.", 4)])).toEqual(["go", long, "t1", "Noted.", `= ${long}\n\nNoted.`]);
});

it("keeps all of an answer that is several texts, and copies that", () => {
  const steps = [user("go", 1), text("I look.", 2), tool("t1", 3), tool("t2", 4)];
  expect(folded([...steps, text("Two things.", 5), text("Both are done.", 6)])).toEqual(["go", "(I look. t1 t2)", "Two things.", "Both are done.", "= Two things.\n\nBoth are done."]);
  // what it says or thinks before that is on the way, wherever it stands
  expect(folded([...steps, text("I sum it up.", 5, { update: true }), text("Two things.", 6), entry("I think.", 7, "thinking"), text("Both are done.", 8)], { thinking: true })).toEqual(["go", "(I look. t1 t2 I sum it up. I think.)", "Two things.", "Both are done.", "= Two things.\n\nBoth are done."]);
  // where all of it was only on the way, the last word of it stays
  expect(folded([...steps, text("One is left.", 5, { update: true }), text("I look again.", 6, { update: true })], { resting: false })).toEqual(["go", "(I look. t1 t2 One is left.)", "I look again."]);
});

it("keeps what somebody said or decided in sight, and what the turn ended with", () => {
  const during = [user("go", 1), tool("t1", 2), tool("t2", 3), text("Half.", 4, { update: true }), tool("t3", 5), user("Also this.", 6), tool("t4", 7), text("Both, then.", 8, { update: true }), tool("t5", 9), text("Done.", 10)];
  expect([folded(during), took(during)]).toEqual([["go", "(t1 t2 t3)", "Half.", "Also this.", "(t4 Both, then. t5)", "Done.", "= Done."], [5, 4]]);
  // a card that somebody answered
  const said = (question: object, state = "delivered"): Sent => ({ request: "yes", made: 3, state, what: { kind: "answer", question: { id: "q", asked: 3, ...question } } }) as unknown as Sent, answer = said({ prose: true });
  expect(folded([user("go", 1), tool("t1", 2), tool("t2", 4), text("Done.", 5)], { sent: [answer] })).toEqual(["go", "(t1 t2)", "yes", "Done.", "= Done."]);
  // what it asked and was answered elsewhere, also where that was two things; a question is no step, so one beside it stands there itself
  const ask = (id: string, at: number): Entry => tool(id, at, { name: "AskUserQuestion" }), asked = [user("go", 1), tool("t1", 2), ask("which", 3), tool("t2", 4), ask("how", 5), ask("when", 6), text("Done.", 7)];
  expect(folded(asked)).toEqual(["go", "(t1 which t2 how when)", "which", "how", "when", "Done.", "= Done."]);
  expect(folded(asked, {}, (one) => one === "which")).toEqual(["go", "(t1 which t2 how when)", "> t1", "Done.", "= Done."]);
  expect(folded(asked, { sent: [answer] })).toEqual(["go", "(t1 which t2 how when)", "yes", "how", "when", "Done.", "= Done."]);
  // a yes to a call answers no question, nor does one that never got there
  for (const sent of [said({}), said({ prose: true }, "expired")]) expect(folded(asked, { sent: [sent] })).toEqual(["go", "(t1 which t2 how when)", "which", "yes", "how", "when", "Done.", "= Done."]);
  expect(folded([user("go", 1), tool("t1", 2), tool("plan", 3, { name: "ExitPlanMode" }), tool("t2", 4), text("Done.", 5)], { sent: [said({ plan: true })] })).toEqual(["go", "(t1 plan t2)", "yes", "Done.", "= Done."]);
  // what stands out of a line that is closed says so
  expect(fold(rows(asked), NONE, NONE).filter(({ out }) => out).map(({ row }) => row.id)).toEqual(["which", "how", "when"]);
  // one that it goes on without
  expect(folded([user("go", 1), tool("t1", 2), text("Which colour?", 3, { asks: true }), tool("t2", 4), text("Done.", 5)])).toEqual(["go", "(t1 t2)", "Which colour?", "Done.", "= Done."]);
  expect(folded([user("go", 1), text("I look.", 2), tool("t1", 3), ask("which", 4), text("Done.", 5)])).toEqual(["go", "(I look. t1 which)", "which", "Done.", "= Done."]);
  expect(folded([user("go", 1), tool("t1", 2), ask("which", 3), text("Done.", 5)])).toEqual(["go", "t1", "Done.", "= Done."]);
  expect(toolsOf(rows(asked)).map(({ id }) => id)).toEqual(["t1", "t2"]);
  // a request that failed and that it got over, and one that it did not; a limit; what changed
  const failed = { failed: true }, limit = { failed: true, limit: { opens: null } };
  expect(folded([user("go", 1), tool("t1", 2), note("lost", 3, failed), tool("t2", 4), text("Done.", 5), entry("changed", 6, "files")])).toEqual(["go", "(t1 lost t2)", "Done.", "changed", "= Done."]);
  // a file that it handed over, and a picture that it drew, also after its last words
  expect(folded([user("go", 1), tool("t1", 2), text("the plan", 3, { update: true, hands: true }), text("", 4, { update: true, pictures: 1 }), tool("t2", 5), text("Done.", 6), tool("t3", 7), text("the rest", 8, { update: true, hands: true })])).toEqual(["go", "(t1 t2 t3)", "the plan", "", "Done.", "the rest", "= Done."]);
  expect(folded([user("go", 1), tool("t1", 2), tool("t2", 3), text("Half.", 4), note("lost", 5, failed)])).toEqual(["go", "(t1 t2)", "Half.", "lost", "= Half."]);
  expect(folded([user("go", 1), tool("t1", 2), note("used up", 3, limit), tool("t2", 4), text("Done.", 5)])).toEqual(["go", "(t1 t2)", "used up", "Done.", "= Done."]);
});

it("has a line for each turn, also where nobody said anything between them", () => {
  const woken = [user("go", 1), tool("t1", 2), tool("t2", 3), text("I wait for it.", 4, { ends: true }), tool("t3", 5_000), tool("t4", 6_000), text("It passed.", 9_000, { ends: true })];
  expect(folded(woken)).toEqual(["go", "(t1 t2)", "I wait for it.", "= I wait for it.", "(t3 t4)", "It passed.", "= It passed."]);
  expect(folded(woken, {}, NONE, (one) => one === "t4")).toEqual(["go", "(t1 t2)", "I wait for it.", "= I wait for it.", "t3", "It passed.", "= It passed."]);
  // without the beginning of the first one nothing sums it up, and they are two all the same
  expect(folded(woken.slice(1), { begun: false })).toEqual(["(t1 t2)", "I wait for it.", "(t3 t4)", "It passed.", "= It passed."]);
  const session = [...woken.slice(0, 4), note("Look at it.", 5_000, { of: "session" }), tool("t3", 5_001), tool("t4", 6_000), text("I did.", 7_000)];
  expect(folded(session)).toEqual(["go", "(t1 t2)", "I wait for it.", "= I wait for it.", "Look at it.", "(t3 t4)", "I did.", "= I did."]);
});

it("finds an entry in whatever it is folded into", () => {
  const lines = fold(rows(ONE), NONE, NONE).map(({ row }) => row);
  expect(["go", "t2", "Found it.", "It is done.", "nowhere"].map((id) => lines.findIndex((row) => isIn(row, id)))).toEqual([0, 1, 1, 2, -1]);
});

type How = Partial<Seen> & { sent?: Sent[] };
/** From which row on all stays whole as this comes in before somebody's eyes, one after the other: each time what is there, and how. */
function seen(...steps: [Entry[], How?][]): (string | null)[] {
  let had: Watched | null = null;
  return steps.map(([all, given = {}]) => {
    const { sent = [], isAtWork = false, ...how }: How = given, own = rows(all, { sent, resting: !isAtWork, begun: all[0]?.id === "go" });
    const at = (id: string): number => own.findIndex((row) => row.kind !== "sent" && isIn(row, id));
    had = watched(own, had, { isAtWork, rests: !isAtWork, isIdle: !isAtWork, follows: true, looks: true, ...how }, at);
    return own[wholeFrom(own, had, at)]?.id ?? null;
  });
}

it("folds what somebody saw at work once it is over, and for whoever was further up then with the next word", () => {
  const work = { isAtWork: true }, at = [user("go", 1), tool("t1", 2), text("Half.", 3, { update: true }), tool("t2", 4)], done = [...at, text("Done.", 5)], next = [...done, user("And?", 6)], more = [...next, tool("t3", 7), tool("t4", 8), text("Yes.", 9)];
  const message = (request: string): Sent => ({ request, made: 6, state: "delivered", what: { kind: "message", text: "And?", files: [], after: "Done.", conversation: "c" } }) as unknown as Sent, said = message("sent");
  // over when it is opened, all of it is folded; seen at work it stays until its last words are there
  expect(seen([done], [next, work])).toEqual([null, "And?"]);
  expect(seen([at, work], [done], [done, { sent: [said] }], [next], [next, work], [more])).toEqual(["go", null, null, "And?", "And?", null]);
  // a message is the next thing before the record has it, and the agent may be at it by then
  expect(seen([at, work], [done], [done, { sent: [said] }], [done, { ...work, sent: [said] }], [next, work])).toEqual(["go", null, null, null, "And?"]);
  // sent while the agent works, it is that once it is its turn
  expect(seen([at, work], [at, { ...work, sent: [said] }], [done, { sent: [said] }], [next, work], [more])).toEqual(["go", "go", null, "And?", null]);
  // also where it is over again before anybody hears of it, and where another one waits behind it
  expect(seen([at, work], [at, { ...work, sent: [said] }], [more])).toEqual(["go", "go", null]);
  expect(seen([at, work], [at, { ...work, sent: [said, message("too")] }], [next, { ...work, sent: [message("too")] }])).toEqual(["go", "go", "And?"]);
  // what the agent is at stays whole all the same, though its PC told only on the way that it works, and what was before that folds
  expect(seen([[]], [at.slice(0, 1)], [at], [at, work], [at, { ...work, sent: [said] }], [[...at, text("Half, too.", 5)], { ...work, sent: [said] }])).toEqual([null, "go", "go", "go", "go", "go"]);
  const before = [user("first", -9), tool("t8", -8), text("Fine.", -7, { ends: true }), tool("t9", -6)];
  expect(seen([before.slice(0, 2), work], [before.slice(0, 3)], [before, work], [before, { ...work, sent: [said] }])).toEqual(["first", null, "t9", "t9"]);
  // read on the way of the turn, it is no other one
  const during = [...at, user("And?", 5), tool("t3", 6)];
  expect(seen([at, work], [at, { ...work, sent: [said] }], [during, work], [[...during, text("Both.", 7)]])).toEqual(["go", "go", "go", null]);
  // one that never got there is no word
  expect(seen([at, work], [done], [done, { sent: [{ ...said, state: "refused" } as Sent] }])).toEqual(["go", null, null]);
  // whoever reads further up keeps all of it, and once they are at the end again until the next word
  const away = { follows: false }, last = [...more, user("Thanks.", 10)];
  expect(seen([at, work], [done, away], [next, { ...work, ...away }], [more, away], [more], [last])).toEqual(["go", "go", "go", "go", "go", "Thanks."]);
});

it("folds a turn only once its PC says that the agent rests and its last words are there", () => {
  const work = { isAtWork: true }, at = [user("go", 1), tool("t1", 2), tool("t2", 3)], half = [...at, text("Half.", 4, { update: true })], done = [...half, text("Done.", 5)], stop = note("stop", 6, { of: "stop" });
  // it rests a moment before its last words come: what it said on the way are none
  expect(seen([at, work], [at], [half], [done])).toEqual(["go", "go", "go", null]);
  // by the record it rests, and its PC says that it works
  expect(seen([at, work], [done, { rests: true, isIdle: false }], [[...done, tool("t3", 6)], work], [[...done, tool("t3", 6), text("All.", 7)]])).toEqual(["go", "go", "go", null]);
  // nothing told that it worked: only words that end a turn are its last ones
  expect(seen([[]], [at], [[...at, text("Found it.", 4)]], [[...at, text("Found it.", 4), tool("t3", 5)]])).toEqual([null, "go", "go", "go"]);
  expect(seen([[]], [at], [[...at, text("Done.", 4, { ends: true })]])).toEqual([null, "go", null]);
  // what it hands over later is no other end: whoever was further up as it ended has it as they left it
  const over = [...at, text("Done.", 5, { ends: true })], late = [...over, text("Its picture.", 6, { pictures: 1 })];
  expect(seen([at, work], [over, { follows: false }], [over], [late])).toEqual(["go", "go", "go", "go"]);
  // nobody knows whether it rests
  expect(seen([at, work], [done, { rests: true, isIdle: false }])).toEqual(["go", "go"]);
  // stopped or cut off, it stays as far as it got
  expect(seen([done.slice(0, -1), work], [[...done, stop]])).toEqual(["go", "go"]);
});

it("takes what waits in the agent's own queue for no part of what it is at", () => {
  const all = [user("first", 1), tool("t8", 2), tool("t9", 3), text("Fine.", 4), user("go", 5), tool("t1", 6)], own = rowsOf(all, [], { resting: false, thinking: false, queue: ["And this"], now: true });
  expect(told(fold(own, NONE, NONE))).toEqual(["first", "(t8 t9)", "Fine.", "= Fine.", "go", "t1", "queued:And this:0", "unread"]);
  expect(watched(own, null, { isAtWork: true, rests: false, isIdle: false, follows: true, looks: true }, (id) => own.findIndex((row) => isIn(row, id)))).toMatchObject({ from: "go", begin: "go", last: "t1" });
});

it("knows a turn at work by what comes in, and not only by what the PC says of it", () => {
  const work = { isAtWork: true }, one = [user("go", 1), text("I look.", 2, { update: true }), tool("t1", 3), text("Done.", 4)], next = [...one, user("And?", 5)], on = [...next, text("I look again.", 6, { update: true }), tool("t2", 7), text("Half.", 8, { update: true })];
  // its steps are there before the PC says that it works, or the other way round
  expect(seen([one], [next], [on], [on, work], [[...on, tool("t3", 9)], work])).toEqual([null, "And?", "And?", "And?", "And?"]);
  expect(seen([one], [one, work], [next, work], [on, work])).toEqual([null, null, "And?", "And?"]);
  // what the device kept says nothing of how it stands now
  expect(seen([on, { rests: false, looks: false }], [on, { ...work, looks: false }], [on, work])).toEqual([null, "And?", "And?"]);
  // what is told after the end is no work
  expect(seen([one], [[...one, entry("changed", 5, "files")]], [[...one, entry("changed", 5, "files"), note("by the way", 6)]])).toEqual([null, null, null]);
});

it("folds what ended while nobody looked, but for whoever had gone further up", () => {
  const work = { isAtWork: true }, at = [user("go", 1), tool("t1", 2), tool("t2", 3)], done = [...at, text("Done.", 5)], away = { looks: false };
  expect(seen([at, work], [at, { ...work, ...away }], [done, away], [done], [[...done, user("And?", 6), tool("t3", 7)]])).toEqual(["go", "go", null, null, "And?"]);
  // seen to its end, and left then
  expect(seen([at, work], [done], [done, away], [done])).toEqual(["go", null, null, null]);
  expect(seen([at, work], [done], [done, away], [[...done, user("And?", 6), tool("t3", 7), text("Yes.", 8)], away], [[...done, user("And?", 6), tool("t3", 7), text("Yes.", 8)]])).toEqual(["go", null, null, null, null]);
  // its answer was seen, and that this was the end was told only after they had gone
  expect(seen([at, work], [done, work], [done, away], [done])).toEqual(["go", "go", null, null]);
  expect(seen([at, work], [done, { ...away, follows: false }], [done, { follows: false }], [done])).toEqual(["go", "go", "go", "go"]);
  // what was seen is not in the record any more
  expect(seen([at, work], [[user("other", 1), tool("t9", 2), text("Yes.", 3)]])).toEqual(["go", null]);
});

it("keeps the turn before one that an agent began by itself, and finds what was seen when more of it comes", () => {
  const work = { isAtWork: true }, one = [user("go", 1), tool("t1", 2), tool("t2", 3), text("I wait.", 4, { ends: true })], two = [...one, tool("t3", 5_000), text("It passed.", 6_000, { ends: true })], three = [...two, tool("t4", 9_000), text("All did.", 9_500, { ends: true })];
  expect(seen([one.slice(0, 2), work], [one], [two], [three], [[...three, user("Fine.", 9_900)]])).toEqual(["go", null, null, null, "Fine."]);
  // folded as it was opened, it stays so
  expect(seen([one], [two], [three, work])).toEqual([null, null, "t4"]);
  // it began further up, and what is seen of it first is no beginning any more then
  expect(seen([one.slice(2, 3), work], [one.slice(1), work], [one, work], [two])).toEqual(["t2", "t1", "go", null]);
  expect(seen([one.slice(2, 3), work], [one.slice(1)], [one], [[...one, user("Fine.", 5)]])).toEqual(["t2", null, null, "Fine."]);
});

it("keeps closed what was over when it was opened, also where the agent goes on and nothing says that its turn had ended", () => {
  const work = { isAtWork: true }, one = [user("go", 1), tool("t1", 2), tool("t2", 3), text("I wait.", 4)], two = [...one, tool("t3", 5_000)], three = [...two, text("It passed.", 6_000)], four = [...three, tool("t4", 7_000), tool("t5", 8_000), text("All did.", 9_000)];
  expect(seen([one], [one, work], [two, work], [three], [four], [[...four, user("Fine.", 9_900)]])).toEqual([null, null, "t3", null, "t4", "Fine."]);
  expect(seen([one], [two], [three, work])).toEqual([null, "t3", "t3"]);
  // seen at work it is folded at its end, and only what comes then is whole
  expect(seen([one.slice(0, 2), work], [one], [two, work], [three])).toEqual(["go", null, "t3", null]);
  expect(seen([one.slice(0, 2), work], [one], [two, { ...work, looks: false }], [three, work])).toEqual(["go", null, "t3", "t3"]);
  // it was stopped in the midst of its steps, which are one stretch with the next ones
  expect(seen([one.slice(0, 3)], [[...one.slice(0, 3), tool("t9", 4)], work])).toEqual([null, "t1"]);
  // the rows as they stand: the line of what was over, and what came since
  const own = rows(two, { resting: false });
  expect(told([...fold(own.slice(0, 3), NONE, NONE), ...own.slice(3).map((row) => ({ row }))])).toEqual(["go", "(t1 t2)", "I wait.", "t3"]);
});

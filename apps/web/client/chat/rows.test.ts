import { expect, it } from "bun:test";
import type { Entry } from "../../../../packages/wire/v1.ts";
import type { Sent } from "../outbox.ts";
import type { ChatView } from "./reader.ts";
import { aboveOf, begunAt, found, hasEnded, isAbove, isBack, isDoneThere, isJoined, isMissing, MANY, printedBy, type Row, rowsOf, saidIn, shown, spent, steady } from "./rows.ts";

const entry = (id: string, at: number, more: object): Entry => ({ id, at, files: [], name: "Bash", summary: "", ok: true, detail: true, text: id, ...more }) as unknown as Entry;
type Time = number | null | [number | null, number];
/** How long each stretch of work took, and with the last one the whole turn where that took much longer. */
const times = (rows: readonly Row[]): Time[] => rows.flatMap((row): Time[] => row.kind !== "work" ? [] : row.turn === undefined ? [row.took] : [[row.took, row.turn]]);

it("counts a turn that another session began from there, and not one that a task spoke into", () => {
  const all = [
    entry("go", 1, { type: "user" }), entry("t1", 1_000, { type: "tool" }), entry("handed over", 14_000, { type: "text", update: true }), entry("task", 15_000, { type: "note", of: "task" }), entry("t2", 19_000, { type: "tool" }), entry("done", 21_000, { type: "text" }), entry("changed", 21_000, { type: "files" }),
    entry("session", 3_600_000, { type: "note", of: "session" }), entry("t3", 3_601_000, { type: "tool" }), entry("read", 3_605_000, { type: "text" }),
  ], rows = rowsOf(all, [], { resting: true, thinking: false });
  expect(times(rows)).toEqual([13_999, [6_000, 20_999], 5_000]);
  expect(rows.flatMap((row) => row.kind === "entry" && row.begins ? [row.id] : [])).toEqual(["session"]);
  expect([begunAt(all, true), begunAt(all.slice(0, 5), true), begunAt(all.slice(1, 5), false), begunAt(all.slice(3), false)]).toEqual([{ at: 3_600_000 }, { at: 1 }, null, { at: 3_600_000 }]);
});

it("begins a turn where an agent goes on after its answer, whatever woke it", () => {
  const all = [
    entry("go", 1, { type: "user" }), entry("t1", 1_000, { type: "tool" }), entry("I wait for it.", 4_000, { type: "text", ends: true }), entry("changed", 4_000, { type: "files" }), entry("recap", 300_000, { type: "note" }),
    entry("t2", 3_600_000, { type: "tool" }), entry("half", 3_610_000, { type: "text" }), entry("t3", 3_620_000, { type: "tool" }), entry("It passed.", 3_660_000, { type: "text", ends: true }),
    entry("One more.", 7_200_000, { type: "text", ends: true }),
  ], rows = rowsOf(all, [], { resting: true, thinking: false });
  expect(rows.flatMap((row): unknown[] => row.kind === "work" ? times([row]) : row.kind === "foot" ? [row.text] : [])).toEqual([3_999, "I wait for it.", 10_000, [50_000, 60_000], "half\n\nIt passed.", "One more."]);
  expect([begunAt(all.slice(0, 8), true), begunAt(all.slice(3, 8), false), begunAt(all, true)]).toEqual([{ at: 3_600_000 }, null, { at: 7_200_000 }]);
  // by its status it set to work a little before the first that is seen of it. One that is older tells nothing
  expect([begunAt(all.slice(0, 8), true, 3_590_000), begunAt(all.slice(0, 8), true, 2_000)]).toEqual([{ at: 3_590_000 }, { at: 3_600_000 }]);
});

it("takes several words that were said to an agent at work for one turn, and what a command answered for its end", () => {
  const all = [entry("go", 1_000, { type: "user" }), entry("t1", 2_000, { type: "tool" }), entry("and this", 3_000, { type: "user" }), entry("and that", 4_000, { type: "user" }), entry("t2", 5_000, { type: "tool" })];
  expect(begunAt(all, true)).toEqual({ at: 1_000 });
  expect(begunAt([entry("/model", 1_000, { type: "note", of: "output" }), entry("task", 9_000, { type: "note", of: "task" }), entry("t1", 9_500, { type: "tool" })], false)).toEqual({ at: 9_000 });
});

it("has the command that made a conversation shorter before the line that says so, and not what its program prints for its terminal", () => {
  const all = [entry("go", 1_000, { type: "user" }), entry("t1", 2_000, { type: "tool" }), entry("done", 3_000, { type: "text", ends: true }), entry("gist", 90_000, { type: "note", of: "summary" }), entry("short", 80_000, { type: "user", text: "/compact keep the names" }), entry("said", 90_001, { type: "note", of: "output", text: "Compacted (ctrl+o to see full summary)" })];
  const rows = (entries: Entry[]): string[][] => rowsOf(entries, [], { resting: true, thinking: false }).flatMap((row) => "of" in row ? [[row.id, row.of]] : []);
  expect(rows(all)).toEqual([["go", "go"], ["t1", "go"], ["done", "go"], ["foot:t1", "go"], ["short", "short"], ["gist", "short"]]);
  // what is said after it stays there, also the same command once more, and any other answer of a command is told
  for (const text of ["/compact", "/compactor"]) expect(rows([...all, entry("on", 91_000, { type: "user", text }), entry("no", 92_000, { type: "note", of: "output", text: "Not enough messages to compact." })]).map(([id]) => id).slice(-4)).toEqual(["short", "gist", "on", "no"]);
});

it("counts a turn from its beginning, also over what somebody said while the agent worked, and an answer has the time it came", () => {
  const rows = rowsOf([
    entry("go", 1, { type: "user" }), entry("t1", 1_000, { type: "tool" }), entry("also", 60_000, { type: "user" }), entry("t2", 61_000, { type: "tool" }), entry("half", 70_000, { type: "text", update: true }), entry("and", 71_000, { type: "user" }), entry("t3", 90_000, { type: "tool" }), entry("done", 100_000, { type: "text" }),
    entry("next", 200_000, { type: "user" }), entry("t4", 201_000, { type: "tool" }), entry("first", 202_000, { type: "text" }), entry("last", 210_000, { type: "text" }), entry("changed", 211_000, { type: "files" }),
  ], [], { resting: true, thinking: false });
  expect(times(rows)).toEqual([59_999, 10_000, [29_000, 99_999], [2_000, 10_000]]);
  expect(rows.flatMap((row) => row.kind === "foot" ? [[row.text, row.at]] : [])).toEqual([["done", 100_000], ["first\n\nlast", 210_000]]);
  // closed in the middle of its work, and taken up on the next day
  const cut = (more: object, at: number): unknown[] => times(rowsOf([entry("go", 1, { type: "user" }), entry("t1", 1_000, { type: "tool", ...more }), entry("on", at, { type: "user" }), entry("t2", at + 1_000, { type: "tool" }), entry("done", at + 9_000, { type: "text" })], [], { resting: true, thinking: false }));
  expect([cut({}, 86_400_000), cut({ ok: null }, 60_000), cut({}, 60_000)]).toEqual([[null, 9_000], [null, 9_000], [59_999, [9_000, 68_999]]]);
  // with its beginning further up nobody says how long it took
  const later = rowsOf([entry("t1", 1_000, { type: "tool" }), entry("also", 60_000, { type: "user" }), entry("t2", 61_000, { type: "tool" }), entry("done", 100_000, { type: "text" })], [], { resting: true, thinking: false, begun: false });
  expect(later.flatMap((row): unknown[] => row.kind === "work" ? times([row]) : row.kind === "foot" ? [row.text] : [])).toEqual([null, 40_000, "done"]);
});

it("ends a turn with the last thing the agent did, and takes what was said to it before it did anything for one turn", () => {
  const turns = (...entries: Entry[]) => {
    const rows = rowsOf(entries, [], { resting: true, thinking: false });
    return { took: times(rows), during: rows.flatMap((row) => row.kind === "entry" && row.during ? [row.id] : []), ids: rows.map(({ id }) => id) };
  };
  const go = entry("go", 1, { type: "user" }), work = (id: string, at: number, more: object = {}): Entry => entry(id, at, { type: "tool", ...more }), done = (id: string, at: number): Entry => entry(id, at, { type: "text" });
  // Claude Code sums up what was done while nobody looked, minutes after the answer. Others shorten a conversation at rest
  for (const of of [undefined, "summary"]) expect(turns(go, work("t1", 1_000), done("read", 300_001), entry("recap", 600_000, { type: "note", of }), entry("next", 720_000, { type: "user" }), work("t2", 730_000), done("mended", 900_000)))
    .toEqual({ took: [300_000, 180_000], during: [], ids: ["go", "t1", "read", "foot:t1", "recap", "next", "t2", "mended", "foot:t2"] });
  // two that waited came to it together, and with a command of the person's own what that printed
  expect(turns(go, work("t1", 1_000), entry("also", 240_000, { type: "user" }), entry("and", 240_001, { type: "user" }), entry("! ls", 240_002, { type: "user" }), entry("a b", 240_003, { type: "note", of: "output" }), entry("report", 240_004, { type: "note", of: "task" }), work("t2", 250_000), done("done", 600_001)))
    .toMatchObject({ took: [239_999, [359_997, 600_000]], during: ["also", "and", "! ls", "a b"] });
  // its program was closed in the middle of a step, after it had changed a file
  expect(turns(go, work("t1", 1_000), entry("changed", 1_000, { type: "files" }), work("t2", 20_001, { ok: null }), entry("on", 320_000, { type: "user" }), work("t3", 321_000), done("done", 380_000))).toMatchObject({ took: [null, null, 60_000], during: [] });
  // of a call nobody knows when it was over, but where something came after it
  expect(turns(go, work("t1", 1_000), work("t2", 20_001))).toMatchObject({ took: [null] });
});

it("does not count what a person was asked for as time that the agent worked", () => {
  const go = entry("go", 1_000, { type: "user" }), asks = entry("ask", 5_000, { type: "tool", name: "AskUserQuestion" }), on = [entry("t2", 605_000, { type: "tool" }), entry("done", 611_000, { type: "text" })];
  const all = [go, entry("t1", 2_000, { type: "tool" }), asks, ...on], turn = { resting: true, thinking: false };
  expect(times(rowsOf(all, [], turn))).toEqual([10_000]);
  expect([begunAt(all, true), begunAt(all.slice(0, 3), true)]).toEqual([{ at: 601_000 }, { at: 1_000 }]);
  // its clock goes on from the answer, and not from the first that it does then
  expect([begunAt(all.slice(0, 3), true, 600_000), begunAt(all, true, 600_000)]).toEqual([{ at: 596_000 }, { at: 596_000 }]);
  // so does what waits for a yes to a plan, whatever the agent, and also where it called something else in the same moment
  for (const name of ["ask", "clarify", "ExitPlanMode"]) expect(times(rowsOf([...all.slice(0, 2), { ...asks, name } as Entry, entry("beside", 5_000, { type: "tool" }), ...on], [], turn))).toEqual([10_000]);
  // answered from here, where that stands between the two
  const answer = { request: "a", made: 604_000, settled: 604_500, state: "delivered", what: { kind: "answer", question: { id: "q", asked: 5_100, prose: true } } } as unknown as Sent;
  expect(rowsOf(all, [answer], turn).map(({ id }) => id)).toEqual(["go", "t1", "a", "t2", "done", "foot:t1"]);
  expect(times(rowsOf(all, [answer], turn))).toEqual([4_100, 6_000]);
  // somebody said something else instead, and with that another turn began
  expect(times(rowsOf([go, { ...asks, ok: null } as Entry, entry("no", 605_000, { type: "user" }), ...on.map((one) => ({ ...one, at: one.at! + 5_000 }))], [], turn))).toEqual([4_000, 11_000]);
});

it("does not take the time until a call was allowed for the time that it ran", () => {
  const yes = { request: "yes", made: 9_000, settled: 9_200, state: "delivered", what: { kind: "answer", question: { id: "q", asked: 4_000 } } } as unknown as Sent, turn = { resting: true, thinking: false };
  const all = (...more: Entry[]): Entry[] => [entry("go", 1_000, { type: "user" }), entry("t1", 3_000, { type: "tool" }), ...more, entry("done", 620_000, { type: "text" })];
  expect(times(rowsOf(all(), [yes], turn))).toEqual([[null, 619_000]]);
  expect(times(rowsOf(all(entry("t2", 610_000, { type: "tool" })), [yes], turn))).toEqual([null, [10_000, 619_000]]);
});

it("says of a stretch how long it took once what follows it is there, and not from what is still being written", () => {
  const all = [entry("go", 1_000, { type: "user" }), entry("t1", 2_000, { type: "tool" })], turn = { resting: false, thinking: false };
  expect([all, [...all, entry("writing", Infinity, { type: "text" })], [...all, entry("half", 9_000, { type: "text" })]].map((entries) => times(rowsOf(entries, [], turn)))).toEqual([[null], [null], [8_000]]);
  // thoughts that nobody wants to see take their time as well
  expect(times(rowsOf([all[0]!, entry("thought", 7_000, { type: "thinking" }), entry("t1", 8_000, { type: "tool" }), entry("half", 9_000, { type: "text" })], [], turn))).toEqual([8_000]);
});

it("does not sum up a turn whose beginning is not here", () => {
  const sums = (begun: boolean): (string | number | null)[] => rowsOf([entry("t1", 1_000, { type: "tool" }), entry("half", 5_000, { type: "text" }), entry("next", 9_000, { type: "user" }), entry("whole", 11_000, { type: "text" })], [], { resting: true, thinking: false, begun }).flatMap((row): (string | number | null)[] => row.kind === "foot" ? [row.text] : row.kind === "work" ? [row.took] : []);
  expect(sums(false)).toEqual([null, "whole"]);
  expect(sums(true)).toEqual([4_000, "half", "whole"]);
});

const viewOf = (entries: Entry[], more: Partial<ChatView> = {}): ChatView => ({ from: "record", conversation: "a", entries, before: null, after: null, ...more }) as ChatView;

it("shows what was sent until the record has it, and not where another conversation has it", () => {
  const sent = (request: string, conversation: string, after: string, state = "delivered"): Sent => ({ request, state, made: 1, settled: Date.now(), what: { kind: "message", text: "Go on", files: [], conversation, after } }) as unknown as Sent;
  const all = [sent("old", "a", "a9"), sent("new", "b", "b1")], here = [entry("b1", 1, { type: "text" })];
  const left = (sent: Sent[], entries: Entry[]): string[] => shown(sent, viewOf(entries, { conversation: "b" }), false).map(({ request }) => request);
  expect(left(all, here)).toEqual(["new"]);
  expect(left(all, [...here, entry("b2", 2, { type: "user", text: "Go on" })])).toEqual([]);
  // twice the same words are two messages, and one that was refused is told wherever it is
  expect(left([...all, sent("again", "b", "b1")], [...here, entry("b2", 2, { type: "user", text: "Go on" })])).toEqual(["again"]);
  expect(left([sent("no", "a", "a9", "refused")], here)).toEqual(["no"]);
  // an expired message that never left is not matched to later identical words, while an unsure one still can be
  const expired = (request: string, unsure?: boolean): Sent => ({ request, address: "", pane: "p", made: 1, settled: 2, state: "expired", ...unsure && { unsure }, what: { kind: "message", text: "Go on", files: [], conversation: null, after: null } });
  expect(found([expired("not-sent"), expired("maybe-sent", true)], viewOf([...here, entry("b2", 2, { type: "user", text: "Go on" })], { conversation: "b" }))).toEqual(new Map([["maybe-sent", "b b2"]]));
});

it("shows no word of a conversation that /clear has emptied, and one that nobody has answered yet stays", () => {
  const said = (request: string, text: string, after: string | null): Sent => ({ request, address: "", pane: "p", made: 1, settled: 1, state: "delivered", what: { kind: "message", text, files: [], conversation: after, after } }) as Sent;
  const first = said("1", "count the bolts", null), clear = said("2", "/clear", "answer"), next = said("3", "count the nuts", null);
  const left = (...sent: Sent[]): string[] => shown(sent, viewOf([], { conversation: null }), true, 2).map(({ request }) => request);
  expect(left(first)).toEqual(["1"]);
  expect(left(first, clear)).toEqual([]);
  expect(left(first, clear, next)).toEqual(["3"]);
  // the empty one has another name by now, and the agent is at work
  expect(shown([first, clear, { ...next, what: { ...next.what, conversation: "b" } } as Sent], viewOf([], { conversation: "c" }), false, 2).map(({ request }) => request)).toEqual(["1", "3"]);
  // said while the agent was still starting, and its screen stood there
  expect(left(said("4", "count the bolts", "terminal"))).toEqual(["4"]);
});

const sent = (request: string, text: string, after: string | null, more: Partial<Sent> = {}, conversation: string | null = "a"): Sent => ({ request, address: "", pane: "p", made: 100, settled: 100, state: "delivered", what: { kind: "message", text, files: [], conversation, after }, ...more });
const photo = { name: "a.png", path: "/up/a.png", file: new File([], "a.png", { type: "image/png" }) };
const said = (id: string, text: string, at = 90): Entry => entry(id, at, { type: "user", text }), one = entry("one", 90, { type: "text" });
/** Which of them the chat still shows, while the agent works. */
const left = (items: Sent[], entries: Entry[], more: Partial<ChatView> = {}, now = 101): string[] => shown(items, viewOf(entries, more), false, now).map(({ request }) => request);

it("says at the last of the messages that wait for the agent how many they are, and of those on their way which goes after another", () => {
  // what an agent carries out at once does not wait
  const all = [sent("0", "/status", "one"), sent("1", "Fix it", "one"), sent("2", "And this", "one", { settled: 200 }), sent("3", "/config", "one", { opened: true }), sent("4", "And that", "one", { state: "refused" })];
  const told = (waits: number | null, items = all, back?: ReadonlySet<string>): object[] => rowsOf([one], items, { thinking: false, resting: false, waits, ...back && { back } }).flatMap((row) => row.kind === "sent" && row.waits ? [{ [row.id]: row.waits }] : []);
  expect(told(0)).toEqual([{ 2: { n: 2, since: 100 } }]);
  // the first is what it is at
  expect(told(1)).toEqual([{ 2: { n: 1, since: 200 } }]);
  expect(told(1, all.slice(0, 2))).toEqual([]);
  expect(told(null)).toEqual([]);
  // nor does one that somebody took back
  expect(told(0, all, new Set(["1"]))).toEqual([{ 2: { n: 1, since: 200 } }]);
  const going = [sent("5", "One", "one", { state: "sending", made: 300 }), sent("6", "Two", "one", { state: "sending", made: 400 })];
  // each of these can be taken back by itself, and all but the first wait for the one before
  expect(told(0, [...all, ...going])).toEqual([{ 2: { n: 2, since: 100 } }]);
  expect(rowsOf([one], [...all, ...going], { thinking: false, resting: false }).flatMap((row) => row.kind === "sent" && row.behind ? [row.id] : [])).toEqual(["6"]);
  // an older one that the store told of late
  expect(rowsOf([one], [going[0]!, { ...going[1]!, turn: true }], { thinking: false, resting: false }).flatMap((row) => row.kind === "sent" && row.behind ? [row.id] : [])).toEqual(["5"]);
});

it("marks what waits in the agent's own queue by its record, with what was sent from elsewhere in its place there, and says once how many they are", () => {
  const told = (queue: string[], items: Sent[], now: boolean | null = null, entries: Entry[] = [one], view = viewOf(entries, { queue })): unknown[] => rowsOf(entries, shown(items, view, false), { thinking: false, resting: false, waits: 0, queue, has: found(items, view), now }).slice(entries.length).map((row) => {
    if (row.kind === "sent") return [row.id, row.unread ? "waits" : "", row.sent.state, ...row.waits ? [row.waits.n] : []];
    return row.kind === "queued" ? [row.id, "waits", row.entry.text] : row.kind === "entry" ? [row.id, "", row.entry.type === "user" && row.entry.text] : row;
  });
  const all = [sent("no", "First", "one", { state: "refused" }), sent("1", "Fix  it", "one", { settled: 200 }), sent("2", "And this", "one", { state: "unclear", settled: 300 }), sent("read", "And that", "one", { settled: 350 }), sent("3", "Fix it", "one", { state: "sending", made: 400 })];
  expect(told(["Fix it", "From the PC", "And this"], all, true)).toEqual([
    ["no", "", "refused"], ["1", "waits", "delivered"], ["queued:From the PC:0", "waits", "From the PC"], ["2", "waits", "delivered"], { kind: "unread", id: "unread", n: 3, since: 200, now: true }, ["read", "", "delivered"], ["3", "", "sending"],
  ]);
  const waiting = (queue: string[], items: Sent[], entries?: Entry[]): unknown[] => told(queue, items, null, entries).flatMap((row) => (row as unknown[])[1] === "waits" ? [(row as unknown[])[0]] : []);
  // it is there, though nobody has heard yet that it arrived; and in an order that is another than here
  expect([waiting(["Fix it", "Fix it"], all), waiting(["And this", "Fix it"], all)]).toEqual([["1", "3"], ["1", "2"]]);
  // the one that surely went is it, and neither one that was written in another conversation, whose files are still on their way, or that is read already
  const message = { kind: "message" as const, text: "Fix it", files: [], conversation: "a", after: "one" }, { path: _, ...coming } = photo;
  expect(waiting(["Fix it"], [sent("lost", "Fix it", "one", { state: "unclear" }), sent("went", "Fix it", "one", { made: 500 })])).toEqual(["went"]);
  expect(waiting(["Fix it"], [sent("before", "Fix it", "one", { what: { ...message, conversation: "b" } }), sent("goes", "", "one", { state: "sending", what: { ...message, text: "", files: [coming] } })])).toEqual(["queued:Fix it:0"]);
  expect(waiting(["Fix it"], [sent("read", "Fix it", "one"), sent("waits", "Fix it", "one")], [one, { type: "user", id: "two", at: 300, text: "Fix it", files: [] }])).toEqual(["waits"]);
  // the first of two alike is read
  expect(told(["Fix it"], [sent("read", "Fix it", "one"), sent("waits", "Fix it", "one")], null, [one, said("two", "Fix it")])).toEqual([["two", "", "Fix it"], ["waits", "waits", "delivered"]]);
  // Claude has pictures by their number, and a command for the shell without its sign. Words that only begin alike are another's
  const look = (id: string, text: string, files = [photo]): Sent => sent(id, text, "one", { what: { ...message, text, files } });
  expect(waiting(["[Image #1]", "Look [Image #2] [Image #3]", "ls", "See /up/a.png"], [look("p", ""), look("two", "Look", [photo, photo]), sent("shell", "! ls", "one"), look("path", "See")])).toEqual(["p", "two", "shell", "path"]);
  // of pictures alone the path tells which one it is
  expect(told([], [look("mine", "[Image #1]")], null, [one, said("two", "[Image #1]\nImage 1: /up/another.png")])).toEqual([["two", "", "[Image #1]\nImage 1: /up/another.png"], ["mine", "", "delivered", 1]]);
  expect(told([], [look("mine", "[Image #1]")], null, [one, said("two", "[Image #1]\nImage 1: /up/a.png")])).toEqual([["two", "", "[Image #1]\nImage 1: /up/a.png"]]);
  expect(told([], [look("mine", "[Image #1]")], null, [one, { ...said("two", "[Image #1]\nImage 1: /up/.ovis/0a1b2c3d-another.png"), pictures: 1 } as Entry]).at(-1)).toEqual(["mine", "", "delivered", 1]);
  expect(told([], [look("mine", "Look [Image #1]")], null, [one, said("two", "Look [Image #1]\nImage 1: /up/.ovis/0a1b2c3d-another.png")]).at(-1)).toEqual(["mine", "", "delivered", 1]);
  // without a picture they are words as any others
  expect(told([], [look("mine", "[Image #1]", [])], null, [one, said("two", "[Image #1]")])).toEqual([["two", "", "[Image #1]"]]);
  expect(told([], [look("mine", "[Image #1]", [])], null, [one, { ...said("two", "[Image #1]"), pictures: 1 } as Entry]).at(-1)).toEqual(["mine", "", "delivered", 1]);
  // one's own labels stand there beside those, and are none of them
  expect(waiting(["Look [Image #1] Image 1: [Image #3]"], [look("own", "Look [Image #1]")])).toEqual(["own"]);
  expect(waiting(["Look [Image #1] at that"], [look("own", "Look [Image #1]")])).toEqual(["queued:Look [Image #1] at that:0"]);
  expect(told(["Look at the log"], [look("p", "Look")])).toEqual([["queued:Look at the log:0", "waits", "Look at the log"], ["p", "", "delivered"]]);
  // what waits is all here, wherever a message was written
  expect(waiting(["Fix it", "And this"], [sent("above", "Fix it", "gone"), sent("before", "And this", null, { state: "unclear" }, null)])).toEqual(["above", "before"]);
  // from elsewhere alone: it may wait since long. Each stays the same one when another before it is read, and nothing is said of them while nobody knows
  expect(told(["Same", "Same", "Other"], [], false)).toEqual([["queued:Same:0", "waits", "Same"], ["queued:Same:1", "waits", "Same"], ["queued:Other:0", "waits", "Other"], { kind: "unread", id: "unread", n: 3, since: 0, now: false }]);
});

it("keeps a message in sight until the record has it, and never brings one back from before what is here", () => {
  // it works on, and may come to it yet
  expect(left([sent("1", "Fix it", "one")], [one])).toEqual(["1"]);
  expect(left([sent("1", "Fix it", "one")], [one, said("two", "Fix it")])).toEqual([]);
  // the record had it, and it was taken back there or is no longer in sight
  expect(left([sent("1", "Fix it", "one", { entry: "a two" })], [one])).toEqual([]);
  // where it was written stands further up: what is there tells more, unless all of it is older. Right after it went that may still be on its way
  const above = sent("1", "Fix it", "zero"), more = { before: "9" };
  expect([left([above], [one], more), isAbove(above, viewOf([one], more), 101)]).toEqual([["1"], false]);
  // not of one that waited for its PC while more than a page was written
  expect([left([{ ...above, made: 80 }], [one], more), isAbove({ ...above, made: 80 }, viewOf([one], more), 101)]).toEqual([[], true]);
  expect([left([above], [one], more, 30_000), isAbove(above, viewOf([one], more)), isAbove(above, viewOf([one])), isAbove({ ...above, made: 3_600_000 }, viewOf([one], more))]).toEqual([[], true, false, false]);
  expect(left([{ ...above, state: "unclear" }], [one, said("two", "Fix it")], more)).toEqual(["1"]);
  // the first of all goes by its time, where nobody knows in which conversation it was said
  expect(left([sent("1", "Fix it", null, { made: 80 }, null), sent("2", "Fix it", null, {}, null), sent("3", "Fix it", "terminal", {}, null)], [one])).toEqual(["2", "3"]);
  // a program whose record is not found shows itself what was said to it
  const screen = [entry("terminal", 0, { type: "text", at: null })];
  expect([101, 30_000].map((now) => left([sent("1", "Fix it", "zero"), sent("2", "And this", "zero", { state: "unclear" })], screen, { from: "screen", conversation: null }, now))).toEqual([["1", "2"], ["2"]]);
});

it("takes no entry for two messages, and none for one that was written elsewhere", () => {
  const twice = [one, said("two", "Go on")];
  expect(found([sent("1", "Go on", "one", { state: "unclear", noEnter: true })], viewOf(twice)).size).toBe(0);
  expect([...found([sent("1", "Go on", "one"), sent("2", "Go on", "one")], viewOf(twice))]).toEqual([["1", "a two"]]);
  // one from further up, one that may not have arrived and one of another conversation leave it to the one that was said here
  for (const other of [sent("1", "Go on", "zero"), sent("1", "Go on", "one", { state: "unclear" }), sent("1", "Go on", "one", {}, "b")]) {
    for (const state of ["delivered", "sending"] as const) expect([...found([other, sent("2", "Go on", "one", { state })], viewOf(twice, { before: "9" }))]).toEqual([["2", "a two"]]);
  }
  // written before the chat was there: not what was said long before, and the later of two has the later entry
  expect([...found([sent("1", "Go on", null, { made: 3_600_000, state: "unclear" })], viewOf(twice))]).toEqual([]);
  expect([...found([sent("1", "Go on", null, { made: 80 }), sent("2", "Go on", null)], viewOf(twice))]).toEqual([["2", "a two"]]);
  // two conversations begin alike: `two` was another message there
  expect(left([sent("1", "Fix A", "one", { entry: "b two" }, "b"), sent("2", "Fix B", "one")], [one, said("two", "Fix B")])).toEqual([]);
  // somebody went back at the terminal so the entry it was sent after is gone: match the new entry, never an earlier one
  const e1 = said("e1", "Go on", 50), e2 = entry("e2", 60, { type: "text" }), e4 = said("e4", "Go on", 105), e5 = entry("e5", 110, { type: "text" });
  const afterRewind = sent("r1", "Go on", "e3", { made: 100, settled: 100 });
  const gone = new Map<string, string | null>([["e3", "e2"]]);
  expect([...found([afterRewind], viewOf([e1, e2], { before: "e0", after: "e2", gone }))]).toEqual([]);
  expect([...found([afterRewind], viewOf([e1, e2, e4, e5], { before: "e0", after: "e5", gone }))]).toEqual([["r1", "a e4"]]);
  expect(left([afterRewind], [e1, e2, e4, e5], { before: "e0", after: "e5", gone }, 106)).toEqual([]);
  // rewound all the way to the beginning: gone maps the taken-back entry to null
  expect([...found([sent("r2", "Start over", "e3")], viewOf([said("e4", "Start over", 105)], { after: "e4", gone: new Map([["e3", null]]) }))]).toEqual([["r2", "a e4"]]);
  // with `after` missing and not in `gone`, a wholly loaded chat must never tie a new message to an earlier one with the same words
  const earlier = said("e1", "continue", 100_000), reply = entry("e2", 105_000, { type: "text" });
  const newer = sent("r3", "continue", "taken", { made: 280_000, settled: 280_000 });
  expect([...found([newer], viewOf([earlier, reply], { after: "e2" }))]).toEqual([]);
  // when `gone` records the rewind, the older "continue" still does not match and a lost one is told missing
  const rewoundView = viewOf([earlier, reply], { after: "e2", gone: new Map([["taken", "e2"]]) });
  expect([...found([newer], rewoundView)]).toEqual([]);
  expect(isMissing(newer, rewoundView, [newer], found([newer], rewoundView))).toBe(true);
});

it("is done with a command that no record has once the agent rests, or comes to what was sent after it", () => {
  const command = sent("1", "/compact", "one"), next = sent("2", "Go on", "one"), done = (items: Sent[], resting: boolean, now: number, entries = [one]): string[] => [...spent(items, viewOf(entries), resting, now)];
  expect([done([command], false, 60_000), done([command], true, 101), done([command], true, 60_000)]).toEqual([[], [], ["1"]]);
  expect([done([command, next], false, 101), done([command, next], false, 101, [one, said("two", "Go on")])]).toEqual([[], ["1"]]);
  // of words it is not known yet that they are lost
  expect(done([sent("1", "And this", "one"), next], false, 101, [one, said("two", "Go on")])).toEqual([]);
  // Claude writes "! ls" for it
  expect([...found([sent("1", "!ls", "one")], viewOf([one, said("two", "! ls")]))]).toEqual([["1", "a two"]]);
});

it("calls a message missing only where the record goes on without it, and keeps it until that is told", () => {
  const gone = sent("1", "Fix it", "one"), next = sent("2", "And this", "one", { entry: "a two" }), three = entry("three", 95, { type: "text" });
  const missing = (item: Sent, entries: Entry[], more: Partial<ChatView> = {}): boolean => isMissing(item, viewOf(entries, more), [item, next], found([item, next], viewOf(entries, more)));
  const file = (item: Sent): Sent => ({ ...item, what: { ...item.what, files: [{ name: "a.png", file: new Blob() }] } }) as Sent;
  expect([missing(gone, [one]), missing(gone, [one, said("two", "And this"), three]), missing(sent("3", "/etc/hosts is empty", "one"), [one]), missing(sent("3", "네", "one"), [one])]).toEqual([true, true, true, true]);
  // it is there, or may be: in other words, joined to another, further up, in another conversation, or where no record is found
  expect(missing(gone, [one, said("two", "Fix it")])).toBe(false);
  expect(missing(gone, [one, said("four", "Fix it, as they write it")])).toBe(false);
  expect(missing(gone, [one, said("two", "And this /shop/a.png Fix it")])).toBe(false);
  expect([missing(gone, [three]), missing(sent("3", "Fix it", null), [one], { before: "9" }), missing(gone, [one], { conversation: "b" }), missing(gone, [one], { from: "screen" })]).toEqual([false, false, false, false]);
  // it waits by the record, or was read already
  expect([missing(gone, [one], { queue: ["Fix it"] }), missing(gone, [one], { queue: ["And that"] })]).toEqual([false, true]);
  // the first one of all: a conversation without a word may be the next one, but not under the same name, nor for a page that has looked on since
  expect([missing(sent("3", "Fix it", null, {}, null), [], { conversation: null }), missing(sent("3", "Fix it", null), []), missing(sent("3", "Fix it", null, {}, null), [], { conversation: null, since: 99 }), missing(sent("3", "Fix it", null, {}, null), [], { conversation: null, since: 100 })]).toEqual([false, true, true, false]);
  // what is left of one that was made shorter may not have its beginning
  expect(missing(sent("3", "Fix it", null), [entry("s", 95, { type: "note", of: "summary" })])).toBe(false);
  // what the other one has in it is that one's
  expect([missing(sent("3", "And", "one"), [one, said("two", "And this")]), missing(file(sent("3", "", "one")), [one, said("two", "And this")])]).toEqual([true, true]);
  // of two alike only the first one came; and one that was told missing may come after all
  expect(missing(sent("3", "And this", "one"), [one, said("two", "And this")])).toBe(true);
  expect([...found([{ ...gone, state: "missing" }], viewOf([one, said("five", "Fix it")]))]).toEqual([["1", "a five"]]);
  // it was there, and somebody took it back
  expect(missing({ ...gone, entry: "a two" }, [one])).toBe(false);
  // what leaves nothing there
  for (const text of ["/compact", "/skill:x now", "!ls", "$ 1 + 1", "$$ 2", "<skill name", ".", "c "]) expect([text, missing(sent("3", text, "one"), [one])]).toEqual([text, false]);
  const later = 60_000, done = (item: Sent, entries = [one]): number => spent([item], viewOf(entries), true, later).size;
  expect([done(gone), done(sent("3", "/compact", "one")), done(sent("3", "Fix it", "zero"))]).toEqual([0, 1, 1]);
  // older entries tell, but not for a command, and only so many
  const above = (text: string, entries = [one]): number => spent([sent("3", text, "zero")], viewOf(entries, { before: "9" }), true, later).size;
  expect([above("Fix it"), above("/compact"), above("Fix it", Array.from({ length: MANY }, (_, i) => entry(`e${i}`, 90, { type: "text" })))]).toEqual([0, 1, 1]);
  expect(isAbove({ ...gone, state: "missing" }, viewOf([three], { before: "9" }))).toBe(true);
  expect(shown([gone, { ...gone, request: "3", state: "missing" }], viewOf([one]), true, later).map(({ request }) => request)).toEqual(["1", "3"]);
});

it("tells of the first message of a conversation where the terminal's text stands for a record only what that surely shows, in whatever frame", () => {
  const words = "Look into the refunds of last week", said = "Agent 1.0\n│ > Look into the    │\n│   refunds of last  │\n│   week             │\nError: limit", first = sent("1", words, null, {}, null), long = `Fix these\n${"one more\n".repeat(11)}and tell me`;
  const at = (text: string, more: Partial<ChatView> = {}): ChatView => viewOf([entry("terminal", 0, { type: "text", at: null, text })], { from: "screen", why: "none", conversation: null, since: 0, ...more });
  const past = (item: Sent, now: number, view = at(said)): boolean => isDoneThere(item, view, spent([item], view, true, now), now), ids = (items: Sent[], view: ChatView): string[] => shown(items, view, true, 60_000).map(({ request }) => request);
  /** It is there, nobody has it, or nobody can tell: then it stays, and nothing is said of it. */
  const told = (text: string, screen: string, more: Partial<ChatView> = {}, item = sent("1", text, null, {}, null)): string => isMissing(item, at(screen, more), [item], new Map()) ? "missing" : past(item, 60_000, at(screen, more)) ? "there" : ids([item], at(screen, more)).length > 0 ? "stays" : "gone";
  expect([told(words, "Agent 1.0\nError: limit"), told(words, said), told(words, `❯ ${words}      2:39 AM\n\n  Understood`), told(words, "┃ Look into the refunds of last 12:45\n┃ week"), told(words, "> Look into the refunds of last month"), told(words, `You: ${words}`)]).toEqual(["missing", "there", "there", "there", "stays", "stays"]);
  expect([told("Hi\nplease look into it", "● Hi (+1 lines)"), told("Fix this:\n```ts\nlet a\n```\nand b", "❯ Fix this:\n\n  let a\n\n  and b"), told("Fix this:\n```ts\nlet a\n```\nand b", "❯ Fix this:\n  ```ts\n  let a\n  ```\n  and b")]).toEqual(["stays", "there", "there"]);
  // a few letters may be those of other words, and signs without a letter those of anything
  expect(["Cargo on its way", "Press Enter to go on", "> go on", "┃ go on     12:45", "❯ go\n❯ on"].map((screen) => told("go on", screen))).toEqual(["missing", "stays", "there", "there", "stays"]);
  expect([told("?", "Agent 1.0\nError: limit"), told("?", "? for shortcuts"), told("?", "❯ ?\n\n? for shortcuts"), told("???", "● ?\n● ??"), told("👍", "Agent 1.0"), told("👍", "┃  👍   ┃")]).toEqual(["stays", "stays", "there", "stays", "stays", "there"]);
  expect([told("ls  a | wc\n\n| b |", "❯ ls  a | wc\n\n  | b |"), told("", "Agent 1.0", {}, { ...sent("1", "", null, {}, null), what: { kind: "message", text: "", files: [{ name: "a.png" }], conversation: null, after: null } } as unknown as Sent)]).toEqual(["there", "stays"]);
  // a mark for something pasted is one for what is as long
  expect(["Agent 1.0", "> [Pasted text #1 +12 lines]", "> [Pasted Text: 13 lines]", "> [Pasted text #1 +31 lines]", `> [Pasted Content ${long.length} chars]`].map((screen) => told(long, screen))).toEqual(["missing", "there", "there", "stays", "there"]);
  expect([told(words, "> [Pasted text #1 +12 lines]"), told(words, "> [Pasted text #1 +1 lines]")]).toEqual(["missing", "missing"]);
  // a program may show only how it begins. And a command leaves nothing
  const whole = `${words} and tell me of each of them, by the day on which it came`;
  expect([told(whole, `❯ ${words} and\n  tell me of each of them …\n\nI look.`), told("/model", "Agent 1.0")]).toEqual(["there", "there"]);
  // a page that came later knows nothing of what was there, but whose conversation it is if that has a name. A program that keeps no record, or one of another PC, has none that goes on without it
  const named = sent("1", words, null);
  expect([told(words, "Agent 1.0", { since: 60_000 }), told(words, "Agent 1.0", { since: 60_000, conversation: "a" }, named), told(words, "Agent 1.0", { conversation: "a" }, named), told(words, "Agent 1.0", { why: "agent" }), told(words, "Agent 1.0", { why: "elsewhere" })]).toEqual(["there", "stays", "missing", "there", "there"]);
  // it was there, and an answer took its place. Then an empty record is that of the next one, unless it has the same name; and one with words goes on without it
  for (const [item, conversation] of [[{ ...first, shown: true }, null], [{ ...named, shown: true }, "a"]] as [Sent, string | null][]) {
    expect([ids([item], at("Agent 1.0", { conversation })), isMissing(item, at("Agent 1.0", { conversation }), [item], new Map())]).toEqual([[], false]);
    const view = viewOf([], { conversation, since: conversation === null ? 60_000 : 0 });
    expect([ids([item], view).length, isMissing(item, view, [item], new Map()), spent([item], view, true, 60_000).size]).toEqual(conversation === null ? [0, false, 1] : [1, false, 0]);
    expect(isMissing(item, viewOf([one], { since: 0, after: "1" }), [item], new Map())).toBe(true);
  }
  // not right after it went: that is the line in which it was written
  expect([past(first, 1_000), past(first, 5_000), isDoneThere(first, viewOf([entry("a", 0, { type: "text", text: said })]), new Set(), 5_000)]).toEqual([false, true, false]);
  // one that was called missing before that, but not one of a conversation whose record is only out of reach for a moment, nor one that is held here
  const lost = { ...first, state: "missing" as const };
  expect([past(lost, 1_000), ids([lost], at(said)), ids([lost], at("Agent 1.0")), past(saidIn(lost, viewOf([one])), 60_000), past(saidIn(lost, viewOf([])), 60_000)]).toEqual([true, [], ["1"], false, true]);
  expect([past(sent("1", words, "one"), 60_000), past({ ...first, state: "expired", waits: "now" }, 60_000)]).toEqual([false, false]);
});

it("knows what waited by the record and was taken back, and forgets that only once all its lines were said with something else", () => {
  const it = sent("1", "Fix it", "one"), back = (item: Sent, entries: Entry[], more: Partial<ChatView> = {}): boolean => isBack(item, viewOf(entries, more), found([item], viewOf(entries, more)));
  expect([back(it, [one]), back(sent("1", "Fix it", null, {}, null), [one]), back(it, [one], { queue: ["And that"] })]).toEqual([true, true, true]);
  expect([back(it, [one], { queue: ["Fix it"] }), back(it, [one, said("two", "Fix it")]), back(it, [one], { conversation: "b" }), back(it, [one], { from: "screen" }), back({ ...it, state: "missing" }, [one])]).toEqual([false, false, false, false, false]);
  // read long ago, further up than what is here; and a command, which the record has once it is done, or never
  expect([back(sent("1", "Fix it", "far up"), [one]), back(sent("1", "Fix it", null, { made: 0 }, null), [one]), back(sent("1", "/compact", "one"), [one])]).toEqual([false, false, false]);
  const joined = (item: Sent, entries: Entry[], queue?: string[], items = [item], view = viewOf(entries, { queue })): boolean => isJoined(item, view, items, found(items, view));
  expect([joined(it, [one, said("two", "And more\nFix  it")]), joined(it, [one], ["Fix it\nAnd more"]), joined(sent("1", "Fix it", null, {}, null), [one, said("two", "Fix it\nAnd more")])]).toEqual([true, true, true]);
  // in other words, before it was written, or in what was sent from here as it stands there
  expect([joined(it, [one, said("two", "Fix it all")]), joined(it, [one, said("two", "Please\nfix it")]), joined(it, [said("two", "Fix it\nAnd more"), one])]).toEqual([false, false, false]);
  const other = sent("0", "Fix it\nAnd more", "one");
  expect([joined(it, [one, said("two", "Fix it\nAnd more")], undefined, [other, it]), joined(it, [one], ["Fix it\nAnd more"], [other, it])]).toEqual([false, false]);
  // files are more than the words beside them
  const look = sent("1", "Look", "one", { what: { kind: "message", text: "Look", files: [photo], conversation: "a", after: "one" } });
  expect(joined(look, [one, { ...said("two", "Go on"), text: "So\nLook" } as Entry])).toBe(false);
  const kept = (item: Sent, entries: Entry[], more: Partial<ChatView> = {}, rested = false): string[] => [...spent([{ ...item, state: "missing" }], viewOf(entries, more), rested, 60_000)];
  expect([kept(it, [one]), kept(it, [one, said("two", "Fix it\nAnd more")]), kept(it, [one, said("two", "Fix it all")], {}, true), kept(look, [one, said("two", "So\nLook")], {}, true)]).toEqual([[], ["1"], [], []]);
  // one that waits is not over, neither at rest nor where a later one was read; nor does it go up as one that went wrong
  const shell = sent("2", "! ls", "one"), next = sent("3", "Go on", "one", { made: 300, entry: "a two" }), view = viewOf([one, said("two", "Go on")], { queue: ["ls", "Fix it"] });
  expect([...spent([it, shell, next], view, true, 60_000)]).toEqual([]);
  expect([...aboveOf([{ ...it, state: "unclear" }, next], view, found([{ ...it, state: "unclear" }, next], view))]).toEqual([]);
  expect(shown([it, shell, next], view, true, 60_000).map(({ request }) => request)).toEqual(["1", "2"]);
});

it("keeps what an agent was started with until its record has it, and calls it missing only where that began without it", () => {
  const later = 60_000, first = sent("1", "Fix the login", null, { what: { kind: "message", text: "Fix the login", files: [], conversation: null, after: null, begun: true } });
  const what = (entries: Entry[], more: Partial<ChatView> = {}, item = first) => { const view = viewOf(entries, more); return [isMissing(item, view, [item], found([item], view)), spent([item], view, true, later).size]; };
  // it asks something first, or has ended
  expect([what([]), what([entry("s", 90, { type: "text", text: "Do you trust this folder?" })], { from: "screen" })]).toEqual([[false, 0], [false, 0]]);
  // its text in the terminal has it, broken wherever the line ended
  expect(what([entry("s", 90, { type: "text", text: "> Fix the lo\n  gin\n\nI look." })], { from: "screen" })).toEqual([false, 1]);
  // the shell that started it has the words as well, but a program without records may have them in a way that nobody knows
  expect((["none", "agent"] as const).map((why) => what([entry("s", 90, { type: "text", text: "$ agent 'Fix the login'\nagent: command not found" })], { from: "screen", why }))).toEqual([[false, 0], [false, 1]]);
  // nothing older is read for it
  expect(isAbove(first, viewOf([one], { before: "9", since: 0 }), later)).toBe(false);
  expect([what([said("a", "Fix the login", 110)]), what([said("a", "What is this?", 110)]), what([said("a", "Much later", 110 + 3_600_000)]), what([said("a", "Last week", 110 - 604_800_000)])]).toEqual([[false, 0], [true, 0], [false, 1], [false, 1]]);
  // a command leaves nothing there, but waits as well while the agent asks something first
  expect(what([entry("s", 90, { type: "text", text: "Do you trust this folder?" })], { from: "screen" }, { ...first, what: { ...first.what, text: "/review it" } } as Sent)).toEqual([false, 0]);
  expect(what([], {}, { ...first, what: { ...first.what, text: "!ls" } } as Sent)).toEqual([false, 1]);
});

it("knows from the record that a turn is over which the PC still tells as going on", () => {
  const go = entry("go", 1_000, { type: "user" }), end = entry("end", 5_000, { type: "text", ends: true }), stop = entry("stop", 5_000, { type: "note", of: "stop" }), more = entry("more", 5_100, { type: "user" });
  const over = (entries: Entry[], view: Partial<ChatView> = {}, items: Sent[] = []): boolean => hasEnded(viewOf(entries, view), items), said = { runs: { over: true } };
  expect([over([go, end], said), over([go, entry("t", 5_000, { type: "text" })], said), over([go, stop]), over([go, stop, entry("files", 5_000, { type: "files" })])]).toEqual([true, true, true, true]);
  // after its answer alone it may go on by itself, as with what a helper reports
  expect([hasEnded(null, []), over([go, end]), over([go, end], { runs: { over: false } }), over([go, stop, more])]).toEqual([false, false, false, false]);
  // something waits that it goes on with, or is being written; what a terminal shows says nothing of it
  expect([over([go, end], said, [sent("1", "And this", "go")]), over([go, end], { ...said, waits: true }), over([go, end], { ...said, queue: ["And that"] }), over([go, end], { ...said, writing: entry("new", Infinity, { type: "text" }) as never }), over([go, end], { ...said, from: "screen" })]).toEqual([false, false, false, false, false]);
  expect(over([go, end], said, [sent("1", "And this", "go", { state: "refused" }), sent("2", "And that", "go", { entry: "a that" }), sent("3", "And more", null, { shown: true }, null)])).toBe(true);
});

it("puts a command above what it printed, says where its answer is while the record has none, and lets go of one the record goes on after", () => {
  const output = (id: string, at = 5): Entry => entry(id, at, { type: "note", of: "output", text: "Context usage" }), cost = sent("1", "/cost", "one"), next = sent("2", "/context", "p1");
  const by = (items: Sent[], entries: Entry[], more: Partial<ChatView> = {}): [string, string | null][] => [...printedBy(items, viewOf(entries, more))];
  expect([by([cost], [one]), by([cost], [one, output("p1")]), by([cost, next], [one, output("p1"), output("p2")])]).toEqual([[["1", null]], [["1", "p1"]], [["1", "p1"], ["2", "p2"]]]);
  // it began a turn, somebody said something else, it is a view that stands there, it is no command, or nobody can tell
  expect([by([cost], [one, entry("t", 5, { type: "text" })]), by([cost], [one, said("two", "Go on"), output("p1")]), by([{ ...cost, opened: true }], [one]), by([sent("1", "/home/me", "one")], [one]), by([cost], [one], { from: "screen" }), by([cost], [output("p1")])]).toEqual([[], [], [], [], [], []]);
  // the first thing said in a conversation, and one of which the chat shows by itself what came of it
  const first = sent("1", "/cost", null), late = sent("1", "/cost", null, { settled: 3_600_000 });
  expect([by([first], []), by([first], [output("p1")]), by([late], [output("p1")]), by([sent("1", "/compact", "one")], [one])]).toEqual([[["1", null]], [["1", "p1"]], [["1", null]], []]);
  // two that were sent at one place, of which only the second one printed something, by when that came
  const both = [sent("1", "/cost", "one", { made: 100 }), sent("2", "/context", "one", { made: 5_000, settled: 5_100 })];
  expect([by(both, [one, output("p1", 5_050)]), by(both, [one, output("p1", 200)]), by(both, [one, output("p1", 5_050), output("p2", 5_060)])]).toEqual([[["1", null], ["2", "p1"]], [["1", "p1"], ["2", null]], [["1", "p1"], ["2", "p2"]]]);
  const view = viewOf([one, output("p1")]), rows = rowsOf(view.entries, shown([cost], view, true, 60_000), { resting: true, thinking: false, above: new Map([["1", "p1"]]) });
  expect(rows.map(({ id }) => id).filter((id) => !id.startsWith("foot"))).toEqual(["one", "1", "p1"]);
  expect([spent([cost], viewOf([one]), true, 60_000).size, spent([cost], viewOf([one]), true, 900_000).size, spent([cost], view, true, 900_000).size]).toEqual([0, 1, 0]);
});

it("puts what somebody said to make the conversation shorter above the line that says that it is, also where the record has no word of it", () => {
  const all = [entry("gist", 500, { type: "note", of: "summary" }), entry("go", 1_000, { type: "user" }), entry("done", 2_000, { type: "text", ends: true })], shorter = entry("shorter", 60_000, { type: "note", of: "summary" }), itself = entry("itself", 2_500, { type: "note", of: "summary" });
  const ids = (entries: Entry[], text = "/compact"): string[] => {
    const items = [sent("said", text, "done", { made: 3_000, settled: 4_000 })], view = viewOf(entries);
    return rowsOf(entries, shown(items, view, false, 5_000), { resting: true, thinking: false, above: aboveOf(items, view, found(items, view)) }).map(({ id }) => id);
  };
  // the line with the copies stays with the answer
  expect([ids(all), ids([...all, shorter]), ids([...all, shorter], "/compress it"), ids([...all, shorter], "/compactor")])
    .toEqual([["gist", "go", "done", "foot:done", "said"], ...Array(2).fill(["gist", "go", "done", "foot:done", "said", "shorter"]), ["gist", "go", "done", "foot:done", "shorter", "said"]]);
  // one that the program made by itself just before that, and that nobody had seen here yet
  expect([ids([...all, itself]), ids([...all, itself, shorter])]).toEqual([["gist", "go", "done", "foot:done", "itself", "said"], ["gist", "go", "done", "foot:done", "itself", "said", "shorter"]]);
});

it("lets a message that went wrong stay at the end, where it is seen, until somebody says something more from here", () => {
  const say = (id: string, at: number): Entry => entry(id, at, { type: "user" }), work = (id: string, at: number): Entry => entry(id, at, { type: "tool" }), text = (id: string, at: number): Entry => entry(id, at, { type: "text", ends: true });
  const all = [say("go", 1), work("t1", 1_000)], on = [...all, work("t2", 9_000), text("done", 10_000)], next = [...on, say("next", 20_000), text("answer", 30_000)];
  const no = sent("no", "Do this", "t1", { state: "refused", made: 2_000, settled: 3_000 }), yes = (id: string, made: number, of = "a"): Sent => sent(`sent ${id}`, id, null, { made, entry: `${of} ${id}` });
  const ids = (entries: Entry[], items: Sent[]): string[] => {
    const view = viewOf(entries);
    return rowsOf(entries, shown(items, view, false), { resting: true, thinking: false, above: aboveOf(items, view, found(items, view)) }).filter(({ kind }) => kind !== "foot").map(({ id }) => id);
  };
  expect([ids(all, [no]), ids(on, [no]), ids(next, [no, yes("next", 19_000)])]).toEqual([["go", "t1", "no"], ["go", "t1", "done", "no"], ["go", "t1", "done", "no", "next", "answer"]]);
  // the line with the copies stays with the answer, and nothing that went wrong is counted among those that wait
  const waits = sent("w", "And that", "answer", { made: 40_000 }), rows = rowsOf(next, [no, waits], { resting: true, thinking: false, waits: 0, above: new Map([["no", "next"]]) });
  expect(rows.map(({ kind }) => kind)).toEqual(["entry", "work", "entry", "foot", "sent", "entry", "entry", "foot", "sent"]);
  expect(rows.flatMap((row) => row.kind === "sent" ? [row.waits?.n] : [])).toEqual([undefined, 1]);
  // said to an agent at work: the next word stands below it too
  expect(ids([...all, work("t2", 9_000), say("next", 20_000), work("t3", 21_000)], [no, yes("next", 19_000)])).toEqual(["go", "t1", "no", "next", "t3"]);
  // what was sent before that went wrong, and is read only now, takes it nowhere: neither one that waited its turn, nor one that nobody saw to be missing until then
  expect(ids(next, [yes("next", 1_500), no]).at(-1)).toBe("no");
  for (const state of ["unclear", "missing", "gone"] as const) expect([ids(next, [{ ...no, state, settled: 60_000 }, yes("next", 19_000)]).at(-1), ids(next, [{ ...no, state }, yes("next", 19_000)]).indexOf("no")]).toEqual(["no", 3]);
  // still on its way
  for (const state of ["waiting", "sending"] as const) expect(ids(next, [{ ...no, state }, yes("next", 19_000)]).at(-1)).toBe("no");
  // said elsewhere, or in another conversation whose entries have the same ids
  expect([ids(next, [no]).at(-1), ids(next, [no, yes("next", 19_000, "b")]).at(-1)]).toEqual(["no", "no"]);
  // several, and of what was said since only the first. Where that is not here nothing after it stands for it
  const other = { ...no, request: "too" }, after = [...next, say("last", 50_000)];
  expect(ids(after, [no, other, yes("next", 19_000), yes("last", 49_000)])).toEqual(["go", "t1", "done", "no", "too", "next", "answer", "last"]);
  expect(ids(after.slice(5), [no, yes("next", 19_000), yes("last", 49_000)])).toEqual(["answer", "last", "no"]);
});

it("makes one row of requests that failed and were tried again, and keeps the last that nothing came after", () => {
  const failed = (id: string): Entry => entry(id, 1, { type: "note", failed: true }), rows = (entries: Entry[]): unknown[] =>
    rowsOf(entries, [], { resting: true, thinking: true }).flatMap((row) => row.kind === "entry" ? [row.tries ? row.tries.map(({ id }) => id) : row.id] : row.kind === "work" ? ["work"] : []);
  expect(rows([failed("a"), failed("b"), entry("c", 2, { type: "tool" }), failed("d"), entry("e", 3, { type: "text" })])).toEqual([["a", "b"], "work", ["d"], "e"]);
  expect(rows([failed("a"), failed("b")])).toEqual([["a"], "b"]);
  expect(rows([failed("a"), entry("b", 2, { type: "user" })])).toEqual(["a", "b"]);
  // it went on, whatever its record tells beside that; a person who stopped it did not
  expect(rows([failed("a"), entry("n", 2, { type: "note", of: "task" }), failed("b"), entry("f", 2, { type: "files" }), entry("c", 3, { type: "tool" })])).toEqual([["a", "b"], "n", "f", "work"]);
  expect(rows([failed("a"), entry("n", 2, { type: "note", of: "stop" }), entry("c", 3, { type: "text" })])).toEqual(["a", "n", "c"]);
  // nor did one whose program ended, though that says something when it is there again
  expect(rows([entry("half", 1, { type: "text" }), entry("cut", 1, { type: "note", failed: true, of: "cut" }), entry("c", 2, { type: "text" })])).toEqual(["half", "cut", "c"]);
});

it("keeps the id of a stretch of work while earlier steps of it come in", () => {
  const all = [entry("go", 1, { type: "user" }), ...["a", "b", "c", "d", "e"].map((id, i) => entry(id, 1_000 * (i + 2), { type: "tool" })), entry("half", 9_000, { type: "text", update: true }), entry("f", 10_000, { type: "tool" })], names = new Map<string, string>();
  const ids = (from: number, own = [] as Sent[], above?: ReadonlyMap<string, string>): string[] => steady(rowsOf(all.slice(from), own, { resting: false, thinking: false, begun: from === 0, above }), names).map(({ id }) => id);
  expect([ids(4), ids(3), ids(1), ids(0)]).toEqual([["d", "half", "f"], ["d", "half", "f"], ["d", "half", "f"], ["go", "d", "half", "f"]]);
  // told apart by what comes in between, each has its own again
  expect(ids(0, [sent("and this", "Look at that too", null)], new Map([["and this", "d"]]))).toEqual(["go", "a", "and this", "d", "half", "f"]);
  // when a found upper part joins the lower rest, the stretch keeps the upper part's id so work opened there stays open
  const joined = new Map<string, string>(), of = (entries: Entry[]): string[] => steady(rowsOf(entries, [], { resting: false, thinking: false, begun: false }), joined).map(({ id }) => id);
  expect([of(all.slice(4, 6)), of(all.slice(1, 3)), of(all.slice(1, 6))]).toEqual([["d"], ["a"], ["a"]]);
});

it("says of a message that its PC holds back that it waits for the /new before it, and of no other", () => {
  const goes = { request: "a", address: "", pane: "p", made: 1, state: "waiting", unsure: true, turn: true, what: { kind: "message", text: "Go on", files: [], conversation: "a", after: null } } as unknown as Sent;
  const held = (clears: true | undefined, item: Sent): unknown => rowsOf([], [item], { thinking: false, resting: false, clears }).flatMap((row) => row.kind === "sent" ? [row.held] : []);
  expect([held(true, goes), held(true, { ...goes, state: "sending" })]).toEqual([[true], [true]]);
  // until its files are there its words are not with the PC, and it can be taken back
  const filed = { ...goes, what: { ...goes.what, files: [{ name: "a.png", path: undefined }] } } as unknown as Sent;
  expect([held(true, filed), held(true, { ...filed, went: true })]).toEqual([[undefined], [true]]);
  // nor are they where it surely did not arrive
  expect(held(true, { ...goes, unsure: undefined })).toEqual([undefined]);
  expect([held(undefined, goes), held(true, { ...goes, turn: undefined }), held(true, { ...goes, state: "delivered" })]).toEqual([[undefined], [undefined], [undefined]]);
});

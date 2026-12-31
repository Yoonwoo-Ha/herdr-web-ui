import { expect, it } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Entry } from "../../../../packages/wire/v1.ts";
import type { Sent } from "../outbox.ts";
import type { ChatView } from "./reader.ts";
import { awaited, found, neverCame, rowsOf, shown } from "./rows.ts";

/** What agents make of a person's words as they write them down. */
const LETTERS = { "as they are": (text: string) => text, "without the icons of a font": (text: string) => text.replace(/[\ue000-\uf8ff]/g, ""), "with blanks for a tab": (text: string) => text.replaceAll("\t", "    "), "with a blank after the sign of a command": (text: string) => text.replace(/^!(?=\S)/, "! ") };
const TEXTS = ["repeat", "go on", "\ue0b0 ls \ue0b1 -l", "ls -l", "one\ttwo", "!make"] as const;
const bare = (text: string): string => text.replace(/[\ue000-\uf8ff]/g, "").replace(/\s+/g, " ").trim().replace(/^! ?/, "! ");

const text = fc.constantFrom(...TEXTS), event = fc.oneof(
  { weight: 3, arbitrary: fc.record({ mine: text }) }, { weight: 3, arbitrary: fc.record({ theirs: text }) }, { weight: 4, arbitrary: fc.constant({ takes: true as const }) },
  { weight: 1, arbitrary: fc.constant({ answers: true as const }) }, { weight: 4, arbitrary: fc.record({ reads: fc.integer({ min: 20, max: 800 }) }) }, { weight: 1, arbitrary: fc.record({ sets: fc.integer({ min: -300_000, max: 300_000 }) }) },
);
const ENDS = 25_000;

it("has each message once, whoever sent it, as it waits and once the agent has it, in whatever letters that writes it down and whenever this device's clock is set, and calls none lost that the agent holds (#5657, #5240, #2898)", () => {
  fc.assert(fc.property(fc.record({
    letters: fc.constantFrom(...Object.keys(LETTERS) as (keyof typeof LETTERS)[]), tells: fc.boolean(), /** So far the clock of this device is ahead of the PC's; and whether somebody sets it. */ ahead: fc.integer({ min: -300_000, max: 300_000 }), sets: fc.boolean(), pause: fc.integer({ min: 2_000, max: ENDS }), events: fc.array(event, { maxLength: 24 }),
  }), ({ letters, tells, ahead: begins, sets, pause, events }) => {
    // the PC, by its own clock: what its agent wrote down, and the messages that this holds in its queue
    let clock = Date.UTC(2026, 11, 30), entries: Entry[] = [{ type: "text", id: "begin", at: clock, text: "Hello." }], held: { text: string; mine: boolean }[] = [];
    // this device: what it read last, what it sent, and its own clock
    let view!: ChatView, sent: Sent[] = [], ahead = begins, times = 0, told = 0;
    const all: string[] = [], since = new Map<string, number>(), read = (late: number): void => {
      told = times;
      view = { from: "record", conversation: "c", before: null, after: String(entries.length), entries, ahead: ahead + late, ...tells ? held.length > 0 && { queue: held.map(({ text }) => text) } : held.length > 0 && { waits: true as const } } as ChatView;
      const now = clock + ahead + late, has = found(sent, view);
      // as chat.tsx: what stands in the record is known as that from then on
      sent = sent.map((item) => { const entry = has.get(item.request); return typeof entry === "string" ? { ...item, entry } : item; });
      const rows = rowsOf(entries, shown(sent, view, true, now), { resting: true, thinking: true, queue: view.queue, has, now: false });
      const stand = rows.flatMap((row) => row.kind === "sent" && row.sent.what.kind === "message" ? [row.sent.what.text] : (row.kind === "entry" || row.kind === "queued") && row.entry.type === "user" ? [row.entry.text] : []);
      // one that waits for the agent and was not sent from here is told only where the record tells of it
      const unknown = tells ? [] : held.flatMap(({ text, mine }) => mine ? [] : [bare(text)]), here = [...all];
      for (const one of unknown) here.splice(here.indexOf(one), 1);
      expect(stand.map(bare).sort()).toEqual(here.sort());
      expect(sent.filter((item) => neverCame(item, view, sent, has))).toEqual([]);
    };
    read(20);
    for (const what of [...events, { reads: 20 }]) {
      clock += pause;
      if ("sets" in what) {
        // once at most from what the PC told last before a message until that is in the record
        if (sets && sent.every(({ request, entry }) => entry !== undefined || since.get(request) === times)) { ahead = what.sets; times += 1; }
      } else if ("mine" in what || "theirs" in what) {
        // while it is set nobody can tell the same words of two people apart
        const mine = "mine" in what, text = mine ? what.mine : sets ? `${what.theirs} too` : what.theirs;
        // the same words of two people that both wait nobody can tell apart where only their number is told
        if (mine && !tells && held.some((one) => !one.mine && bare(one.text) === bare(text))) continue;
        held = [...held, { text, mine }];
        all.push(bare(text));
        if (mine) { const made = clock + ahead; since.set(`m${all.length}`, told); sent = [...sent, { request: `m${all.length}`, address: "", pane: "p", made, settled: made + 400, state: "delivered", what: { kind: "message", text, files: [], conversation: "c", after: view.entries.at(-1)!.id, ahead: view.ahead } } as Sent]; }
      } else if ("takes" in what) {
        const [next, ...rest] = held;
        held = rest;
        if (next) entries = [...entries, { type: "user", id: `e${entries.length}`, at: clock, text: LETTERS[letters](next.text), files: [] }];
      } else if ("answers" in what) entries = [...entries, { type: "text", id: `e${entries.length}`, at: clock, text: "Done." }];
      else read(what.reads);
    }
  }), { examples: [
    // the same words from another device, just before and not read here yet
    [{ letters: "as they are", tells: false, ahead: 0, sets: false, pause: 2_000, events: [{ theirs: "repeat" }, { takes: true }, { mine: "repeat" }, { reads: 20 }, { takes: true }] }],
    // Antigravity writes none of the icons of a prompt down
    [{ letters: "without the icons of a font", tells: false, ahead: 0, sets: false, pause: 2_000, events: [{ mine: "\ue0b0 ls \ue0b1 -l" }, { takes: true }, { answers: true }] }],
    // and holds a message until its jobs are over
    [{ letters: "as they are", tells: false, ahead: 0, sets: false, pause: ENDS, events: [{ mine: "go on" }, { reads: 20 }, { answers: true }, { reads: 20 }] }],
    // a clock that was five seconds fast is set right as the message goes, just after it, and just before
    [{ letters: "as they are", tells: false, ahead: 5_000, sets: true, pause: 2_000, events: [{ mine: "go on" }, { sets: 0 }, { takes: true }] }],
    [{ letters: "as they are", tells: false, ahead: -5_000, sets: true, pause: 2_000, events: [{ sets: 0 }, { mine: "go on" }, { takes: true }] }],
  ] });
});

const LAST = { answers: { type: "text", text: "There are 12." }, looks: { type: "tool", name: "Read", summary: "bolts.csv", ok: true }, stops: { type: "note", of: "stop", text: "Stopped" }, lists: { type: "files", files: [] }, thinks: { type: "note", text: "Another model" } } as const;
const happens = fc.oneof(
  { weight: 4, arbitrary: fc.record({ mine: fc.constantFrom("And the bolts?", "go on", "/model", "!make") }) }, { weight: 1, arbitrary: fc.record({ theirs: fc.constantFrom("And the bolts?", "stop that") }) }, { weight: 4, arbitrary: fc.constant({ takes: true as const }) },
  { weight: 3, arbitrary: fc.constantFrom({ status: "working" as const }, { status: "idle" as const }) }, { weight: 1, arbitrary: fc.constantFrom(...Object.keys(LAST) as (keyof typeof LAST)[]).map((adds) => ({ adds })) }, { weight: 4, arbitrary: fc.record({ passes: fc.constantFrom(300, 2_500, 30_000, 61_000) }) },
);
it("says that a reply is awaited from soon after an agent has a message from here until anything comes of it, for a minute at most, and not once the agent was seen at work (#7269)", () => {
  fc.assert(fc.property(fc.array(happens, { maxLength: 16 }), (events) => {
    let now = Date.UTC(2026, 11, 30), status: "working" | "idle" = "idle", worked: number | undefined, entries: Entry[] = [{ type: "text", id: "begin", at: now, text: "Hello.", ends: true }], sent: Sent[] = [], held: { text: string; mine: boolean; since: number | null }[] = [];
    /** When the message was delivered that the agent has and that nothing came of. */
    let owed: number | null = null;
    for (const [i, what] of events.entries()) {
      now += 100;
      const at = now, id = `e${i}`;
      if ("mine" in what) {
        // as above: of two that wait nobody can tell which one it is
        if (held.some((one) => !one.mine && one.text === what.mine)) continue;
        held = [...held, { text: what.mine, mine: true, since: /^[/!]/.test(what.mine) ? null : at }];
        sent = [...sent, { request: `m${i}`, address: "", pane: "p", made: at - 50, settled: at, state: "delivered", what: { kind: "message", text: what.mine, files: [], conversation: "c", after: entries.at(-1)!.id } } as Sent];
      } else if ("theirs" in what) held = [...held, { text: what.theirs, mine: false, since: null }];
      else if ("takes" in what) {
        const [next, ...rest] = held;
        held = rest;
        if (next) { entries = [...entries, { type: "user", id, at, text: next.text, files: [] }]; owed = next.since; }
      } else if ("status" in what) ({ status } = what);
      else if ("passes" in what) now += what.passes;
      else { entries = [...entries, { id, at, ...LAST[what.adds] } as Entry]; if (what.adds !== "lists" && what.adds !== "thinks") owed = null; }
      // as chat.tsx draws it: whatever is new
      if (status === "working") worked = now;
      const view = { from: "record", conversation: "c", before: null, after: String(entries.length), entries, ahead: 0 } as unknown as ChatView, has = found(sent, view), reply = awaited(sent, view, has, worked);
      if (status === "working") continue;
      expect(reply !== null && now > reply.from && now <= reply.until).toBe(owed !== null && now - owed > 2_000 && now - owed <= 60_000 && (worked ?? 0) < owed);
    }
  }), { examples: [
    // Hermes has written it down, and is told to rest for some seconds more
    [[{ mine: "And the bolts?" }, { takes: true }, { passes: 2_500 }]],
    // somebody stopped it before it said anything
    [[{ mine: "And the bolts?" }, { takes: true }, { status: "working" }, { status: "idle" }, { passes: 2_500 }]],
  ] });
});

/** What the terminal hands on of a message, and an agent writes down: no control character, and one kind of line break. */
const recorded = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\t\n]/gu, "").trimEnd();

it("knows a message from here again in the record of its agent, also one with the colours of a log in it (#8910)", () => {
  const words = fc.array(fc.constantFrom("Fix it", "\x1b[31mred\x1b[0m", "\x07", "\v", "\f", "\t", "\r\n", "\n\n", "  ", "한글", "👍", "! ls", "$ ls"), { minLength: 1, maxLength: 12 }).map((parts) => parts.join("")).filter((text) => recorded(text).trim() !== "");
  fc.assert(fc.property(words, words, (text, other) => {
    const sent = { request: "1", made: 1, state: "delivered", what: { kind: "message", text, files: [], conversation: "a", after: null } } as unknown as Sent;
    const has = (words: string): ReturnType<typeof found> => found([sent], { conversation: "a", entries: [{ type: "user", id: "e", at: 2, text: words, files: [] } as Entry] } as unknown as ChatView);
    expect(has(recorded(text)).get("1")).toBe("a e");
    const plain = (words: string): string => recorded(words).replace(/\s+/g, " ").trim().replace(/^! ?/, "! ");
    expect(has(recorded(other)).has("1")).toBe(plain(other) === plain(text));
  }), { examples: [["\x1b[31mred\x1b[0m", "red"], ["Fix\vit\fnow", "Fix it now"]] });
});

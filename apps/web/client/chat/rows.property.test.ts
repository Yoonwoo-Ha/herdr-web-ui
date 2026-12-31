import { expect, it, setSystemTime } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Entry } from "../../../../packages/wire/v1.ts";
import type { Sent } from "../outbox.ts";
import { ChatReader, type ChatView } from "./reader.ts";
import { awaited, found, GONE_MS, isAbove, isDoneThere, isMissing, isOverThere, neverCame, rowsOf, saidIn, shown, spent } from "./rows.ts";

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

/** What becomes of a message that the agent takes: it is written down at once, when its turn ends, in other words, or never. One that is lost its terminal has not shown either. */
type Fate = "at once" | "late" | "in other words" | "never" | "lost";
const comes = fc.oneof(
  { weight: 4, arbitrary: fc.constant("a message" as const) }, { weight: 5, arbitrary: fc.record({ taken: fc.constantFrom<Fate[]>("at once", "late", "in other words", "never", "never", "lost") }) }, { weight: 4, arbitrary: fc.record({ passes: fc.constantFrom(300, 4_000, 21_000, 90_000) }) },
  { weight: 5, arbitrary: fc.constantFrom("an answer" as const, "a rest" as const, "a rest" as const) }, { weight: 3, arbitrary: fc.constantFrom("a page anew" as const, "a gap" as const, "the PC again" as const) }, { weight: 4, arbitrary: fc.constantFrom("a refusal" as const, "a clear" as const, "a resume" as const, "the terminal" as const, "more text" as const) },
);
/** The messages, each another one: longer than a row, and all with the same beginning; of a few letters; or of signs alone. Of the last two the terminal may have parts in other words. */
const SAYS = { long: (n: number) => `Look into the refunds of week ${n}\nand tell me of each`, few: (n: number) => `week ${n}`, signs: (n: number) => "?".repeat(n + 1) }, FOOT = "Midweek 1 is over, and week 0 too. ? for shortcuts";
const PAGE = 3, USUAL = { says: "long" as const, named: false, tells: false, shows: false, begun: false, strange: false, ahead: 0 };
it("keeps the first message of a conversation where it was written until a record has it, says of one that none will have that it is not there, and of no other, and has none twice (#3738)", async () => {
  const fetched = globalThis.fetch;
  try {
    await fc.assert(fc.asyncProperty(fc.record({
      says: fc.constantFrom("long" as const, "long" as const, "few" as const, "signs" as const), /** Its agent has a name for a conversation before a word of it is written down. */ named: fc.boolean(),
      /** The PC tells the terminal's text as long as there is no record, or that later, or never; that text `shows` what was said. */ tells: fc.boolean(), shows: fc.boolean(),
      /** It was started with the first one. */ begun: fc.boolean(), /** Its record is on another PC and never found, and nobody knows when it works. */ strange: fc.boolean(), ahead: fc.constantFrom(0, 0, 90_000, -90_000), events: fc.array(comes, { maxLength: 14 }),
    }), async ({ named, shows, begun, ahead, events, ...more }) => {
      // the clock of the PC. This device's own is set otherwise
      let now = Date.UTC(2026, 11, 31);
      const strange = more.strange && !named, passes = (ms: number): void => { now += ms; setSystemTime(now + ahead); };
      passes(0);
      // the conversations of a pane, of which the last one stands there, `above` whose first ones the terminal shows no more, and what its agent has not taken yet
      interface Talk { name: string; entries: Entry[]; said: string[]; late: string[]; above: number }
      const talks: Talk[] = [], begins = (entries: Entry[]): void => { talks.push({ name: `c${talks.length}`, entries, said: [], late: [], above: 0 }); }, here = (): Talk => talks.at(-1)!;
      const writes = (more: object): void => { here().entries = [...here().entries, { id: `e${here().entries.length}`, at: now, files: [], ...more } as unknown as Entry]; };
      // this device: its messages, each with where it was said and what became of it, those that are gone from the chat, those that it has seen in the terminal, and a page that `looks` and knows of all `since` then
      const all = new Map<string, { talk: Talk; fate: Fate | "waits"; settled: number; begun: boolean }>(), left = new Set<string>(), stood = new Set<string>(), inSight = (): string[] => shows ? here().said.slice(here().above).filter((text) => all.get(text)!.fate !== "lost") : [];
      let held: string[] = [], works = false, { tells } = more;
      begins([]);
      globalThis.fetch = (async (url: string) => {
        const { name, said } = here(), entries = strange ? [] : here().entries, isEmpty = entries.length === 0, conversation = isEmpty && !named ? null : name, waits = held.length > 0 && { waits: true }, before = new URLSearchParams(url.split("?")[1]).get("before"), end = Number(before ?? entries.length), from = Math.max(0, end - PAGE);
        return Response.json(isEmpty && said.length > 0 && (tells || strange)
          ? { from: "screen", why: "none", conversation, fresh: true, entries: [{ type: "text", id: "terminal", at: null, text: `Agent 1.0\n${inSight().map((text) => `│ > ${text.replace("refunds", "ref   12:45 │\n│   unds")} │\n`).join("")}${FOOT}` }], before: null, after: null, clock: now, ...waits }
          : { from: "record", conversation, fresh: before === null, entries: entries.slice(from, end), before: from > 0 ? String(from) : null, after: before === null && !isEmpty ? String(entries.length) : null, clock: now, ...waits });
      }) as unknown as typeof fetch;
      let sent: Sent[] = [], reader = new ChatReader("", "p", "h"), looks = Date.now(), since = looks, rests = looks, isAway = false;
      const isAtRest = (): boolean => strange || !works;
      const says = (begun: boolean): void => {
        const text = SAYS[more.says](all.size), made = Date.now();
        sent = [...sent, { request: text, address: "", pane: "p", made, settled: made + 300, state: "delivered", what: { kind: "message", text, files: [], ...begun ? { conversation: null, after: null, begun } : reader.end() } }];
        all.set(text, { talk: here(), fate: "waits", settled: made + 300, begun });
        held = [...held, text];
        passes(300);
      };
      const look = async (): Promise<void> => {
        reader.idle(isAtRest() ? rests - ahead : undefined);
        await reader.read();
        // as chat.tsx and the outbox: older entries are read for what was said further up, what a record has is known as that from then on, what is over is forgotten, and what is lost is told
        const sees = (): { view: ChatView; has: ReturnType<typeof found> } => { const view = reader.view()!; return { view, has: found(sent, view) }; };
        let { view, has } = sees();
        for (let pages = 0; pages < 30 && sent.some((item) => !has.has(item.request) && isAbove(item, view)); pages++) { await reader.older(); ({ view, has } = sees()); }
        const rested = isAtRest() && Date.now() - Math.max(looks, rests) > GONE_MS, done = spent(sent, view, rested);
        sent = sent.flatMap((item): Sent[] => { const entry = has.get(item.request); return typeof entry === "string" ? [{ ...item, state: "delivered", entry }] : done.has(item.request) && (view.from === "record" || isOverThere(item, view)) ? [] : isDoneThere(item, view, done) ? [{ ...item, state: "delivered", shown: true }] : [item]; });
        const lost = sent.filter((item) => rested && isMissing(item, view, sent, has) && neverCame(item, view, sent, has));
        sent = sent.map((item) => lost.includes(item) ? { ...saidIn(item, view), state: "missing", settled: Date.now() } : item);
        // of what goes on on another PC only a page can tell that has looked on since
        if (strange) for (const { request } of lost) expect([request, since < all.get(request)!.settled]).toEqual([request, true]);
        const rows = new Map(rowsOf(view.entries, shown(sent, view, isAtRest()), { resting: isAtRest(), thinking: true, has: found(sent, view) }).flatMap((row) => row.kind === "sent" ? [[row.id, row.sent.state] as const] : []));
        for (const [text, { talk, fate, settled, begun }] of all) {
          const state = rows.get(text), isHere = talk === here(), isLate = Date.now() - settled > GONE_MS, isWritten = fate === "at once" || fate === "in other words", isLost = fate === "never" || fate === "lost", isScreen = view.from === "screen";
          if (isHere && isScreen && inSight().includes(text) && Date.now() - settled > 2_000) stood.add(text);
          // on another PC, and shown for no longer than it stands in the line for messages: nobody can know of it
          if (strange && !stood.has(text)) continue;
          // what the terminal has shown is not lost as long as no record goes on without it
          if (state === "missing") expect([text, isLost, stood.has(text) && (strange || talk.entries.length === 0)]).toEqual([text, true, false]);
          // one that an agent was started with stays in an empty conversation, as it may hear that later. What has gone does not come back, but as lost, or to its empty record
          if (view.entries.some((entry) => entry.type === "user" && entry.text === text) || (isLate && isHere && isScreen && stood.has(text)) || (isLate && held.length === 0 && isWritten && rested && ((isHere && !strange) || !begun)) || (left.has(text) && (fate === "at once" || (isWritten && isHere && held.length === 0)))) expect([text, state]).toEqual([text, undefined]);
          if (state === undefined) left.add(text);
          // what stands there in other words may be any of them. A conversation without a name may be the next one, but for a page that has looked on, or once the agent has done nothing since
          if (strange || isWritten || !isHere || (isScreen && stood.has(text)) || !(named || since < settled || (!isScreen && !works && rests < settled)) || [...all.values()].some((one) => one.talk === talk && one.fate === "in other words")) continue;
          if (begun) { if (!talk.entries.some(({ type }) => type === "user") && !stood.has(text)) expect([text, state]).toEqual([text, "delivered"]); continue; }
          // of what may stand there in other words, or was there before this page came, nobody can tell
          const isClear = isScreen ? since < settled && (more.says === "long" ? inSight().length === 0 : more.says === "few" && text !== SAYS.few(0) && !inSight().includes(text)) : talk.entries.length > 0 || !stood.has(text);
          expect([text, state]).toEqual([text, state === "missing" || (rested && held.length === 0 && isLost && isClear) ? "missing" : "delivered"]);
        }
      };
      if (begun) says(true);
      await look();
      for (const what of [...events, "a rest" as const, "the PC again" as const, { passes: 21_000 }]) {
        if (typeof what === "object" && "passes" in what) passes(what.passes);
        else if (typeof what === "object") {
          const [text, ...rest] = held, one = all.get(text ?? "");
          if (!text || !one) continue;
          held = rest;
          works = true;
          Object.assign(one, { talk: here(), fate: one.begun && what.taken === "in other words" ? "at once" : what.taken });
          here().said.push(text);
          if (one.fate === "late") here().late.push(text); else if (one.fate === "at once" || one.fate === "in other words") writes({ type: "user", text: one.fate === "at once" ? text : "Please analyze this codebase" });
        } else if (what === "a refusal") {
          // the agent has not even begun
          const [text, ...rest] = held, one = all.get(text ?? "");
          if (works || !text || !one) continue;
          held = rest;
          Object.assign(one, { talk: here(), fate: "never" });
          here().said.push(text);
        } else if (what === "a message") { if (!isAway) says(false); }
        else if (what === "an answer") {
          if (!works || here().entries.length === 0) continue;
          // it takes a while, and is longer than the terminal is high
          passes(3_000);
          if (!isAway) await look();
          for (let n = 0; n < 4; n++) writes({ type: "text", text: "Counted." });
          here().above = here().said.length;
        } else if (what === "more text") here().above = here().said.length;
        else if (what === "a rest") {
          for (const text of here().late.splice(0)) { writes({ type: "user", text }); all.get(text)!.fate = "at once"; }
          if (works && !strange) rests = Date.now();
          works = false;
        } else if (what === "a gap") isAway = true;
        else if (what === "a page anew") { reader = new ChatReader("", "p", "h"); since = looks = Date.now(); isAway = false; }
        // where it has a name an empty record may be there again, as once an error is out of sight
        else if (what === "the terminal") tells = !tells || !named;
        else if (what === "the PC again") { if (isAway) { reader.back(); since = looks = Date.now(); } isAway = false; }
        // at the terminal, once the agent is done: nobody is that quick there after a message
        else if (!works && held.length === 0) { passes(6_000); if (strange) rests = Date.now(); begins(what === "a resume" ? [{ type: "user", id: "old", at: now - 86_400_000, text: "Count the bolts", files: [] }] : []); }
        if (!isAway) await look();
      }
    }), { examples: [
      // its model refuses, or its account is at its limit
      [{ ...USUAL, named: true, events: ["a message", { taken: "never" }, "a rest", { passes: 21_000 }] }], [{ ...USUAL, tells: true, events: ["a message", { taken: "never" }, "a rest", { passes: 21_000 }] }],
      // the page is loaded anew before that is known, and the next one has a long answer
      [{ ...USUAL, named: true, events: ["a message", { taken: "never" }, "a gap", "a page anew", "a message", { taken: "at once" }, "an answer", "a page anew", "a rest", { passes: 21_000 }] }],
      // the terminal shows it until there is a record without it, though it has gone out of sight there, or was called lost before
      [{ ...USUAL, tells: true, shows: true, events: ["a message", { taken: "never" }, { passes: 21_000 }, "a message", { taken: "at once" }] }],
      [{ ...USUAL, named: true, tells: true, shows: true, events: ["a message", { taken: "never" }, "a rest", { passes: 21_000 }, "more text", { passes: 300 }, "the terminal", "a message", { taken: "at once" }] }],
      [{ ...USUAL, shows: true, events: ["a message", { taken: "never" }, "a rest", { passes: 21_000 }, "the terminal", "more text", { passes: 300 }] }],
      // an empty record of the same name stands there in between
      [{ ...USUAL, named: true, tells: true, events: ["a message", { taken: "lost" }, "the terminal", "the terminal", "a rest", { passes: 21_000 }] }],
      // it does not show it, but has parts of it in other words
      [{ ...USUAL, says: "signs", tells: true, events: ["a message", { taken: "lost" }, "a rest", { passes: 21_000 }] }], [{ ...USUAL, says: "few", tells: true, events: ["a message", { taken: "lost" }, "a message", { taken: "lost" }, "a rest", { passes: 21_000 }] }],
      // the agent has not even begun with it, and the page comes later; and an answer of one that nobody saw at work, which goes out of sight before that
      [{ ...USUAL, events: ["a message", "a refusal", "a page anew", { passes: 21_000 }] }], [{ ...USUAL, shows: true, strange: true, events: ["a message", { taken: "at once" }, "more text", "a gap", "a page anew", { passes: 21_000 }] }],
      // somebody begins anew at the terminal, while nobody looks and in sight of the page
      [{ ...USUAL, ahead: 90_000, events: ["a message", "a gap", { taken: "at once" }, { passes: 21_000 }, "a rest", "a clear", "the PC again", { passes: 21_000 }] }], [{ ...USUAL, events: ["a message", { taken: "in other words" }, "a rest", "a clear"] }],
      // a device whose clock is ahead
      [{ ...USUAL, begun: true, ahead: 90_000, events: ["a gap", { taken: "at once" }, "an answer"] }], [{ ...USUAL, begun: true, ahead: 90_000, events: [{ taken: "at once" }, "a message", "an answer", { taken: "at once" }] }],
      // an agent on another PC answers at length, and another one begins in its place
      [{ ...USUAL, shows: true, strange: true, events: ["a message", { taken: "at once" }, "an answer", "a rest", { passes: 21_000 }, "a clear"] }], [{ ...USUAL, shows: true, strange: true, events: ["a message", { taken: "at once" }, "a rest", "a clear"] }],
    ] });
  } finally { globalThis.fetch = fetched; setSystemTime(); }
}, 30_000);

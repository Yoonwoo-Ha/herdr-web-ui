/**
 * That a turn of Codex's is over, and how it ended, as the list of /v1/events tells that: in generated turns, whose record is a file as Codex
 * writes it. Only the runtime and the screen are stand-ins, and herdr-core's own words are read as Ovis reads them.
 */
import { afterAll, afterEach, expect, it, setSystemTime } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Status } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { arrange } from "./core.ts";
import { List } from "./list.ts";
import type { Questions } from "./questions.ts";
import type { Reading, Runtime } from "./runtime.ts";

const codex = agentOf("codex")!, root = mkdtempSync(join(tmpdir(), "rests-codex-")), START = Date.parse("2026-12-06T00:45:46Z");
afterEach(() => { setSystemTime(); });
afterAll(() => rmSync(root, { recursive: true }));

/** What Codex says of itself to herdr-core as a turn ends so. */
const OWN = { answers: "done", fails: "error", "is stopped": "idle" } as const;
type End = keyof typeof OWN;
const end = fc.constantFrom(...Object.keys(OWN) as End[]);
/** The runtime is read once a second, and all this counts in such readings. */
const turn = fc.record({
  /** What herdr says while it works: at times nothing, though Codex's own line, which counts the seconds, may be in sight then. */
  works: fc.array(fc.constantFrom("working", "unknown", "counts", "blocked"), { minLength: 1, maxLength: 8 }), end,
  /** So long it rests, which may be too short to be seen, and what herdr calls that: 0.9.3 has no word for it where Codex has no title, or without newer rules. */
  rests: fc.oneof(fc.nat({ max: 3 }), fc.integer({ min: 9, max: 12 })), word: fc.constantFrom<Status>("done", "idle", "unknown", "unknown"),
  /** So much later the runtime says that it rests, and the record that it began and that it ended. */
  heard: fc.nat({ max: 2 }), begun: fc.nat({ max: 3 }), noted: fc.nat({ max: 3 }),
  /** So long after its end somebody looks at it, or has a dialog open there. */
  seen: fc.option(fc.integer({ min: 5, max: 8 })), opens: fc.option(fc.integer({ min: 5, max: 8 })),
  /** So long after it its record is not found for a moment. */
  lost: fc.option(fc.nat({ max: 8 })),
  /** What it was told waited, so that herdr sees no rest before it where there is none to be seen. */
  waited: fc.boolean(),
});
type Turn = typeof turn extends fc.Arbitrary<infer Of> ? Of : never;
const WORKING = "• Working (3s • esc to interrupt)\n\n› Ask Codex to do anything\n\n  gpt-6 high · /shop\n", RESTING = "■ The stream broke off\n\n› Ask Codex to do anything\n\n  gpt-6 high · /shop\n";
/** A record is looked at in each of the first four readings under a mark of the runtime's, and then after five. */
const FIRST = 4, LATE = 5;

/** What is so at a reading, and what the runtime says then. */
interface At { word: Status | "error"; mark: number; nth: number; goesOn: boolean; counts: boolean; lost: boolean }
interface Row { status: Status; failed: boolean; said: string | undefined }
const NOTHING: Row = { status: "unknown", failed: false, said: undefined };

let made = 0;
it("tells that a turn of Codex's is over, and that it failed and why, once its record says so, whatever the runtime calls it then and whichever of the two comes first, and never while the turn goes on (#5444)", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom("herdr" as const, "herdr-core" as const), fc.array(turn, { minLength: 1, maxLength: 2 }), fc.option(end), fc.constantFrom<Status>("idle", "unknown"), async (kind, turns, earlier, first) => {
    const record = join(root, `rollout-${++made}.jsonl`), lines: { at: number; text: string }[] = [], all: At[] = [], isCore = kind === "herdr-core";
    const add = (from: number, at: number, type: string, payload: object): void => void lines.push({ at, text: `${JSON.stringify({ timestamp: new Date(START + from * 1_000).toISOString(), type, payload })}\n` });
    const message = (role: "user" | "assistant", text: string, phase?: string): object => ({ type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }], ...phase && { phase } });
    /** Each turn that the record has, with when it ended, and when its beginning and its end are there: one line after the other, however late. */
    const written: { nth: number; end: End; to: number; begun: number; over: number }[] = [];
    const writes = (nth: number, end: End, from: number, begins: number, to: number, ends: number): void => {
      const begun = Math.max(begins, written.at(-1)?.over ?? 0), over = Math.max(ends, begun);
      written.push({ nth, end, to, begun, over });
      add(from, begun, "event_msg", { type: "task_started", turn_id: `${nth}` });
      add(from, begun, "response_item", message("user", `Do ${nth}`));
      add(from, begun, "response_item", message("assistant", `On ${nth}.`, "commentary"));
      if (end === "answers") add(to, over, "response_item", message("assistant", `Did ${nth}.`, "final_answer"));
      add(to, over, "event_msg", end === "is stopped" ? { type: "turn_aborted", turn_id: `${nth}`, reason: "interrupted" } : { type: "task_complete", turn_id: `${nth}`, last_agent_message: null, ...end === "fails" && { error: { message: `The stream of ${nth} broke off`, codex_error_info: "other" } } });
    };
    if (earlier) writes(-1, earlier, -60, 0, -50, 0);
    let mark = 0, word: At["word"] = isCore ? "idle" : first;
    const reads = (now: At["word"] | "counts", nth: number, goesOn: boolean, lost = false): void => {
      const says = now === "counts" ? "unknown" : now;
      if (says !== word) { word = says; mark += 1; }
      all.push({ word, mark, nth, goesOn, counts: now === "counts", lost: lost && word === "unknown" });
    };
    for (let i = 0; i < 2; i++) reads(word, -1, false);
    for (const [nth, { works, end, rests, word: calls, heard, begun, noted, opens, lost, waited }] of turns.entries()) {
      const from = all.length, to = from + works.length, isNext = nth > 0 && turns[nth - 1]!.rests === 0;
      // it had it at work, though nobody may have read that, unless it knew nothing before either
      const isNoticed = !(isNext && waited) && (word !== "unknown" || works.includes("working"));
      // what waited is written with the end before it. Each beginning is there before its turn is over
      writes(nth, end, from, from + (isNext && !isNoticed ? 0 : Math.min(begun, works.length - 1)), to, to + Math.min(noted, rests + (turns[nth + 1]?.works.length ?? Infinity) - 1));
      if (isNoticed) mark += 1;
      for (const now of works) reads(isCore && now !== "blocked" ? "working" : now, nth, true);
      for (let i = 0; i < rests; i++) reads(i === opens ? "blocked" : i < heard ? "working" : isCore ? OWN[end] : calls, nth, false, i === lost);
    }

    let reading = 0, looked = -1;
    const asked: Promise<unknown>[] = [], now = (): At => all[reading]!, statusOf = ({ word }: At): Status => word === "error" ? "idle" : word;
    const read = (): Reading => {
      const { word, mark, nth, goesOn } = now(), at = all.findIndex((one) => one.mark === mark), labels = { "herdr.seen": `${looked + 1}` };
      if (isCore) return { version: "0.1.23", ...arrange([{ address: "p", state: "live", cwd: root, turn: nth + Number(!goesOn && word !== "working"), labels, status: { app: "codex", state: word }, status_ms: START + at * 1_000, records: {} }], null, []) };
      return {
        version: "0.9.3", workspaces: [{ kind: "workspace", id: "w", name: "shop", panes: ["p"], tabs: ["t"] }], tabs: [{ kind: "tab", id: "t", name: null, shape: { pane: "p" }, alone: null }], marks: new Map([["p", `${mark}`]]),
        panes: [{ kind: "pane", id: "p", agent: { id: "codex", name: "Codex" }, status: statusOf(now()), given: "Shop", titled: null, terminal: "1", folder: root }],
      };
    };
    const screen = async (): Promise<string> => now().counts ? WORKING : RESTING;
    const runtime = { kind, read: async () => read(), screen, seen: async () => { looked = now().nth; return isCore; } } as unknown as Runtime, chats = new Chats(runtime), last = chats.last.bind(chats);
    chats.find = async () => ({ terminal: "", folder: root, processes: [], agent: codex, program: undefined, chat: now().lost ? null : { record, conversation: "one", records: codex.records!, agrees: true, sure: true } });
    chats.called = async () => null;
    chats.last = (...of) => { const told = last(...of); asked.push(told); return told; };
    const look = async () => ({ state: { agent: "codex", status: statusOf(now()), mark: `${now().mark}`, since: null }, agent: codex, screen: await screen(), question: null });
    const list = new List(runtime, "desk", 1_000, chats, { look, settled: look, writing: new Set(), stopped: new Set() } as unknown as Questions);
    const tells = async (): Promise<Row> => {
      // what the first look finds is told with the next one
      for (let look = 0; look < 2; look++) {
        await list.refresh();
        while (asked.length > 0) { await Promise.allSettled(asked.splice(0)); await new Promise((done) => { setImmediate(done); }); }
      }
      const { status, failed = false, said } = list.pane("p")!;
      return { status, failed, said };
    };

    writeFileSync(record, "");
    /** When it was at work last as far as the list knows, and in which turn; null where the runtime has said since that it rests, or where that was never so. `from`: since when without a break. */
    let worked: { at: number; nth: number } | null = null, from = 0, rested = 0;
    const ends = ({ nth, end }: (typeof written)[number]): Omit<Row, "status"> => ({ failed: end === "fails", said: end === "fails" ? `The stream of ${nth} broke off` : end === "answers" ? `Did ${nth}.` : `On ${nth}.` });
    /** Where the record is not found, what is known stays as long as the runtime tells nothing new. */
    const found = (at: number): number => all[at]!.lost && all[at - 1]!.mark === all[at]!.mark ? at - 1 : at;
    /** How the turn that began last in the record at a reading ended there, where that is not one from before it was at work. */
    const over = (at: number): (typeof written)[number] | undefined => {
      const last = written.findLast(({ begun }) => begun <= at);
      return last && !all[at]!.lost && last.over <= at && last.nth >= (worked?.nth ?? -1) ? last : undefined;
    };
    for (; reading < all.length; reading++) {
      setSystemTime(START + reading * 1_000);
      for (const { text } of lines.filter(({ at }) => at === reading)) appendFileSync(record, text);
      const row = await tells(), { nth, goesOn, counts, mark } = now(), word = statusOf(now()), told = over(found(reading));
      const done = (of: number): Status => looked >= of && of >= 0 ? "idle" : "done";
      if (word === "working" || counts) {
        expect(row).toEqual({ ...NOTHING, status: "working" });
        // it began after the last end that was told
        expect(list.pane("p")!.since ?? Infinity).toBeGreaterThan(rested);
        if (worked?.at !== reading - 1 || all[reading - 1]!.mark !== mark) from = reading;
        worked = { at: reading, nth };
      }
      else if (word === "blocked") {
        expect(row).toEqual({ ...NOTHING, status: "blocked" });
        if (goesOn && !worked) { worked = { at: reading, nth }; from = reading; }
      }
      else if (word !== "unknown") {
        const status = nth < 0 || word === "idle" && !isCore ? "idle" : done(nth);
        // the runtime may be sooner than the record, and herdr-core has Codex's own word that it failed
        expect(row).toEqual(told ? { status, ...ends(told) } : { status, failed: now().word === "error", said: row.said });
        worked = null;
      }
      // of one that nobody saw at work nothing need be told, and nothing may be while it works
      else if (!worked) expect(told && !goesOn ? [NOTHING, { status: done(told.nth), ...ends(told) }] : [NOTHING]).toContainEqual(row);
      else {
        // a look that finds no record is made up for by the next one
        const isNew = reading - all.findIndex((one) => one.mark === mark) < FIRST, late = all.slice(reading - LATE + 1, reading + 1).some(({ lost }) => lost) ? 2 * LATE : LATE, right: Row[] = !isNew && reading - worked.at < late ? [NOTHING] : [];
        for (let at = found(Math.max(worked.at + 1, isNew ? reading : reading - late + 1)); at <= found(reading); at++) {
          const told = over(at);
          if (told) right.push({ status: done(told.nth), ...ends(told) });
          // the runtime said anew that it works though that end was there: the next turn may have begun, and the record has that in a moment
          if (!told || (told.to <= from && at - from < LATE)) right.push(NOTHING);
        }
        expect(right).toContainEqual(row);
      }
      if (row.status === "done" || row.status === "idle") rested = list.pane("p")!.since ?? rested;
      if (told && !goesOn && row.status === "done" && nth >= 0 && reading - told.over === turns[nth]!.seen) {
        await list.seen("p", list.pane("p")!.since ?? null);
        expect(await tells()).toEqual({ ...row, status: "idle" });
      }
    }
  }), { numRuns: 60, examples: ([
    [[{ end: "fails" }]], [[{}]],
    // the record ends with an earlier failure while the next turn has only begun
    [[{ works: ["working", "unknown", "unknown", "working"], begun: 3 }], "fails"],
    // the runtime tells nothing of the next turn, or only Codex's own line does, for a moment
    [[{ end: "fails" }, { works: Array(8).fill("unknown") }]], [[{ end: "fails" }, { works: ["unknown", "counts", "unknown", "unknown", "unknown"], begun: 3 }]],
    // nobody noticed the turn that failed, and the record ends with that while the next one has only begun
    [[{ end: "fails", works: ["unknown"] }, { works: ["working", "unknown", "unknown", "working"], begun: 3 }], null, "unknown"],
    // nobody saw a rest between two turns, and the record does not have the later one yet, or what waited, together with the end before it
    [[{ end: "fails", rests: 0 }, { works: ["working", "unknown", "unknown"], begun: 2 }]], [[{ end: "fails", rests: 0, noted: 1 }, { works: ["working", "unknown", "unknown"], waited: true }]],
    // the runtime tells nothing as the next turn begins, and only then that it works
    [[{ rests: 0 }, { works: ["unknown", "unknown", "working"], begun: 1 }]], [[{ end: "fails", word: "done" }, { works: ["unknown", "unknown", "working"], begun: 2 }]],
    // a turn seems to begin anew that is just over
    [[{ end: "fails", works: ["working", "unknown"], heard: 1 }]],
    // it was only ever seen to ask
    [[{ end: "fails", works: ["blocked"] }]],
    // somebody opens a dialog where one has failed, and as that is gone the record is not found for a moment
    [[{ end: "fails", opens: 6, lost: 7 }]],
  ] satisfies [Partial<Turn>[], (End | null)?, Status?][]).map(([turns, earlier, first]): ["herdr", Turn[], End | null, Status] => ["herdr", turns.map((more) => ({ works: ["working", "working"], rests: 10, end: "answers", word: "unknown", heard: 0, begun: 0, noted: 0, opens: null, seen: 5, lost: null, waited: false, ...more })), earlier ?? null, first ?? "idle"]) });
});

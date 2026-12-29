import { expect, it } from "bun:test";
import * as v1 from "./v1.ts";
import { Commands, type Entry, entitiesIn, entriesIn, Event, limitIn, type Limit, type Pane, type Pc, type Question, Receipt, type Tab, type Workspace } from "./v1.ts";

/** What an older version is told, with a word for each that only a newer one has: what it stands in is still there. */
it("keeps all that a newer PC tells of in the list, and passes over kinds of things and fields it does not know", () => {
  const pane: Pane = { kind: "pane", id: "p", agent: null, status: "idle", title: "shop", folder: "/shop" }, pin = { kind: "pane" as const, id: "p" }, far = { id: "far", name: "far" };
  const desk: Pc = { kind: "pc", name: "desk", runtime: "herdr", version: "9", problem: null, workspaces: ["w"], others: [far], pins: [pin] };
  const pull = { number: 1, url: "https://github.com/me/shop/pull/1", title: "Till", state: "open" as const }, week = { span: "week" as const, of: null, used: 0.5, resets: null };
  const shop: Workspace = { kind: "workspace", id: "w", name: "shop", panes: ["p", "q"], tabs: ["t"], pulls: [pull] };
  const limit: Limit = { kind: "limit", id: "l", agent: "claude", account: "sam", plan: null, read: 1, windows: [week], extra: null, problem: null };
  expect(entitiesIn([{ kind: "weather", id: "1" }, { ...pane, mood: "good" }, desk, shop, limit])).toEqual([pane, desk, shop, limit]);
  expect(entitiesIn([
    { ...pane, status: "dancing", finish: "danced" }, { ...desk, runtime: "tmux", others: [{ ...far, update: "waits" }], pins: [{ kind: "file", id: "f" }, pin] },
    { ...shop, worktrees: "lends", pulls: [{ ...pull, state: "queued" }] }, { ...limit, problem: "on strike", windows: [{ ...week, span: "year" }] },
  ])).toEqual([{ ...pane, status: "unknown" }, { ...desk, runtime: "tmux" }, { ...shop, pulls: [{ ...pull, state: "other" }] }, { ...limit, problem: "failed", windows: [{ ...week, span: "other" }] }]);
  // the panes of a tab can be opened however they stand, and nobody changes that from here
  const tab: Tab = { kind: "tab", id: "t", name: "till", shape: { split: "right", share: 0.5, first: { pane: "p" }, second: { pane: "q" } }, alone: null };
  for (const shape of [{ stack: [{ pane: "p" }, { pane: "q" }], front: 1 }, { ...tab.shape, split: "over" }]) expect(entitiesIn([{ ...tab, shape }])).toEqual([{ ...tab, fixed: true }]);
});

it("lets nobody answer a question of a newer PC that is made otherwise, but says that it is there", () => {
  const asked: Question = { kind: "question", id: "q", pane: "p", asked: 1, text: "How loud?", about: null, options: [{ id: "1", label: "Loud", detail: null }], many: false, write: true };
  const unread: Question = { ...asked, options: [], write: false };
  expect(entitiesIn([asked, { ...asked, options: { from: 0, to: 10 } }, { ...asked, many: "ranked" }])).toEqual([asked, unread, unread]);
  // whether one may go on without an answer is told or not, and no word for it takes the question along
  expect(entitiesIn([{ ...asked, optional: true }])).toEqual([{ ...asked, optional: true }]);
  const request = crypto.randomUUID();
  expect(Receipt.parse({ request, result: "gone", now: { ...asked, options: { from: 0, to: 10 } } })).toEqual({ request, result: "gone", now: null });
  // nothing was typed, for whatever reason
  expect(Receipt.parse({ request, result: "refused", why: "asleep" })).toEqual({ request, result: "refused", why: "failed" });
});

it("keeps the place of an entry of a newer PC in the chat, with its words", () => {
  const said = { type: "text", id: "a", at: 1, text: "Done" } as const;
  expect(entriesIn([said, { type: "drawing", id: "b", at: 2, text: "A till" }, { type: "sound", id: "c", seconds: 3 }, { type: "note", id: "d", at: 4, text: "It rains", of: "weather" }, { type: "nothing" }]))
    .toEqual([said, { type: "note", id: "b", at: 2, text: "A till" }, { type: "note", id: "c", at: null, text: "" }, { type: "note", id: "d", at: 4, text: "It rains" }]);
  // that it did not end well is known, in whatever way
  expect(entriesIn([{ type: "note", id: "e", at: 5, text: "", of: "task", ended: "abandoned" }])).toEqual([{ type: "note", id: "e", at: 5, text: "", of: "task", ended: "failed" }]);
  const clear = { name: "clear", about: "Empties it" };
  expect(Commands.parse({ commands: [clear, { ...clear, sign: "@" }] })).toEqual({ commands: [clear] });
  expect(Event.parse({ type: "away", pc: "far", why: "on holiday" })).toEqual({ type: "away", pc: "far", why: "off" });
});

/** The lists of words in a shape of which another word takes along what it stands in. */
function brittle(shape: unknown, seen = new Set<unknown>(), name = ""): string[] {
  if (typeof shape !== "object" || shape === null || seen.has(shape)) return [];
  seen.add(shape);
  const def = (shape as { _zod?: { def: { type: string; entries?: object; values?: unknown[] } } })._zod?.def;
  if (def?.type === "enum") return [Object.values(def.entries!).join()];
  // one word alone is a list too, but for those that say what a thing is
  if (def?.type === "literal" && typeof def.values![0] === "string" && !["kind", "type", "result"].includes(name)) return def.values!.map(String);
  if (def?.type === "lazy") return [];
  return Object.entries(def ?? shape).flatMap(([part, of]) => brittle(of, seen, def || /^\d+$/.test(part) ? name : part));
}
it("has no list of words, in all that a PC tells, that a newer PC could not make longer", () => {
  // a request is another thing: it is refused where a word in it is not known. And a tab is read again by `entitiesIn`
  const told = { Event: v1.Event, Entity: v1.Entity, Receipt: v1.Receipt, Entry: v1.Entry, Chat: v1.Chat, Models: v1.Models, AsideAnswer: v1.AsideAnswer, Commands: v1.Commands, Finds: v1.Finds, Work: v1.Work, Detail: v1.Detail, Worktrees: v1.Worktrees, Changed: v1.Changed, Agents: v1.Agents, Conversations: v1.Conversations, Begun: v1.Begun, TerminalWord: v1.TerminalWord, BrowserWord: v1.BrowserWord, Folder: v1.Folder, Changes: v1.Changes, Load: v1.Load, Notices: v1.Notices, Alert: v1.Alert };
  expect(Object.entries(told).flatMap(([name, shape]) => brittle(shape).map((words) => `${name}: ${words}`))).toEqual(["Entity: right,down"]);
  expect(brittle(v1.Pin)).toEqual(["workspace,pane"]);
});

it("tells the limit a chat ends with, past what its program notes, and none after a word, a stop, an answer or another error", () => {
  const limit = { type: "note", id: "l", at: 1, text: "You've hit your limit", failed: true, limit: { opens: 2 } } as const, note = (more: object): Entry => ({ type: "note", id: "n", at: 2, text: "", ...more });
  for (const last of [note({}), note({ of: "task" }), note({ of: "summary" }), { type: "files", id: "f", at: 2, changed: ["a.ts"] }] satisfies Entry[]) expect(limitIn([limit, last])).toEqual(limit);
  // Pi writes a turn that somebody stopped down as one that failed
  for (const last of [note({ of: "stop" }), note({ of: "session" }), note({ failed: true, text: "Operation aborted" }), { type: "user", id: "u", at: 2, text: "Go on", files: [] }, { type: "text", id: "t", at: 2, text: "Done" }] satisfies Entry[]) expect(limitIn([limit, last])).toBeUndefined();
});

it("takes what is done with a page only within its bounds, and tells of it what a newer PC tells, but for a word it does not know", () => {
  const reads = (word: object): boolean => v1.BrowserInput.safeParse(word).success, held = ["alt", "ctrl", "shift", "command"], room = { width: 700, height: 800, sharpness: 1.25 };
  const pointer = { type: "pointer", do: "down", x: 0, y: 1, buttons: 1 }, wheel = { type: "wheel", x: 0, y: 0, across: 0, down: -10_000 }, key = { type: "key", do: "down", key: "a", code: "KeyA", number: 65 };
  for (const word of [{ type: "open", url: "example.com" }, ...["take", "give", "close", "back", "forward", "reload", "there"].map((type) => ({ type })), pointer, { ...pointer, button: 4, clicks: 3, held }, wheel, key, { ...key, held, mac: true, again: true }, { ...key, code: "" }, { type: "text", text: "" }, { type: "composing", text: "ㅎ" }, { type: "copy", n: 1 }, { type: "size", ...room }, { type: "seen", frames: 3 }, { type: "answer", dialog: "7", accept: false }, { type: "answer", dialog: "7", accept: true, text: "" }, { type: "pick", pick: "8" }, { type: "pick", pick: "8", value: "" }, { type: "read", note: "9" }]) expect([word, reads(word)]).toEqual([word, true]);
  for (const word of [
    {}, { type: "evaluate", script: "1" }, { type: "open" }, { type: "open", url: "" }, { type: "open", url: "a".repeat(2_049) },
    { ...pointer, x: -0.1 }, { ...pointer, y: 1.1 }, { ...pointer, x: "0" }, { ...pointer, x: Infinity }, { ...pointer, do: "drag" }, { ...pointer, button: 5 }, { ...pointer, buttons: 32 }, { ...pointer, clicks: 0.5 }, { ...pointer, held: [...held, "alt"] }, { ...pointer, held: ["hyper"] },
    { ...wheel, down: -10_001 }, { ...wheel, across: NaN }, { ...key, key: "" }, { ...key, key: "a".repeat(33) }, { ...key, code: "a".repeat(33) }, { ...key, number: 256 }, { ...key, again: false },
    { type: "text", text: "a".repeat(100_001) }, { type: "composing" }, { type: "copy" }, { type: "size", ...room, width: 4_001 }, { type: "size", ...room, height: 0 }, { type: "size", ...room, sharpness: 0 }, { type: "seen", frames: 0.5 },
    { type: "answer", accept: true }, { type: "answer", dialog: "7" }, { type: "answer", dialog: "a".repeat(101), accept: true }, { type: "answer", dialog: "7", accept: true, text: "a".repeat(100_001) },
    { type: "pick", value: "1" }, { type: "pick", pick: "8", value: 1 }, { type: "pick", pick: "8", value: "1".repeat(101) }, { type: "read" }, { type: "read", note: "9".repeat(101) },
  ]) expect([word, reads(word)]).toEqual([word, false]);
  // an address says it all in letters
  expect(v1.BrowserQuery.parse({ viewer: "v", width: "700", height: "800", sharpness: "1.25", more: "1" })).toEqual({ viewer: "v", ...room });
  const page = { url: "https://example.com/", title: "Example", loading: false, back: false, forward: false, taken: false, driven: true };
  expect(v1.BrowserWord.parse({ type: "page", uses: true, page: { ...page, colour: "red" } })).toEqual({ type: "page", uses: true, page });
  expect(v1.BrowserWord.parse({ type: "failed", why: "tired" })).toEqual({ type: "failed", why: "failed" });
  // what a page asks in a way of its own is asked as a yes or no
  const dialog = { id: "7", from: "example.com", says: "Really?" };
  expect(v1.BrowserWord.parse({ type: "page", uses: true, page: { ...page, dialog: { ...dialog, kind: "slider", colour: "red" } } })).toMatchObject({ page: { dialog: { ...dialog, kind: "confirm" } } });
  // and what is chosen in one is written
  const pick = { id: "8", x: 0, y: 0.5, width: 0.1, height: 0.1, value: "half past nine" };
  expect(v1.BrowserWord.parse({ type: "page", uses: true, page: { ...page, pick: { ...pick, kind: "clock" } } })).toMatchObject({ page: { pick: { ...pick, kind: "text" } } });
  // what it did that only a newer one has words for is not said
  const note = { id: "9", name: "a.zip", most: 5 };
  expect(["large", "moved"].map((kind) => { const word = v1.BrowserWord.parse({ type: "page", uses: true, page: { ...page, note: { ...note, kind } } }); return word.type === "page" && word.page?.note; })).toEqual([{ ...note, kind: "large" }, { ...note, kind: undefined }]);
});

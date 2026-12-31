import { afterAll, afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { join } from "node:path";
import { createContext, Script } from "node:vm";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import type { Alert, Entity, Pane } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import type { Pcs } from "./pcs.ts";
import { settingsPage } from "./settings.fixture.ts";

const page = settingsPage(), heard = new Set<(event: { data: unknown }) => void>();
let tray: ReturnType<typeof device>;
Object.assign(globalThis, { Notification: { permission: "granted" }, PushManager: class {} });
Object.assign(navigator, { locks: {}, serviceWorker: { getRegistration: async () => tray.registration, addEventListener: (_: string, hear: (event: { data: unknown }) => void) => { heard.add(hear); } } });
const { News } = await import("./news.ts");
const worker = new Script(await Bun.file(join(import.meta.dir, "sw.js")).text());

// the same answer without a thread of its own, which no fake clock waits for
const digest = spyOn(crypto.subtle, "digest").mockImplementation((async (_: string, bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest().buffer) as never);
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });
afterAll(() => { digest.mockRestore(); page.restore(); });

type Browser = "one for each tag" | "each for itself";
/** An iPhone closes none that has only just come, and says nothing of that. */
const REFUSES_MS = 30_000;
interface Up { tag: string; data: { mark: string; shown?: string }; at: number; closed: boolean }
/** A device with the real worker, whose alerts outlive the page. A handle from before closes what has its tag by now, but on an iPhone, which goes by no tag. */
function device(browser: Browser) {
  const all: Up[] = [], handlers: Record<string, (event: object) => void> = {}, isPhone = browser === "each for itself";
  const standing = (tag?: string): Up[] => all.filter((one) => !one.closed && (tag === undefined || one.tag === tag));
  const registration = {
    scope: "", active: {},
    getNotifications: async ({ tag }: { tag?: string } = {}) => {
      const now = standing(tag).map((one) => ({ tag: one.tag, data: one.data, close: () => { for (const up of isPhone ? [one] : standing(one.tag)) if (!isPhone || Date.now() - one.at >= REFUSES_MS) up.closed = true; } }));
      if (tag === undefined) await made.crosses();
      return now;
    },
    showNotification: async (_: string, { tag, data }: Pick<Up, "tag" | "data">) => { if (!isPhone) for (const old of standing(tag)) old.closed = true; all.push({ tag, data, at: Date.now(), closed: false }); },
  };
  const self = {
    addEventListener: (name: string, handler: (event: object) => void) => { handlers[name] = handler; }, registration,
    clients: { matchAll: async () => [{ url: "https://pc/", visibilityState: "visible", postMessage: (data: unknown) => { for (const hear of heard) hear({ data }); } }] },
  };
  worker.runInContext(createContext({ self, URL, crypto, setTimeout, location: { origin: "https://pc" }, caches: { open: async () => ({}) } }));
  /** What comes while the page has a list of them in its hands. */
  let meanwhile: (() => Promise<void>) | undefined;
  const made = { registration, standing, last: (tag: string): Up => all.findLast((one) => one.tag === tag)!, push: (alert: Alert): Promise<unknown> => { let done: Promise<unknown> = Promise.resolve(); handlers["push"]!({ data: { json: () => alert }, waitUntil: (all: Promise<unknown>) => { done = all; } }); return done; }, cross: (comes: () => Promise<void>): void => { meanwhile = comes; }, crosses: async (): Promise<void> => { const comes = meanwhile; meanwhile = undefined; await comes?.(); } };
  return made;
}

/** What a pane does. As long as it is this very one, what was told of it stands. */
interface Does { is: "works" | "asks" | "hands" | "rests" | "failed" | "read" | "a shell" | "gone"; words: string; no: number; looked?: true }
const PLACES = [["", "a"], ["", "b"], ["/pc/mini", "a"]] as const, PCS = ["", "/pc/mini"] as const;
const markOf = ({ is, words, no }: Does): string | null => is === "asks" ? new Bun.CryptoHasher("sha256").update(JSON.stringify([words, null, ["Yes", "No"]])).digest("base64url").slice(0, 16) : is === "hands" ? `page ${no}` : is === "rests" ? "finished" : is === "failed" ? "failed" : null;

type Step =
  /** The PC sends what a pane calls for now, and that comes at once, just as the page looks at the others, or is `late`: on its way until something else says so. */
  | { does: Does["is"]; at: number; words: string; sent: "at once" | "as it looks" | "late" | "never" }
  | { comes: true } | { looks: number } | { waits: number }
  /** For a moment the PC says less of a pane than it knows. */
  | { dims: number; as: "unknown" | "blocked" }
  /** `anew`: its Ovis was started again, which has other ids for the questions, and sees some only at its second look. */
  | { away: number } | { back: number } | { anew: number }
  /** The page stands still, and its clock goes on. */
  | { sleeps: number } | { wakes: true } | { loads: true };

const place = fc.constantFrom(0, 0, 0, 1, 2), pc = fc.constantFrom(0, 0, 1);
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 8, arbitrary: fc.record({ does: fc.constantFrom<Does["is"]>("works", "asks", "asks", "asks", "hands", "rests", "rests", "failed", "failed", "a shell", "gone"), at: place, words: fc.constantFrom("Push?", "Merge?", "Push?\nOnce more?"), sent: fc.constantFrom("at once" as const, "at once" as const, "at once" as const, "as it looks" as const, "late" as const, "never" as const) }) },
  { weight: 2, arbitrary: fc.record({ looks: place }) },
  { weight: 3, arbitrary: fc.record({ dims: place, as: fc.constantFrom("unknown" as const, "blocked" as const) }) },
  { weight: 2, arbitrary: fc.record({ waits: fc.integer({ min: 1, max: 40 }) }) },
  { weight: 3, arbitrary: fc.constantFrom<Step>({ comes: true }, { wakes: true }, { loads: true }) },
  { weight: 4, arbitrary: fc.oneof(fc.record({ away: pc }), fc.record({ back: pc }), fc.record({ anew: pc })) },
  { weight: 1, arbitrary: fc.record({ sleeps: fc.integer({ min: 5, max: 60 }) }) },
);

const { setImmediate: idle } = globalThis;
/** Until all that was begun is done, but for what waits for the clock. */
const turns = (): Promise<void> => new Promise((done) => { idle(done); });

async function live(browser: Browser, steps: readonly Step[]): Promise<void> {
  heard.clear();
  tray = device(browser);
  let no = 0, run = 0, changed = new Set<() => void>(), sleeps = false;
  const truth: Does[] = PLACES.map(() => ({ is: "works", words: "", no: 0 })), dim = new Map<number, Pane["status"]>(), cold = new Set<string>(), away = new Set<string>(), views = new Map<string, PcView>();
  const late: (() => Promise<void>)[] = [], told: { of: Does; at: number; up: Up }[] = [];

  /** The PC at `address` as it tells of itself now. */
  const viewOf = (address: string): PcView => {
    const entities = new Map<string, Entity>([["pc", { kind: "pc", name: address, runtime: "herdr", version: "1", problem: null, workspaces: [], ...address === "" && { others: [{ id: "mini", name: "Mini" }] } }]]);
    for (const [i, [on, id]] of PLACES.entries()) {
      const { is, words, no: at, looked } = truth[i]!, has = dim.get(i);
      if (on !== address || is === "gone") continue;
      const asks = is === "asks" && !has && !cold.has(address), status = has ?? (asks || is === "hands" ? "blocked" : is === "asks" || is === "rests" ? "done" : is === "failed" ? looked ? "idle" : "done" : is === "read" ? "idle" : is === "a shell" ? "unknown" : "working");
      entities.set(`pane:${id}`, { kind: "pane", id, title: id, folder: "/", agent: is === "a shell" ? null : { id: "claude", name: "Claude" }, status, since: at, ...is === "failed" && !has && { failed: true }, ...is === "hands" && { handed: { at, reason: "Sign in" } }, ...is === "rests" && cold.has(address) && { previous: true } });
      if (asks) entities.set(`question:${id}`, { kind: "question", id: `${run} ${at}`, pane: id, asked: at, text: words, about: null, options: ["Yes", "No"].map((label) => ({ id: label, label, detail: null })), many: false, write: false });
    }
    return { id: address ? "mini" : null, address, name: address, connection: away.has(address) ? "lost" : "live", brief: false, seen: Date.now(), watch: false, entities };
  };
  const tell = (address?: string): void => {
    if (sleeps) return;
    for (const one of PCS) if (address === undefined || one === address) views.set(one, away.has(one) ? { ...views.get(one) ?? viewOf(one), connection: "lost" } : viewOf(one));
    for (const tell of changed) tell();
  };
  /** Time goes by, and each PC says at least every three seconds that it is there. */
  const pass = async (seconds: number): Promise<void> => {
    for (let i = 0; i < seconds; i++) {
      if (!sleeps && i % 3 === 0) for (const [address, view] of views) if (!away.has(address)) view.seen = Date.now();
      if (sleeps) jest.setSystemTime(Date.now() + 1_000); else jest.advanceTimersByTime(1_000);
      await turns();
    }
  };
  const load = (): void => {
    jest.clearAllTimers();
    [changed, sleeps] = [new Set(), false];
    heard.clear();
    tell();
    const all = { views: () => [...views.values()], latest: () => [...views.values()], subscribe: (hear: () => void) => { changed.add(hear); return () => { changed.delete(hear); }; }, each: (hear: () => void) => { changed.add(hear); } };
    new News(all as unknown as Pcs, { items: () => [], subscribe: () => () => {} } as never, () => {}, null, [], undefined);
    tell();
  };
  const wake = async (): Promise<void> => {
    if (!sleeps) return;
    sleeps = false;
    // its timers may be the first to go on, before it hears that its line was cut meanwhile
    jest.advanceTimersByTime(3_000);
    await turns();
    for (const [address, view] of views) views.set(address, { ...view, connection: "lost" });
    for (const tell of changed) tell();
    await turns();
    tell();
  };
  /** The last alert of a pane stands for as long as the pane does what it told of. */
  const check = (when: string): void => {
    for (const [i, of] of truth.entries()) {
      const last = told.findLast(({ at }) => at === i);
      if (last?.of === of) expect(`${when}: ${last.up.closed ? "closed" : "stands"}`).toBe(`${when}: stands`);
    }
  };

  load();
  await pass(3);
  for (const one of steps) {
    if ("does" in one) {
      const { at } = one, of: Does = truth[at] = { is: one.does, words: one.words, no: ++no }, mark = markOf(of), [address, pane] = PLACES[at]!, tag = address ? `mini ${pane}` : pane;
      tell(address);
      const alert: Alert | null = mark === null ? null : { kind: "call", language: "en", tag, mark, ...address && { pc: "mini" }, pane, title: pane, text: of.words, ...of.is === "asks" && { question: `${run} ${of.no}`, buttons: [] } };
      const comes = async (): Promise<void> => { if (alert) { await tray.push(alert); told.push({ of, at, up: tray.last(tag) }); } };
      if (one.sent === "late") late.push(comes); else if (one.sent === "as it looks") { await tray.crosses(); tray.cross(comes); } else if (one.sent === "at once") await comes();
    } else if ("looks" in one) {
      const now = truth[one.looks]!;
      if (now.is === "rests") truth[one.looks] = { is: "read", words: "", no: now.no }; else if (now.is === "failed") now.looked = true;
      tell(PLACES[one.looks]![0]);
    } else if ("comes" in one) await late.shift()?.();
    else if ("waits" in one) await pass(one.waits);
    else if ("dims" in one) {
      const was = truth[one.dims]!;
      if (one.as === "unknown" ? ["asks", "rests", "failed"].includes(was.is) : was.is === "asks") { dim.set(one.dims, one.as); tell(PLACES[one.dims]![0]); await pass(1); dim.delete(one.dims); tell(PLACES[one.dims]![0]); }
    } else if ("away" in one) { away.add(PCS[one.away]!); tell(PCS[one.away]!); }
    else if ("back" in one) { if (away.delete(PCS[one.back]!)) tell(PCS[one.back]!); }
    else if ("anew" in one) {
      const address = PCS[one.anew]!;
      away.add(address);
      tell(address);
      await pass(1);
      run += 1;
      away.delete(address);
      cold.add(address);
      tell(address);
      await pass(1);
      cold.delete(address);
      tell(address);
    } else if ("sleeps" in one) { sleeps = true; await pass(one.sleeps); }
    else if ("wakes" in one) await wake();
    else if ("loads" in one) load();
    await pass(1);
    check(JSON.stringify(one));
  }
  // somebody opens it, all PCs are there, and what was on its way has come
  await wake();
  for (const address of [...away]) { away.delete(address); tell(address); }
  for (const comes of [tray.crosses, ...late]) await comes();
  await pass(70);
  check("at the end");
  const now = new Map(PLACES.map(([address, pane], i) => [address ? `mini ${pane}` : pane, truth[i]!]));
  expect(tray.standing().filter(({ tag, data }) => data.mark !== markOf(now.get(tag)!)).map(({ tag, data }) => `${tag}: ${data.mark}, and it ${now.get(tag)!.is}`)).toEqual([]);
}

test("whatever was asked, answered, finished or closed, in whichever order a device hears of it, the alerts that stand on it are those whose cause still stands (#5459, #7582)", async () => {
  const property = fc.asyncProperty(fc.constantFrom<Browser>("one for each tag", "each for itself"), fc.array(step, { maxLength: 14 }), live);
  const asks = { does: "asks", words: "Push?", sent: "at once" } as const, works = { does: "works", words: "", sent: "never" } as const;
  await fc.assert(property, { numRuns: 500, examples: [
    // answered on another device while the page is open, and as it opens
    ["each for itself", [{ ...asks, at: 0 }, { waits: 5 }, { ...works, at: 0 }]],
    ["one for each tag", [{ ...asks, at: 0 }, { sleeps: 60 }, { ...works, at: 0 }, { loads: true }]],
    // its agent was given more to do
    ["one for each tag", [{ ...asks, does: "rests", at: 1 }, { ...works, at: 1 }]],
    // its pane is closed
    ["one for each tag", [{ ...asks, at: 2 }, { ...works, does: "gone", at: 2 }]],
    // asked while the page sleeps, which wakes with what it knew before
    ["one for each tag", [{ sleeps: 60 }, { ...asks, at: 0 }, { wakes: true }]],
    // it waits still, though its PC does not say so at first
    ["one for each tag", [{ ...asks, at: 0 }, { anew: 0 }]],
    // the next one comes as the one before is to be closed
    ["one for each tag", [{ ...asks, at: 0 }, { ...asks, at: 0, words: "Merge?", sent: "as it looks" }]],
  ] });
});

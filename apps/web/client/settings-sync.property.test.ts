import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { preferencesConflict, type SavedBy, Saves } from "../../../packages/wire/preferences.ts";
import { settingsPage } from "./settings.fixture.ts";

const page = settingsPage(), settings = await import("./settings.ts"), sync = await import("./settings-sync.ts"), brought = await import("./own-themes.ts"), { take } = await import("./taken.ts"), { DEFAULT_REPLIES } = await import("./chat/settings.ts");
const PC = { address: "", watch: false }, realFetch = globalThis.fetch;
const THEMES = await Promise.all(Array.from({ length: 9 }, async (_, i) => {
  const result = await brought.read(new File([JSON.stringify({ name: `Theme ${i}`, dark: Object.fromEntries("0123456789ABCDEF".split("").map((digit) => [`base0${digit}`, digit === "0" ? `#10141${i}` : digit < "8" ? "#e0e4e8" : "#cc8855"])) })], "theme.json"), {});
  if ("error" in result) throw new Error(result.error);
  return result.theme;
}));
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); globalThis.fetch = realFetch; });
afterAll(() => { page.restore(); });

type Kept = Record<string, unknown>;
interface Edit { settings: Kept; expected_revision?: number; by?: SavedBy }
/** An older one knows nothing of whose a save is: it takes all of it or nothing. */
function computer(isOlder: boolean) {
  const saves = new Saves(), pc = {
    revision: 1, settings: { quickReplies: ["Theirs"], agentPermissions: { claude: "plan" }, customThemes: { themes: [], dark: null, light: null } } as Kept,
    changes: (news: Kept, by?: SavedBy): void => { pc.revision += 1; pc.settings = { ...pc.settings, ...news }; saves.changed(Object.keys(news), pc.revision, by); },
    answer: (edit?: Edit): Response => {
      const { settings = {}, expected_revision: expected, by } = edit ?? {}, taken: Kept = by && !isOlder ? saves.taken(settings, by, expected, pc.revision) : expected === undefined || expected === pc.revision ? settings : {};
      if (Object.keys(taken).length > 0) pc.changes(taken, by);
      const now = structuredClone({ revision: pc.revision, settings: pc.settings });
      return Object.keys(taken).length < Object.keys(settings).length ? Response.json(preferencesConflict(now), { status: 409 }) : Response.json(now);
    },
  };
  return pc;
}

const VALUES = { theme: ["light", "dark", "system"], language: ["ko", "ja", "en"], showThinking: [true, false], usageGlance: ["left", "used"], claudeLaunchMode: ["plan", "bypassPermissions"] } as const;
/** A list, a map by agent and the themes that somebody brought along: a page saves all of one, made from what the PC had of it. */
const WHOLE = ["quickReplies", "agentPermissions", "customThemes"] as const;
/** `theirs`: on another device, of which the page is `told` at once or not at all. */
type Step = { sets: keyof typeof VALUES; to: unknown } | { adds: typeof WHOLE[number] } | { theirs: typeof WHOLE[number] | "theme"; told: boolean } | { waits: number } | { hides: true } | { shows: true };
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...Object.keys(VALUES) as (keyof typeof VALUES)[]).chain((sets) => fc.record({ sets: fc.constant(sets), to: fc.constantFrom<unknown>(...VALUES[sets]) })) },
  { weight: 3, arbitrary: fc.record({ adds: fc.constantFrom(...WHOLE) }) },
  { weight: 1, arbitrary: fc.record({ theirs: fc.constantFrom(...WHOLE, "theme" as const), told: fc.boolean() }) },
  { weight: 4, arbitrary: fc.record({ waits: fc.integer({ min: 1, max: 900 }) }) },
  { weight: 3, arbitrary: fc.constantFrom<Step>({ hides: true }, { shows: true }) },
);
const ms = fc.integer({ min: 1, max: 1_500 });
type Way = [there: number, back: number, lost?: "on its way" | "but for its answer"];
/**
 * `goes`: a phone ends the app that was put away without a word, a tab is closed, another page is opened, for which the browser ends what is on its
 * way before it says so, or it stays. `ways`: how long each request in turn takes to the PC and its answer back, so that of two the later one may be
 * there first, and which of them the line loses.
 */
const story = fc.record({
  steps: fc.array(step, { minLength: 1, maxLength: 8 }), goes: fc.constantFrom("ended while hidden" as const, "closed" as const, "closed unseen" as const, "to another page" as const, "stays" as const), isRead: fc.boolean(), isOlder: fc.boolean(),
  ways: fc.array(fc.oneof({ weight: 5, arbitrary: fc.tuple(ms, ms) }, { weight: 1, arbitrary: fc.tuple(ms, ms, fc.constantFrom("on its way" as const, "but for its answer" as const)) }) as fc.Arbitrary<Way>, { minLength: 1, maxLength: 5 }),
});

const turns = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
/** Whether somebody could read meanwhile that something was not saved. */
let told = false;
/** In small steps, for what an answer begins waits by a timer of its own. */
const pass = async (ms: number): Promise<void> => { for (let left = ms; left > 0; left -= 25) { jest.advanceTimersByTime(Math.min(left, 25)); await turns(); told ||= sync.saveStateNow().failed !== null; } };

async function live({ steps, goes, isRead, isOlder, ways }: typeof story extends fc.Arbitrary<infer Story> ? Story : never): Promise<void> {
  await turns();
  page.store.clear();
  for (const all of [settings.all, settings.heard]) for (const key of Object.keys(all)) delete all[key];
  sync.resetSyncForTest();
  jest.clearAllTimers();
  const pc = computer(isOlder), hide = (hidden: boolean): void => { Object.assign(document, { hidden }); document.dispatchEvent(new Event("visibilitychange")); };
  let isGone = false, asked = 0, going = 0, coming = 0, /** The PC has something that the page does not know of. */ isUnheard = false;
  const open = new Set<() => void>();
  /** What is under way as the page ends goes with it, unless it is to outlive that. Each is lost once at most, and nobody can help one that outlives its page. */
  globalThis.fetch = ((_: string, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
    if (isGone) return;
    const [there, back, loses] = ways[asked++ % ways.length]!, lost = asked <= ways.length && (goes === "stays" || !init.keepalive) ? loses : undefined;
    let isOver = false;
    const fails = (): void => { open.delete(fails); if (!isOver && !isGone) reject(new TypeError("Load failed")); isOver = true; };
    if (!init.keepalive) open.add(fails);
    going += 1;
    setTimeout(() => {
      going -= 1;
      if (!init.keepalive && (isGone || isOver)) return;
      if (lost === "on its way") return fails();
      const answer = pc.answer(init.method === "PUT" ? JSON.parse(init.body as string) as Edit : undefined);
      coming += 1;
      setTimeout(() => { coming -= 1; if (lost) { isUnheard = true; return fails(); } open.delete(fails); if (!isOver && !isGone) resolve(answer); isOver = true; }, back);
    }, there);
  })) as typeof fetch;
  const isBusy = (): boolean => { const { saving, retrying } = sync.saveStateNow(); return saving || retrying; };
  const rests = async (): Promise<void> => { do await pass(200); while (going > 0 || (!isGone && (coming > 0 || isBusy()))); };
  hide(false);
  // the list of the PC tells what it has, too, and that is shown
  asked = ways.length;
  if (isRead) { take(structuredClone(pc.settings)); sync.loadPreferences(PC); await rests(); }
  asked = 0;
  told = false;
  /** Of what is chosen for all of a setting, what may stand at the PC: what was chosen here last, or on another device after that. */
  const wanted = new Map<string, unknown[]>(), mine: { of: typeof WHOLE[number]; name: string }[] = [], theirs: typeof mine = [];
  /** An older PC refuses a list, and all that goes with it, for anything that was changed meanwhile, also by the save that was under way. */
  let wasSaving = false, others = 0;
  const leaves = (): void => { wasSaving ||= isUnheard || going + coming > 0; };
  const namesIn = (of: typeof WHOLE[number], all: Kept): string[] => of === "quickReplies" ? all[of] as string[] : of === "agentPermissions" ? Object.keys(all[of] as Kept) : (all[of] as { themes: { id: string }[] }).themes.map(({ id }) => id);
  for (const [i, one] of steps.entries()) {
    // nobody changes anything out of sight
    if (document.hidden && ("sets" in one || "adds" in one)) hide(false);
    if ("sets" in one) { settings.set(one.sets, one.to, PC); wanted.set(one.sets, [one.to]); }
    else if ("adds" in one) {
      const { adds: of } = one, shown = sync.sharedValue(of), name = of === "customThemes" ? THEMES[i]!.id : `mine ${i}`;
      if (of === "customThemes") sync.editThemes(brought.bring(THEMES[i]!), PC);
      else settings.set(of, of === "quickReplies" ? [...shown as string[] | undefined ?? DEFAULT_REPLIES, name] : { ...shown as object, [name]: "on" }, PC);
      mine.push({ of, name });
    } else if ("theirs" in one) {
      const { theirs: of } = one, had = pc.settings[of], name = of === "customThemes" ? THEMES[i]!.id : `theirs ${i}`;
      others += 1;
      if (of === "theme") wanted.get(of)?.push(name); else theirs.push({ of, name });
      pc.changes({ [of]: of === "theme" ? name : of === "quickReplies" ? [...had as string[], name] : of === "agentPermissions" ? { ...had as object, [name]: "plan" } : { ...had as object, themes: [...(had as { themes: object[] }).themes, THEMES[i]!] } });
      if (one.told) take(structuredClone(pc.settings));
    } else if ("waits" in one) await pass(one.waits);
    else { if ("hides" in one) leaves(); hide("hides" in one); }
    await turns();
  }
  if (goes === "to another page") { for (const ends of [...open]) ends(); await pass(400); }
  // of what the line has lost somebody was told, and then it shows what was there before
  const isTold = sync.saveStateNow().failed !== null;
  if (goes !== "stays") {
    if (isTold) for (const key of wanted.keys()) wanted.set(key, [sync.sharedValue(key), pc.settings[key]]);
    leaves();
    if ((goes === "ended while hidden" || goes === "closed") && !document.hidden) hide(true);
    if (goes !== "ended while hidden") globalThis.dispatchEvent(new Event("pagehide"));
    await turns();
    isGone = true;
  }
  await rests();
  // whoever is told that something was not saved tries it again
  for (let tries = 0; goes === "stays" && sync.saveStateNow().failed && tries < 5; tries++) { void sync.retrySave(PC); await rests(); }
  const has = structuredClone(pc.settings);
  expect(theirs.filter(({ of, name }) => !namesIn(of, has).includes(name)).concat(namesIn("quickReplies", has).includes("Theirs") && namesIn("agentPermissions", has).includes("claude") ? [] : [{ of: "quickReplies", name: "Theirs" }])).toEqual([]);
  const isSure = goes === "stays" || !isOlder || (ways.length === 1 && others === 0 && !wasSaving && goes !== "to another page");
  if (isSure) for (const [key, values] of wanted) expect(values).toContain(has[key]);
  // what could not be made from what the PC has goes with the page
  for (const { of, name } of mine) if (goes === "stays" || (isRead && isSure && !isTold && !theirs.some((one) => one.of === of))) expect(namesIn(of, has)).toContain(name);
  if (goes === "stays") expect(sync.saveStateNow()).toMatchObject({ failed: null, saving: false });
}

test("a setting that somebody changed is at the PC, however soon after that the page is hidden, ended or closed and in whichever order its saves come there, and takes nothing away that another device has put (#2487)", async () => {
  const one = { isRead: true, isOlder: false, ways: [[20, 20]] as Way[] };
  await fc.assert(fc.asyncProperty(story, live), { examples: [
    [{ ...one, steps: [{ sets: "theme", to: "dark" }, { waits: 150 }], goes: "ended while hidden" }],
    [{ ...one, steps: [{ sets: "theme", to: "dark" }], goes: "closed" }],
    // the next one is changed while the one before is on its way
    [{ ...one, steps: [{ sets: "theme", to: "dark" }, { waits: 650 }, { sets: "language", to: "ko" }], goes: "ended while hidden", ways: [[400, 400]] }],
    // a list that is refused takes nothing else with it
    [{ ...one, steps: [{ theirs: "quickReplies", told: false }, { adds: "quickReplies" }, { sets: "language", to: "ko" }], goes: "closed" }],
    // brought along before it is known what the PC has
    [{ ...one, isRead: false, steps: [{ theirs: "customThemes", told: false }, { adds: "customThemes" }], goes: "closed" }],
    // what is saved beside a list, or was before it, is there first, as the page is hidden and then closed
    [{ ...one, steps: [{ sets: "theme", to: "dark" }, { adds: "quickReplies" }], goes: "closed", ways: [[900, 20], [900, 20], [20, 20]] }],
    [{ ...one, steps: [{ sets: "theme", to: "dark" }, { waits: 650 }, { adds: "quickReplies" }, { sets: "language", to: "ko" }], goes: "ended while hidden", ways: [[900, 20], [900, 20], [20, 20]] }],
    [{ ...one, steps: [{ adds: "quickReplies" }, { hides: true }, { adds: "quickReplies" }], goes: "ended while hidden" }],
    // what was chosen last is there before what was chosen first; and it is chosen back again while both are on their way
    [{ ...one, steps: [{ sets: "theme", to: "dark" }, { hides: true }, { sets: "theme", to: "light" }], goes: "ended while hidden", ways: [[900, 20], [20, 20]] }],
    [{ ...one, steps: [{ sets: "theme", to: "dark" }, { hides: true }, { sets: "theme", to: "light" }, { hides: true }, { sets: "theme", to: "dark" }], goes: "stays", ways: [[20, 900], [20, 20]] }],
    [{ ...one, isRead: false, isOlder: true, steps: [{ sets: "theme", to: "light" }, { hides: true }, { sets: "theme", to: "dark" }], goes: "stays", ways: [[900, 20], [20, 20], [20, 20]] }],
    // and while a list that was saved with it is refused
    [{ ...one, steps: [{ theirs: "quickReplies", told: false }, { sets: "theme", to: "dark" }, { adds: "quickReplies" }, { waits: 650 }, { sets: "theme", to: "light" }, { hides: true }, { waits: 850 }], goes: "ended while hidden", ways: [[20, 800], [20, 20]] }],
    // the browser ends the save under way
    [{ ...one, steps: [{ sets: "theme", to: "dark" }, { adds: "quickReplies" }, { waits: 700 }], goes: "to another page", ways: [[400, 400]] }],
  ] });
});

test("nobody is told that something was not saved where only the first of two saves was lost, whether the other one is answered by then or not", async () => {
  const lost = { steps: [{ sets: "theme", to: "dark" }, { waits: 650 }, { hides: true }] as Step[], goes: "stays" as const, isRead: true, isOlder: false };
  for (const ms of [100, 1_500, 2_000]) { await live({ ...lost, ways: [[100, 100, "on its way"], [ms, ms], [20, 20]] }); expect([ms, told]).toEqual([ms, false]); }
  // where nothing went past it somebody is
  await live({ ...lost, steps: lost.steps.slice(0, 2), ways: [[100, 100, "on its way"]] });
  expect(told).toBe(true);
});

/** All that happens does so on one clock, in steps of this. */
const STEP = 50, steps = (most: number) => fc.integer({ min: 0, max: most / STEP }).map((n) => n * STEP);
async function goesBy(ms: number): Promise<void> {
  for (let left = ms; left >= 0; left -= STEP) { await new Promise<void>((done) => { setImmediate(done); }); if (left > 0) jest.advanceTimersByTime(STEP); }
}

const FIRST = { theme: "system", showThinking: false, showQuickReplies: false, claudeLaunchMode: "default" };
/** Of one value each. A list or a map goes out with what it was made from, and the PC may refuse the second of two (#8310). */
const change = fc.oneof(
  fc.tuple(fc.constant("theme" as const), fc.constantFrom("dark", "light", "system")),
  fc.tuple(fc.constantFrom("showThinking" as const, "showQuickReplies" as const), fc.boolean()),
  fc.tuple(fc.constant("claudeLaunchMode" as const), fc.constantFrom("default", "plan", "bypassPermissions")),
);

test("what the settings show as somebody leaves the page is what the PC has in the end, however long a save takes to it, where one is lost, and whenever the browser ends what is on its way (#8893)", async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(fc.tuple(steps(1_500), change), { minLength: 1, maxLength: 4 }),
    // to the PC and back; and after how long the line loses the first saves, or null where it does not
    steps(3_000), steps(3_000), fc.array(fc.option(steps(3_000)), { maxLength: 2 }),
    // since the last change, and from there to `pagehide`: Safari ends all as the next page begins to load, others as this one goes, and may tell of it only after that
    steps(6_000), steps(2_900), fc.boolean(),
    async (changes, there, back, lost, stays, goes, toldAfter) => {
      jest.clearAllTimers(); page.store.clear(); sync.resetSyncForTest();
      for (const key of Object.keys(settings.all)) delete settings.all[key];
      settings.said.byPc = { ...FIRST };
      const pc = { revision: 1, settings: { ...FIRST } as Record<string, unknown> }, open = new Set<() => void>(), fates = [...lost], lostHere = new Set<string>();
      globalThis.fetch = ((_: string, init?: RequestInit) => new Promise<Response>((done, fail) => {
        const put = init?.method === "PUT" ? JSON.parse(init.body as string) as { settings: Record<string, unknown> } : null;
        const fate = put && !init?.keepalive ? fates.shift() ?? null : null, ends = (): void => { clearTimeout(comes); open.delete(ends); fail(new TypeError("Load failed")); };
        let comes = fate !== null ? setTimeout(() => { for (const key of Object.keys(put!.settings)) lostHere.add(key); ends(); }, fate) : setTimeout(() => {
          if (put) { pc.revision++; pc.settings = { ...pc.settings, ...put.settings }; }
          const answer = Response.json(pc);
          comes = setTimeout(() => { open.delete(ends); done(answer); }, back);
        }, there);
        if (!init?.keepalive) open.add(ends);
      })) as typeof fetch;

      for (const [ms, [key, value]] of changes) { await goesBy(ms); settings.set(key, value, PC); }
      await goesBy(stays);
      const shows = Object.fromEntries(Object.keys(FIRST).map((key) => [key, sync.sharedValue(key)])), endAll = (): void => { for (const ends of [...open]) ends(); }, late = [...lostHere];
      if (goes > 0 || !toldAfter) { endAll(); await goesBy(goes); }
      // that the line had lost one before is said only now, where the next page takes its time to come
      for (const key of late) shows[key] = sync.sharedValue(key);
      globalThis.dispatchEvent(new Event("pagehide"));
      endAll();
      await goesBy(there + back + 5_000);
      expect(pc.settings).toEqual(shows);
    },
  ), { examples: [[[[0, ["theme", "dark"]]], 1_500, 0, [], 900, 350, false]] });
});

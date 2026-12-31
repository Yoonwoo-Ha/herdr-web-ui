import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { handlePreferencesRequest, PreferenceStore } from "./preferences.ts";

const root = tempFolders("herdr-preferences-");
// no PC loses its power here
const flush = spyOn(fs, "fsyncSync").mockImplementation(() => {});
afterEach(() => { root.removeAll(); });
afterAll(() => { flush.mockRestore(); });

type Doc = Record<string, unknown>;
/** Those that a page puts in the place of what it had, and those that it made from that: a list, a map by agent and the themes that somebody brought along. */
const PLAIN = { language: ["ko", "ja", "en"], showThinking: [true, false] }, WHOLE = ["quickReplies", "agentPermissions", "customThemes"] as const;
const wholeOf = (key: typeof WHOLE[number], n: number): unknown => key === "quickReplies" ? [`reply ${n}`] : key === "agentPermissions" ? { claude: `${n}` } : { themes: [{ id: `${n}` }], dark: null, light: null };
/** A save of a page that says who it is, or of one from before that. `from`: so many revisions ago it was told last what the PC has, or it never was; -1: that was of a folder that was put back since. `nr`: later than its last one here, the same once more, or an earlier one that comes only now. */
interface Save { who: "a page" | "another page" | "an older page"; plain: Doc; whole: readonly (typeof WHOLE[number])[]; from: number | null; nr: 1 | 0 | -1 }
type Step = Save | "Ovis is started anew" | "another Ovis saves on the same folder" | "a pane is muted";
const save: fc.Arbitrary<Save> = fc.record({
  who: fc.constantFrom("a page" as const, "a page" as const, "another page" as const, "an older page" as const), plain: fc.record({ language: fc.constantFrom(...PLAIN.language), showThinking: fc.constantFrom(...PLAIN.showThinking) }, { requiredKeys: [] }),
  whole: fc.uniqueArray(fc.constantFrom(...WHOLE), { maxLength: 2 }), from: fc.constantFrom(0, 0, 1, 2, 3, -1, null), nr: fc.constantFrom(1 as const, 1 as const, 1 as const, 0 as const, -1 as const),
});
const step: fc.Arbitrary<Step> = fc.oneof({ weight: 8, arbitrary: save }, fc.constantFrom<Step>("Ovis is started anew", "another Ovis saves on the same folder", "another Ovis saves on the same folder", "a pane is muted"));

test("of what a page saves the PC takes each setting by itself, whichever save comes first: no list that somebody else has changed since, and nothing of what the page has saved anew (#2487, #3261)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 9 }), async (steps) => {
    const dir = root();
    let store = new PreferenceStore(dir), hasSaved = false, revision = 0, settings: Doc = {}, n = 0, /** Of what came before nobody knows. */ knownFrom = 0;
    /** Each change since then, and by whom. */
    let changes: { key: string; revision: number; who: string }[] = [];
    const last = new Map<string, number>(), changed = (news: Doc, who: string): void => { revision += 1; settings = { ...settings, ...news }; for (const key of Object.keys(news)) changes.push({ key, revision, who }); };
    for (const one of steps) {
      if (one === "a pane is muted") { store.set({ settings: {}, muted_panes: [`local:w1:p${n += 1}`] }); changed({}, "itself"); hasSaved = true; continue; }
      if (typeof one === "string") {
        // it reads the folder until it has saved there itself
        if (hasSaved || one === "Ovis is started anew") { store = new PreferenceStore(dir); hasSaved = false; last.clear(); }
        if (one !== "Ovis is started anew") { const news = { quickReplies: wholeOf("quickReplies", n += 1) }; new PreferenceStore(dir).set({ settings: news }); changed(news, "another Ovis"); }
        [changes, knownFrom] = [[], revision];
        continue;
      }
      const { who, plain, whole, from } = one, news: Doc = { ...plain, ...Object.fromEntries(whole.map((key) => [key, wholeOf(key, n += 1)])) }, expected = from === null || from > revision ? undefined : revision - from;
      const nr = Math.max(0, (last.get(who) ?? 1) + one.nr), isLate = nr < (last.get(who) ?? 0);
      const isTaken = (key: string): boolean => who === "an older page" ? expected === undefined || expected === revision
        : !isLate && (key in PLAIN || (expected !== undefined && expected >= knownFrom && expected <= revision && changes.every((change) => change.key !== key || change.revision <= expected || change.who === who)));
      const taken = Object.fromEntries(Object.entries(news).filter(([key]) => isTaken(key))), isAll = who === "an older page" ? isTaken("") : Object.keys(taken).length === Object.keys(news).length;
      const answer = await handlePreferencesRequest(new Request("http://pc/api/preferences", { method: "PUT", body: JSON.stringify({ settings: news, ...expected !== undefined && { expected_revision: expected }, ...who !== "an older page" && { by: { page: who, nr } } }) }), store);
      if (Object.keys(taken).length > 0 || isAll) { changed(taken, who); hasSaved = true; if (who !== "an older page") last.set(who, nr); }
      const said = await answer.json() as Doc;
      expect([answer.status, isAll ? said : said["current"]]).toEqual([isAll ? 200 : 409, expect.objectContaining({ revision, settings })]);
    }
    expect(new PreferenceStore(dir).get()).toMatchObject({ revision, settings });
  }), { numRuns: 60, examples: [
    // the list goes past the setting that was changed right before it
    [[{ who: "a page", plain: { language: "ko" }, whole: [], from: 0, nr: 1 }, { who: "a page", plain: {}, whole: ["quickReplies"], from: 1, nr: 1 }]],
    // refused, it takes nothing else along
    [[{ who: "another page", plain: {}, whole: ["quickReplies"], from: 0, nr: 1 }, { who: "a page", plain: { language: "ko" }, whole: ["quickReplies"], from: 1, nr: 1 }]],
    // another page has changed it after this one read it, though this one was the last to do so
    [[{ who: "another page", plain: {}, whole: ["quickReplies"], from: 0, nr: 1 }, { who: "a page", plain: {}, whole: ["quickReplies"], from: 0, nr: 1 }, { who: "a page", plain: {}, whole: ["quickReplies"], from: 2, nr: 1 }]],
    // and another Ovis, which nobody here heard of
    [["another Ovis saves on the same folder", { who: "a page", plain: {}, whole: ["quickReplies"], from: 1, nr: 1 }, "another Ovis saves on the same folder", { who: "a page", plain: {}, whole: ["quickReplies"], from: 1, nr: 1 }]],
    // the older of two comes last
    [[{ who: "a page", plain: { language: "ko" }, whole: [], from: 0, nr: 1 }, { who: "a page", plain: { language: "ja" }, whole: [], from: 0, nr: -1 }]],
  ] });
});

import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import { KNOWN, PAGE } from "../jsonl.ts";
import { codex } from "./agent.ts";
import { BACK, homeIn, type Place, THREAD, whole, words } from "./segments.fixture.ts";

const folder = mkdtempSync(join(tmpdir(), "codex-rewinds-"));
afterAll(() => rmSync(folder, { recursive: true }));

/** So many questions one after the other. `long`: how many letters the last words of each have. */
interface Says { says: number; long: number; how: "runs" | "answers" | "stopped" }
/**
 * Back to before one of the messages that the chat has, counted from its last one, or a fork there: at 0 behind them all.
 * `byThread`: as an older Codex says where that is, by the conversation, which may have several rollouts by then.
 */
interface Goes { back: number; forks: boolean; byThread: boolean; head: number }
type Step = Says | Goes | { archives: number } | "looks";
const STEPS: fc.Arbitrary<Step[]> = fc.array(fc.oneof(
  { weight: 4, arbitrary: fc.record({ says: fc.oneof(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 28, max: 36 })), long: fc.constantFrom(0, 700, 9_000), how: fc.constantFrom("runs", "answers", "stopped") }) },
  { weight: 4, arbitrary: fc.record({ back: fc.oneof(fc.nat(3), fc.nat(40)), forks: fc.nat(4).map((n) => n === 0), byThread: fc.boolean(), head: fc.constantFrom(0, 6_000, 70_000) }) },
  { weight: 1, arbitrary: fc.record({ archives: fc.nat(9) }) },
  { weight: 5, arbitrary: fc.constant("looks" as const) }), { minLength: 1, maxLength: 10 });

/** What the chat has. `line`: the same on the screen. `before`: the place that whoever goes back to before this message goes on from. */
interface Shown { text: string; thread: string; line?: string; before?: Place; printed?: string }

let homes = 0;
it("the chat of a Codex has all that was said before somebody went back or forked, and nothing that was taken back, however often and into whichever rollout, page by page and for whoever follows it (commit 8d5c8e0cb0, #8854)", async () => {
  await fc.assert(fc.asyncProperty(STEPS, async (steps) => {
    const home = homeIn(join(folder, `${++homes}`)), cuts: Place[] = [];
    let files = 1, said = 0, thread = THREAD, shown: Shown[] = [], last: { file: number; after: string; many: number } | undefined;
    home.begin("1");
    for (const step of [...steps, "looks" as const]) {
      const name = `${files}`;
      if (step === "looks") {
        // where two rollouts of one conversation have a line that ends at the same place, nobody knows which is meant, and less is told
        if (cuts.some((place) => home.holders(place) > 1)) return;
        const record = home.path(name), { entries, newest } = await whole(record), texts = shown.map(({ text }) => text);
        expect(words(entries)).toEqual(texts);
        // right after somebody went back its file has nothing yet
        expect(newest.entries.length).toBeGreaterThanOrEqual(Math.min(PAGE, texts.length));
        // by these lines its pane is known: what stands before a fork is on the other one's screen as well
        expect(await codex.records!.known!(record)).toEqual(shown.flatMap((one) => one.line && one.thread === thread ? [one.line] : []).slice(-KNOWN));
        const tools = entries.filter(({ type }) => type === "tool"), ran = shown.filter(({ printed }) => printed);
        for (const n of tools.length > 0 ? [0, -1] : []) expect((await codex.records!.detail(record, tools.at(n)!.id))?.answer).toBe(ran.at(n)!.printed!);
        if (last) {
          const next = await codex.records!.read(record, { after: last.after });
          // where it went on in another file since, it has to be read anew
          expect(next && words(next.entries)).toEqual(last.file === files ? texts.slice(last.many) : null);
        }
        last = { file: files, after: newest.after, many: texts.length };
      } else if ("says" in step) for (let n = 0; n < step.says; n++) {
        const more = "x".repeat(step.long), cmd = `run ${++said}`, printed = `printed ${said}`, answer = `answer ${said}${more}`, asked = `question ${said}${step.how === "stopped" ? more : ""}`;
        shown.push({ text: asked, line: asked, thread, before: home.place(name) });
        if (step.how === "stopped") { home.stopped(name, asked); shown.push({ text: "Conversation interrupted", thread }); continue; }
        home.turn(name, asked, answer, ...step.how === "runs" ? home.ran(`c${n}`, cmd, printed) : []);
        shown.push(...step.how === "runs" ? [{ text: "tool", line: cmd, thread, printed }] : [], { text: answer, line: answer, thread });
      } else if ("archives" in step) {
        home.archive(`${step.archives % files + 1}`);
        last = undefined;
      } else {
        const asked = shown.filter(({ before }) => before), to = step.back === 0 ? undefined : asked.at(-step.back) ?? asked[0];
        const place = to?.before ?? home.place(name), named = step.byThread ? { ...place, thread_id: to?.thread ?? thread } : place;
        if (to) shown = shown.slice(0, shown.indexOf(to));
        if (step.forks) thread = `01a2bafa-662b-77b2-8bff-${String(files).padStart(12, "0")}`;
        cuts.push(named);
        home.begin(`${++files}`, named, step.head > 0 ? { base_instructions: "x".repeat(step.head) } : {}, thread);
        shown.push({ text: BACK, thread });
      }
    }
  }), {
    numRuns: 100,
    examples: [
      // once, in any conversation
      [[{ says: 5, long: 0, how: "answers" }, { back: 1, forks: false, byThread: true, head: 0 }, { says: 1, long: 0, how: "answers" }]],
      // then to before that place: the newer and larger one of the two rollouts is not the one that this goes on from
      [[{ says: 6, long: 0, how: "answers" }, { back: 2, forks: false, byThread: true, head: 0 }, { says: 4, long: 700, how: "answers" }, { back: 6, forks: false, byThread: true, head: 0 }, { says: 1, long: 0, how: "answers" }]],
      // forked right after it: the first rollout has as many whole lines before that byte, but none that ends there
      [[{ says: 1, long: 0, how: "answers" }, { back: 1, forks: false, byThread: true, head: 0 }, { back: 0, forks: true, byThread: true, head: 0 }]],
    ],
  });
});

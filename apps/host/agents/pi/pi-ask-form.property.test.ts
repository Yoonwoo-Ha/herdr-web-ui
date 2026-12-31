import { expect, it } from "bun:test";
import { Chats } from "../../../../packages/api/chats.ts";
import { Questions } from "../../../../packages/api/questions.ts";
import { Receipts } from "../../../../packages/api/receipts.ts";
import type { Input, State } from "../../../../packages/api/runtime.ts";
import { Talk } from "../../../../packages/api/talk.ts";
import { Turns } from "../../../../packages/api/turns.ts";
import type { PiAskQuestion, PiAskRemoteAnswer } from "../../../../packages/protocol/pi-ask-bridge.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import recorded from "../../fixtures/pi-ask-user-1.2.0-bridge.json";
import { proving } from "../../panes/next-held.ts";
import { PID, withPiAsk } from "./pi-ask.fake.ts";

/** What a model may write, without the blanks around it: pi-ask takes those off. */
const line = fc.string({ unit: fc.constantFrom(...Array.from("abcXYZ 09*_`#[](){}<>&|/\\'\"$…—é한글"), "👩‍💻", "e\u0301"), minLength: 1, maxLength: 24 }).map((words) => words.trim()).filter(Boolean), lines = fc.array(line, { minLength: 1, maxLength: 3 }).map((all) => all.join("\n"));
/** A form as pi-ask 1.2.0 takes one from a model (its state/normalize.ts): no two questions have one id, and no two answers of a question one value. */
const form = fc.record({
  title: line,
  questions: fc.uniqueArray(fc.record({
    id: fc.oneof(line, fc.constantFrom("__proto__", "constructor")), label: line, prompt: lines, type: fc.constantFrom("single" as const, "multi" as const, "preview" as const),
    options: fc.uniqueArray(fc.record({ value: line, label: line, description: lines, preview: lines, recommended: fc.boolean() }, { requiredKeys: ["value", "label"] }), { selector: ({ value }) => value, minLength: 1, maxLength: 4 }),
  }, { requiredKeys: ["id", "prompt", "options"] }), { selector: ({ id }) => id, minLength: 1, maxLength: 4 }),
}, { requiredKeys: ["questions"] });
/** What somebody does on one card after the other: rows and words of their own, neither of them to go on without an answer, or the way back. */
const steps = fc.array(fc.oneof({ weight: 4, arbitrary: fc.record({ rows: fc.uniqueArray(fc.nat(3), { maxLength: 3 }), words: fc.option(lines, { nil: null }) }) }, { weight: 1, arbitrary: fc.constant("back" as const) }), { maxLength: 6 });

/** Whether pi-ask 1.2.0 takes these answers (its remote-ask.ts). */
const isTaken = (questions: readonly PiAskQuestion[], answers: Record<string, PiAskRemoteAnswer>): boolean => Object.entries(answers).every(([id, { values = [], customText }]) => {
  const question = questions.find((one) => one.id === id);
  return question !== undefined && new Set(values).size === values.length && values.every((value) => question.options.some((option) => option.value === value)) && (question.type === "multi" || values.length + Number(Boolean(customText?.trim())) <= 1);
});
const recordedForm = { title: recorded.started.title, questions: recorded.started.questions as PiAskQuestion[] };

it("asks each question of pi-ask's form on a card with all that it says, whatever the runtime calls its agent, and brings pi-ask what was answered there without a key, together with the last answer as each card before that says (#2218, #8957)", async () => {
  await withPiAsk(async (pane) => {
    let status: State["status"] = "idle", forms = 0;
    const typed: Input[] = [], none = (): never => { throw new Error("Nobody asks for this"); };
    const runtime = proving({
      kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, state: async () => ({ agent: "pi", status, mark: "1", since: null }),
      screen: async () => recorded.screen, running: async () => ({ folder: "/", processes: [{ pid: PID, argv: ["pi"] }], session: null }), type: async (_, input) => { typed.push(input); },
    });
    const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
    const answer = async (question: string, options: string[], text: string | null, back?: true) => (await talk.answer(pane.id, { request: crypto.randomUUID(), question, options, text, back })).result;
    await fc.assert(fc.asyncProperty(form, steps, fc.constantFrom<State["status"][]>("working", "blocked", "idle", "done", "unknown"), async ({ title, questions: asked }, moves, called) => {
      const call = `call ${forms += 1}`, at = 1_793_173_155_865 + forms, all = asked.map((one, i) => ({ ...one, label: one.label ?? `Q${i + 1}` })), given = new Map<string, PiAskRemoteAnswer>();
      status = called;
      pane.bridge.submits = [];
      pane.bridge.state = { ...pane.bridge.state, flows: [{ flowId: `tool:${call}`, toolCallId: call, source: "tool", ...title !== undefined && { title }, questions: all, createdAt: at }], openCalls: [call] };
      pane.bridge.reply = ({ response }) => {
        if (response.kind !== "answer" || !isTaken(all, response.answers)) return { ok: false, error: "invalid_answer", message: "pi-ask takes no such answer" };
        pane.bridge.state = { ...pane.bridge.state, flows: [], openCalls: [] };
        return { ok: true };
      };
      let step = 0, past: string | null = null;
      for (const move of [...moves, ...all.map(() => ({ rows: [], words: null }))]) {
        const { id, prompt, type, label, options } = all[step]!, { question } = (await questions.look(pane.id))!, before = given.get(id);
        expect(question).toMatchObject({ text: prompt, about: title ?? null, many: type === "multi", write: true, optional: true, prose: true, asked: at });
        expect([question!.topic, question!.place, question!.back !== undefined]).toEqual([label === `Q${step + 1}` ? undefined : label, all.length > 1 ? `${step + 1}/${all.length}` : undefined, step > 0]);
        expect(question!.options).toEqual(options.map(({ label, recommended, description, preview }, i) => ({ id: String(i + 1), label: recommended ? `${label} (Recommended)` : label, detail: [description, preview].filter(Boolean).join("\n") || null })));
        expect(question!.given).toEqual(before && { options: (before.values ?? []).map((value) => String(options.findIndex((option) => option.value === value) + 1)), text: before.customText ?? null });
        // so "delivered" is no word of pi-ask's before the last one
        expect([question!.kept, pane.bridge.submits.length]).toEqual([step + 1 < all.length ? true : undefined, 0]);
        // the one before has gone by, and takes nothing any more
        if (past) expect(await answer(past, [], "Too late")).toBe("gone");
        if (move === "back") {
          if (step === 0) continue;
          expect(await answer(question!.id, [], null, true)).toBe("delivered");
          [step, past] = [step - 1, null];
          continue;
        }
        const rows = move.rows.filter((row) => row < options.length).slice(0, type === "multi" ? undefined : 1), words = type === "multi" || rows.length === 0 ? move.words : null;
        if (rows.length > 0 || words) given.set(id, { ...(rows.length > 0 || type === "multi") && { values: rows.map((row) => options[row]!.value) }, ...words && { customText: words } }); else given.delete(id);
        expect(await answer(question!.id, rows.map((row) => String(row + 1)), words)).toBe("delivered");
        [step, past] = [step + 1, question!.id];
        if (step === all.length) break;
      }
      expect(pane.bridge.submits.map(({ flowId, response }) => [flowId, response.kind === "answer" && new Map(Object.entries(response.answers))])).toEqual([[`tool:${call}`, given]]);
      expect([typed, pane.keys]).toEqual([[], []]);
    }), {
      numRuns: 60,
      examples: [[recordedForm, [{ rows: [0], words: null }, { rows: [0, 1], words: "typecheck" }, { rows: [], words: "Plain and short" }], "blocked"]],
    });
  });
});

import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Entry, Runs } from "../../wire/v1.ts";
import type { Stretch } from "../agent.ts";
import { agentOf } from "../index.ts";
import { PAGE } from "../jsonl.ts";

const records = agentOf("dsh-tui")!.records!, root = mkdtempSync(join(tmpdir(), "dsh-records-"));
afterAll(() => rmSync(root, { recursive: true }));

type Json = Record<string, unknown>;
type Step = { thinks: string } | { says: string } | { runs: string; code: number; prints: string; /** Its command goes on behind the call, and ends after so many steps, or never. */ behind: number | null | false } | { asks: string; fails: boolean };
interface Turn { asks: string; /** What it runs from here on: it says so only where that has changed. */ runs: { model: string; effort: string | undefined; window: number } | undefined; steps: Step[]; ends: "completed" | "aborted" | { error: string } }

/** The rows that DeepSeek Harness writes for these turns, and what a person has to see of them; `worked`: from each message to the end of its turn. */
function written(turns: readonly Turn[]): { rows: Json[]; seen: unknown[][]; behind: string[]; now: Runs | undefined; worked: number } {
  const rows: Json[] = [{ type: "session", version: 4, id: "1dacc7bc-68e8-4934-baec-ba181b8251f9", createdAt: 1, cwd: "/shop", isSeeded: false, delegationDepth: 0 }], seen: unknown[][] = [], open = new Map<string, number>();
  let calls = 0, time = Date.UTC(2026, 11, 1), now: Runs | undefined, window = 0, worked = 0;
  const add = (type: string, data: Json, more: Json = {}): void => { rows.push({ type, seq: rows.length - 1, time: time += 1_000, data, ...more }); };
  const say = (role: "user" | "assistant", content: Json[], more: Json): void => {
    add(`${role}/message`, role === "user" ? { content, role, ...more } : { message: { role, content }, usage: { inputTokens: rows.length }, ...more }, { surfaceOp: "append" });
    if (role === "assistant" && window > 0) now = { ...now, context: { used: rows.length - 1, window } };
  };
  const settle = (job: string, call: string, code: number): void => add("job/settled", { jobId: job, kind: "bash", label: "make", toolCall: { callId: call }, status: "completed", detail: `exit code: ${code}` });
  const later = new Map<string, { at: number; call: string }>();
  for (const { asks, runs, steps, ends } of turns) {
    add("turn/start", {});
    say("user", [{ type: "text", text: asks }], { source: { kind: "user" } });
    const began = time;
    // what it tells the model beside that nobody said
    say("user", [{ type: "text", text: "Current working directory" }], { source: { kind: "runtime-context" } });
    seen.push(["user", asks]);
    if (runs) {
      add("request/header", { header: { config: { model: runs.model, reasoningEffort: runs.effort } } });
      add("request/context", { contextWindow: window = runs.window });
      now = { ...now, model: { id: runs.model, name: runs.model }, effort: runs.effort ?? null };
    }
    for (const step of steps) {
      if ("thinks" in step || "says" in step) {
        const [type, text] = "thinks" in step ? ["reasoning", step.thinks] : ["text", step.says];
        say("assistant", [{ type: "reasoning", text: "" }, { type, text }], {});
        seen.push(["thinks" in step ? "thinking" : "text", text]);
      } else {
        const call = `call_${++calls}`, isCommand = "runs" in step, input = isCommand ? { command: step.runs } : { file_path: step.asks };
        say("assistant", [{ type: "tool-call", id: call, name: isCommand ? "bash" : "read", arguments: JSON.stringify(input) }], {});
        add("tool/call", { callId: call, name: isCommand ? "bash" : "read", arguments: JSON.stringify(input) });
        if (isCommand) add("job/registered", { jobId: `bash-${calls}`, kind: "bash", label: step.runs, toolCall: { callId: call } });
        const goesOn = isCommand && step.behind !== false;
        if (isCommand && !goesOn) settle(`bash-${calls}`, call, step.code);
        add("tool/result", { message: { role: "tool", toolCallId: call, content: [{ type: "text", text: isCommand ? step.prints : "read" }], isError: !isCommand && step.fails } }, { surfaceOp: "append" });
        if (goesOn) { open.set(`bash-${calls}`, step.code); if (typeof step.behind === "number") later.set(`bash-${calls}`, { at: rows.length + step.behind, call }); }
        seen.push(["tool", isCommand ? step.runs : step.asks, isCommand ? goesOn || step.code === 0 : !step.fails]);
      }
      for (const [job, { at, call }] of later) if (rows.length >= at) { settle(job, call, open.get(job)!); later.delete(job); open.delete(job); }
    }
    add("turn/end", { reason: typeof ends === "string" ? { kind: ends } : { kind: "error", error: { message: ends.error } } });
    worked += time - began;
    if (ends !== "completed") seen.push(["note", typeof ends === "string" ? `Turn ended: ${ends}` : ends.error]);
  }
  return { rows, seen, behind: [...open.keys()], now, worked };
}

const words = fc.oneof(fc.string({ minLength: 1, maxLength: 30 }), fc.constantFrom("Look:\n\n```ts\nlet a\n```", "빌드해 줘")).map((text) => text.trim()).filter(Boolean), name = fc.stringMatching(/^[a-z]{1,8}$/);
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ thinks: words }), fc.record({ says: words }), fc.record({ asks: name.map((file) => `/shop/${file}.ts`), fails: fc.boolean() }),
  fc.record({ runs: name.map((target) => `make ${target}`), code: fc.constantFrom(0, 0, 2), prints: words, behind: fc.oneof({ weight: 3, arbitrary: fc.constant(false as const) }, fc.option(fc.integer({ min: 1, max: 12 }))) }),
);
const runs = fc.record({ model: fc.constantFrom("deepseek-flash", "claude-haiku-5-5"), effort: fc.constantFrom(undefined, "high", "max"), window: fc.constantFrom(200_000, 1_048_576) });
/** Some turns fill a page and more. */
const steps = fc.oneof({ weight: 5, arbitrary: fc.array(step, { maxLength: 12 }) }, fc.array(step, { minLength: 40, maxLength: 50 }));
const turn = fc.record({ asks: words, runs: fc.option(runs, { nil: undefined }), steps, ends: fc.oneof({ weight: 4, arbitrary: fc.constant("completed" as const) }, fc.constant("aborted" as const), fc.record({ error: words })) });
const seenIn = (entries: readonly Entry[]): unknown[][] => entries.flatMap((entry) => entry.type === "files" ? [] : [entry.type === "tool" ? ["tool", entry.summary, entry.ok] : [entry.type, "text" in entry ? entry.text : ""]]);

let made = 0;
it("shows what DeepSeek Harness wrote down, packed or not and however it is cut, the same to who follows it as to who comes later, what it runs, how long it worked and what goes on behind a turn (#2453, #3742, #8886)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(turn, { minLength: 1, maxLength: 8 }), fc.array(fc.nat({ max: 1_000 }), { maxLength: 8 }), fc.boolean(), async (turns, cuts, isPacked) => {
    const { rows, seen, behind, now, worked } = written(turns), folder = join(root, String(++made)), record = join(folder, `session.v4.jsonl${isPacked ? ".zstd" : ""}`);
    mkdirSync(folder);
    // it writes a few rows at once, and somebody may look when only a part of that is in the file
    const lines = rows.map((row) => `${JSON.stringify(row)}\n`), parts = [...new Set([1, ...cuts.map((cut) => cut % lines.length), lines.length])].sort((a, b) => a - b).filter(Boolean);
    const all = Buffer.concat(parts.map((end, at) => { const text = lines.slice(parts[at - 1] ?? 0, end).join(""); return isPacked ? Bun.zstdCompressSync(text) : Buffer.from(text); }));
    const ends = [...new Set([...cuts.map((cut) => Math.floor(all.length * cut / 1_000)), all.length])].sort((a, b) => a - b);
    writeFileSync(record, "");
    let view: Entry[] = [], ran: Runs | undefined, after: string | null = null, had = 0;
    for (const end of ends) {
      appendFileSync(record, all.subarray(had, end));
      had = end;
      const more = after === null ? null : await records.read(record, { after, files: true }), page: Stretch = more ?? (await records.read(record, { files: true }))!;
      if (!more) [view, ran] = [[], undefined];
      if (page.runs) ran = { ...ran, ...page.runs };
      for (const entry of page.entries) { const at = view.findIndex(({ id }) => id === entry.id); if (at < 0) view.push(entry); else view[at] = entry; }
      for (let { before } = more ? { before: null } : page; before !== null;) { const older = (await records.read(record, { before }))!; view.unshift(...older.entries); ({ before } = older); }
      ({ after } = page);
    }
    expect([seenIn(view), ran]).toEqual([seen, now]);
    // what it runs may stand pages before the newest one, and is told whatever else is asked for
    for (const from of [{ files: true }, {}]) expect((await records.read(record, from))!.runs).toEqual(now);
    const whole: Entry[] = [];
    for (let before: string | null | undefined; before !== null;) { const page: Stretch = (await records.read(record, before === undefined ? {} : { before }))!; whole.unshift(...page.entries); ({ before } = page); if (before !== null) expect(page.entries.length).toBeGreaterThanOrEqual(PAGE); }
    expect(seenIn(whole)).toEqual(seen);
    const work = await records.work!(record);
    expect([work.tasks().flatMap(({ id, state }) => state === "runs" ? [id] : []).sort(), work.worked]).toEqual([[...behind].sort(), worked]);
  }), { numRuns: 60, examples: [
    [[{ asks: "Reply with exactly: SHOULD-FAIL", runs: undefined, steps: [], ends: { error: "Insufficient Balance" } }, { asks: "Count the lines", runs: undefined, steps: [{ runs: "make a", code: 2, prints: "no", behind: false }, { runs: "make b", code: 0, prints: "ok", behind: null }], ends: "completed" }], [500, 700], true],
    // a page never begins between a call and its answer
    [[{ asks: "Look around", runs: { model: "deepseek-flash", effort: "max", window: 1_048_576 }, steps: Array.from({ length: 60 }, (_, at) => ({ asks: `/shop/${at}.ts`, fails: false })), ends: "completed" }], [], false],
  ] });
});

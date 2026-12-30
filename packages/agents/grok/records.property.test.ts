import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Entry } from "../../wire/v1.ts";
import { agentOf } from "../index.ts";
import { type Json, KNOWN } from "../jsonl.ts";

const records = agentOf("grok")!.records!, root = mkdtempSync(join(tmpdir(), "grok-records-"));
afterAll(() => rmSync(root, { recursive: true }));

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const TAG = "<system-reminder>", END = "</system-reminder>";
const words = fc.oneof(fc.string({ minLength: 1, maxLength: 40 }), fc.constantFrom("Look at `a.ts`:\n\n```ts\nlet a\n```", "빌드해 줘", "[image]", "a <system-reminder> in it", "<", "<system-", "<system is down>", "done</b>")).map((text) => text.trim()).filter((text) => text !== "" && !text.startsWith(TAG) && !text.includes(END));
/** A picture as Grok keeps it, and whether a chat can draw it. */
const picture = fc.constantFrom({ type: "image", data: PNG, mimeType: "image/png" }, { type: "image", data: PNG, mimeType: "image/tiff" });
const drawn = ({ mimeType }: { mimeType: string }): boolean => mimeType === "image/png";
const does = fc.oneof(
  fc.record({ kind: fc.constant("says" as const), text: words }),
  fc.record({ kind: fc.constant("thinks" as const), text: words }),
  fc.record({ kind: fc.constant("calls" as const), path: fc.stringMatching(/^[a-z]{1,8}\.ts$/), said: fc.option(words, { nil: undefined }), pictures: fc.array(picture, { maxLength: 2 }), fails: fc.boolean() }),
  fc.record({ kind: fc.constant("is refused" as const), text: words }),
  fc.record({ kind: fc.constant("sums up" as const), text: words }),
);
const turn = fc.record({ text: words, /** What stands there comes in parts, each in a line of its own. */ cuts: fc.array(fc.nat({ max: 60 }), { maxLength: 3 }), pictures: fc.array(picture, { maxLength: 2 }), hidden: fc.boolean(), /** Grok says itself what wakes it. */ wakes: fc.boolean(), model: fc.constantFrom("grok-4.7", "gpt-5.6-luna", undefined), does: fc.array(does, { maxLength: 6 }), stopped: fc.boolean(), /** There is a line in a shape that nobody knows. */ odd: fc.constantFrom(undefined, {}, { params: { update: { sessionUpdate: "user_message_chunk" } } }) });

/** What came in parts may be shown in parts: here it is one again, whatever blanks stood at their ends. */
function joined(seen: readonly unknown[][]): unknown[][] {
  const all: unknown[][] = [];
  for (const one of seen) {
    const [kind, text] = one, last = all.at(-1);
    if (one.length !== 2) { all.push(one); continue; }
    if (last?.length !== 2 || last[0] !== kind || (kind !== "user" && kind !== "task")) all.push([kind, ""]);
    all.at(-1)![1] += String(text).replace(/\s+/g, "");
  }
  return all;
}
const seenIn = (entries: readonly Entry[]): unknown[][] => entries.map((entry) => entry.type === "tool" ? ["tool", entry.summary, entry.ok, entry.pictures ?? 0]
  : entry.type === "note" ? [entry.of ?? "note", entry.text, ...entry.failed ? ["failed"] : []] : entry.type === "files" ? ["files"] : [entry.type, entry.text, ..."pictures" in entry && entry.pictures ? [entry.pictures] : []]);

let made = 0;
it("shows all that Grok wrote down, by its kind and in its order and in as many parts as it likes, a person's pictures and those that it looked at too, and names the model that was asked last (#2481, #777, #8886)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(turn, { minLength: 1, maxLength: 4 }), fc.boolean(), fc.nat(), async (turns, indexed, cut) => {
    const file = join(root, `${++made}.jsonl`), lines: Json[] = [], seen: unknown[][] = [];
    let model: string | undefined;
    const add = (update: Json): void => { lines.push({ timestamp: 1_798_048_030 + lines.length, method: "session/update", params: { sessionId: `s${made}`, update } }); };
    for (const [promptIndex, one] of turns.entries()) {
      const _meta = { ...indexed && { promptIndex }, ...one.model && { modelId: one.model }, ...one.hidden && { hideFromScrollback: true } }, text = one.wakes ? `${TAG}${one.text}${END}` : one.text, at = [0, ...one.cuts.map((cut) => cut % text.length).toSorted((a, b) => a - b), text.length];
      // without a number nobody can tell the next part of a message from the next message
      if (!indexed && !one.wakes && text.includes(TAG)) at.splice(1, one.cuts.length);
      for (const part of at.slice(1).map((end, n) => text.slice(at[n], end)).filter(Boolean)) add({ sessionUpdate: "user_message_chunk", content: { type: "text", text: part }, _meta });
      for (const content of one.wakes ? [] : one.pictures) add({ sessionUpdate: "user_message_chunk", content, _meta });
      if (one.odd) lines.push(one.odd);
      model = one.model ?? model;
      if (!one.hidden) seen.push(one.wakes ? ["task", one.text] : ["user", one.text], ...one.wakes ? [] : one.pictures.map((held) => drawn(held) ? ["user", "", 1] : ["user", "[image]"]));
      for (const [n, step] of one.does.entries()) switch (step.kind) {
        case "says": add({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: step.text } }); seen.push(["text", step.text]); break;
        case "thinks": add({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: step.text } }); seen.push(["thinking", step.text]); break;
        case "calls": {
          const toolCallId = `c${promptIndex}.${n}`, name = { "x.ai/tool": { name: "read_file" } };
          add({ sessionUpdate: "tool_call", toolCallId, title: "read_file", rawInput: { path: step.path }, _meta: name });
          add({ sessionUpdate: "tool_call_update", toolCallId, kind: "read", title: `Read ${step.path}`, _meta: name });
          add({ sessionUpdate: "tool_call_update", toolCallId, status: step.fails ? "failed" : "completed", content: [...step.said === undefined ? [] : [{ type: "text", text: step.said }], ...step.pictures].map((content) => ({ type: "content", content })) });
          seen.push(["tool", step.path, !step.fails, step.pictures.filter(drawn).length]);
          break;
        }
        case "is refused": add({ sessionUpdate: "retry_state", type: "failed", message: step.text }); seen.push(["note", step.text, "failed"]); break;
        case "sums up": add({ sessionUpdate: "auto_compact_completed", tokens_before: 9, tokens_after: 3, summary_preview: step.text }); seen.push(["summary", step.text]);
      }
      add({ sessionUpdate: "turn_completed", stop_reason: one.stopped ? "cancelled" : "end_turn" });
      if (one.stopped) seen.push(["stop", "Turn cancelled"]);
    }
    const all = lines.map((line) => `${JSON.stringify(line)}\n`), at = cut % all.length;
    writeFileSync(file, all.slice(0, at).join(""));
    const first = at > 0 ? (await records.read(file, { files: true }))! : { entries: [], after: "0" };
    appendFileSync(file, all.slice(at).join(""));
    const later = (await records.read(file, { files: true }))!, since = (await records.read(file, { after: first.after, files: true }))!;
    expect(joined(seenIn(later.entries))).toEqual(joined(seen));
    expect(joined(seenIn([...new Map([...first.entries, ...since.entries].map((entry) => [entry.id, entry])).values()]))).toEqual(joined(seen));
    for (const entry of later.entries) if ("pictures" in entry && entry.pictures) expect(await records.picture!(file, entry.id, 0)).toEqual({ type: "image/png", data: PNG });
    expect(later.runs?.model?.name).toBe(model);
  }), { examples: [
    [[{ text: "What color is it?", cuts: [], pictures: [{ type: "image", data: PNG, mimeType: "image/png" }], hidden: false, wakes: false, model: "gpt-5.6-luna", does: [{ kind: "calls", path: "b.ts", said: undefined, pictures: [{ type: "image", data: PNG, mimeType: "image/png" }], fails: false }], stopped: false, odd: undefined }], true, 0],
    [[{ text: "Job finished", cuts: [8], pictures: [], hidden: false, wakes: true, model: undefined, does: [], stopped: false, odd: undefined }], true, 0],
    [[{ text: "<", cuts: [], pictures: [], hidden: false, wakes: false, model: undefined, does: [{ kind: "says", text: "Less than what?" }], stopped: false, odd: undefined }], true, 0],
    [[{ text: "<", cuts: [], pictures: [], hidden: false, wakes: false, model: undefined, does: [], stopped: false, odd: {} }], true, 0],
  ] });
});

const talk = fc.array(fc.record({
  /** What the message was for: an older version does not say so. */
  model: fc.constantFrom("grok-4.7", "gpt-5.6-luna", undefined),
  /** So much is said in it that it fills the newest page, and more than is read for that. */
  long: fc.boolean(),
  /** Somebody goes back to before this one of the messages that stand by then. */
  back: fc.option(fc.nat({ max: 5 }), { nil: undefined }),
}), { minLength: 1, maxLength: 5 });

it("names the model that the last message was for of those that still stand, however long ago, whoever has followed the record and whichever way it is read (#777, #8886)", async () => {
  await fc.assert(fc.asyncProperty(talk, fc.nat(), async (turns, cut) => {
    const file = join(root, `${++made}.jsonl`), lines: string[] = [], add = (update: Json): void => { lines.push(`${JSON.stringify({ timestamp: 1 + lines.length, method: "session/update", params: { sessionId: file, update } })}\n`); };
    let stands: (string | undefined)[] = [];
    for (const { model, long, back } of turns) {
      add({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Go" }, _meta: { promptIndex: stands.length, ...model && { modelId: model } } });
      stands.push(model);
      for (let n = 0; n < (long ? 60 : 1); n++) add({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${n} ${"long ".repeat(long ? 1_000 : 1)}` } });
      if (back === undefined) continue;
      stands = stands.slice(0, back % stands.length);
      add({ sessionUpdate: "rewind_marker", target_prompt_index: stands.length });
    }
    const at = cut % (lines.length + 1), named = async (from: { files?: boolean }): Promise<string | undefined> => (await records.read(file, from))!.runs?.model?.name;
    writeFileSync(file, lines.slice(0, at).join(""));
    await named({ files: true });
    appendFileSync(file, lines.slice(at).join(""));
    expect([await named({ files: true }), await named({})]).toEqual([stands.findLast(Boolean), stands.findLast(Boolean)]);
    expect(await records.known!(file)).toEqual((await records.read(file))!.shown.slice(-KNOWN));
  }), { numRuns: 60, examples: [
    [[{ model: "grok-4.7", long: true, back: undefined }], 0],
    [[{ model: "grok-4.7", long: true, back: undefined }, { model: "gpt-5.6-luna", long: false, back: 1 }], 0],
    // the second message is another one by the time that the third is taken back
    [[{ model: undefined, long: false, back: undefined }, { model: "grok-4.7", long: false, back: undefined }, { model: undefined, long: false, back: 1 }, { model: "gpt-5.6-luna", long: true, back: undefined }, { model: undefined, long: false, back: 2 }], 0],
  ] });
});

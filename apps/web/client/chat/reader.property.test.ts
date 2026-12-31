import { afterEach, beforeEach, expect, it } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Entry } from "../../../../packages/wire/v1.ts";
import { ChatReader } from "./reader.ts";

const fetched = globalThis.fetch;
/** A PC with a conversation, behind a line that may fall silent: what went over a silent one is never answered. */
let said: Entry[] = [], line = { isSilent: false };
const PAGE = 3;
const answer = (asked: URLSearchParams): object => {
  const after = asked.get("after"), before = asked.get("before"), end = before === null ? said.length : Number(before), from = after === null ? Math.max(0, end - PAGE) : Number(after);
  return { from: "record", conversation: "c", fresh: after === null && before === null, entries: said.slice(from, end), before: after === null && from > 0 ? String(from) : null, after: before === null ? String(said.length) : null };
};
beforeEach(() => {
  said = [];
  line = { isSilent: false };
  globalThis.fetch = ((url: string, { signal }: RequestInit) => new Promise<Response>((resolve, reject) => {
    const over = line;
    signal!.addEventListener("abort", () => { reject(new Error("aborted")); });
    setImmediate(() => { if (!over.isSilent) resolve(Response.json(answer(new URLSearchParams(url.split("?")[1])))); });
  })) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = fetched; });
const turns = async (): Promise<void> => { for (let n = 0; n < 40; n++) await new Promise((done) => setImmediate(done)); };

const step = fc.constantFrom("the agent says something" as const, "somebody goes further up" as const, "the line falls silent" as const, "another line takes its place" as const, "a while passes" as const);
it("has all that the PC told of as soon as another line takes the place of one that fell silent, whatever went over that one, and calls none of it a failure (#2848)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 14 }), async (steps) => {
    said = [];
    line = { isSilent: false };
    const reader = new ChatReader("", "p", "h");
    let told = -1, failed = false;
    reader.subscribe(() => { failed ||= reader.troubled(); });
    // as the page does: it hears of what is new over the line that there is, and is told when that is another one
    const hears = (): void => { if (line.isSilent || told === said.length) return; told = said.length; void reader.news(); };
    const another = (): void => { line = { isSilent: false }; reader.back(); hears(); };
    hears();
    for (const what of [...steps, "another line takes its place" as const]) {
      if (what === "the agent says something") { const id = `e${said.length}`; said = [...said, { type: "text", id, at: said.length, text: id }]; hears(); }
      if (what === "somebody goes further up") void reader.older();
      if (what === "the line falls silent") line.isSilent = true;
      if (what === "another line takes its place") another();
      if (what === "a while passes") await turns();
    }
    await turns();
    expect([reader.view()?.entries.at(-1)?.id, reader.owed(), failed]).toEqual([said.at(-1)?.id, null, false]);
  }), { numRuns: 100, examples: [[["the agent says something", "the line falls silent", "a while passes"]]] });
});

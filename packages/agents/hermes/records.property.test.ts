import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Entry } from "../../wire/v1.ts";
import { agentOf } from "../index.ts";

const root = mkdtempSync(join(tmpdir(), "hermes-calls-")), tables = readFileSync(new URL("../../../apps/host/fixtures/hermes-history/state.sql", import.meta.url), "utf8").split("\n").filter((line) => line.startsWith("CREATE TABLE messages")).join();
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

type Given = Record<string, unknown>;
/** A tool, what it was given, and what became of it: `ok` and the words of its answer. */
interface Used { name: string; given: Given; ok: boolean; answer: string }
/** What a call has in the record, and what a person is to see of it. */
interface Made { name: string; input: Given; by: string; came: string; uses: Used[] }

const given: fc.Arbitrary<Given> = fc.constantFrom({}, { query: "cart" }), said = fc.constantFrom("done", "two\nlines", "", "{\"a\":1}");
const command = fc.record({ command: fc.constantFrom("make", "ls"), code: fc.constantFrom(0, 2), out: said, isInside: fc.boolean() }).map(({ command, code, out, isInside }): Made => ({
  ...isInside ? { name: "tool_call", input: { calls: [{ name: "terminal", arguments: { command } }] } } : { name: "terminal", input: { command } },
  by: "terminal", came: JSON.stringify({ output: out, exit_code: code, error: null }), uses: [{ name: "terminal", given: { command }, ok: code === 0, answer: out }],
}));
// the tools of connected services, of which one call uses several: its one answer has a result for each, or none did anything
const result = fc.oneof(said.map((response) => ({ response })), fc.constantFrom({ response: { files: 2 } }, { error: { code: "TOOL_ERROR", message: "no" } }));
interface Services { tools: { name: string; given: Given; isText: boolean; result: { response: unknown } | { error: unknown } }[]; whole: string | null; isText: boolean; turned: boolean }
const services: fc.Arbitrary<Services> = fc.record({ tools: fc.array(fc.record({ name: fc.constantFrom("connectors__mail__read", "connectors__files__search"), given, isText: fc.boolean(), result }), { minLength: 1, maxLength: 4 }), whole: fc.constantFrom(null, null, null, "{\"error\":\"too many calls\"}", "[Tool execution cancelled - it was stopped]"), isText: fc.boolean(), turned: fc.boolean() });
const madeOf = ({ tools, whole, isText, turned }: Services): Made => {
  const calls = tools.map(({ name, given, isText }) => ({ name, arguments: isText ? JSON.stringify(given) : given })), results = tools.map(({ name, result }, index) => ({ index, name, ...result }));
  return {
    name: "tool_call", input: { calls: isText ? JSON.stringify(calls) : calls }, by: "tool_call", came: whole ?? JSON.stringify({ results: turned ? results.reverse() : results, total_count: tools.length }),
    uses: tools.map(({ name, given, result }, n) => whole ? { name, given, ok: false, answer: n === 0 ? whole : "" } : "error" in result ? { name, given, ok: false, answer: JSON.stringify(result.error) } : { name, given, ok: true, answer: typeof result.response === "string" ? result.response : JSON.stringify(result.response) }),
  };
};
const two = madeOf({ tools: [{ name: "connectors__a", given: {}, isText: false, result: { response: "first" } }, { name: "connectors__b", given: { q: 1 }, isText: true, result: { response: "second" } }], whole: null, isText: false, turned: false });

test("each tool that a call of Hermes uses is a row of its own with its own result, however many one call uses, wherever a page begins and whenever somebody looks (#5060)", async () => {
  const records = agentOf("hermes")!.records!;
  let runs = 0;
  await fc.assert(fc.asyncProperty(fc.array(fc.array(fc.oneof(command, services.map(madeOf)), { minLength: 1, maxLength: 2 }), { minLength: 1, maxLength: 40 }), fc.nat(), async (steps, cut) => {
    const path = join(root, `${++runs}.db`), record = `${path}#one`;
    using store = new Database(path);
    store.run(`PRAGMA synchronous = OFF; ${tables}`);
    // some models count their calls anew with every step
    const rows = steps.flatMap((calls) => [["assistant", "", null, JSON.stringify(calls.map(({ name, input }, n) => ({ id: `functions.${name}:${n}`, type: "function", function: { name, arguments: JSON.stringify(input) } }))), null], ...calls.map(({ name, by, came }, n) => ["tool", came, `functions.${name}:${n}`, null, by])]);
    const write = store.transaction((some: typeof rows) => { for (const row of some) store.query("INSERT INTO messages (session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp) VALUES ('one', ?, ?, ?, ?, ?, 1798700000)").run(...row as [string, string, string | null, string | null, string | null]); });
    const uses = steps.flat().flatMap(({ uses }) => uses), shown = (entries: readonly Entry[]) => entries.map((entry) => entry.type === "tool" ? { name: entry.name, ok: entry.ok } : entry), known = uses.map(({ name, ok }) => ({ name, ok }));
    // somebody looked before all of it was there: at a page of what had begun by then
    const there = cut % (rows.length + 1), begun = steps.flatMap((calls, step) => steps.slice(0, step).reduce((sum, { length }) => sum + 1 + length, 0) < there ? calls.flatMap(({ uses }) => uses) : []).length;
    write(rows.slice(0, there));
    const early = (await records.read(record))!;
    expect(early.entries.length).toBeGreaterThanOrEqual(Math.min(begun, 40));
    write(rows.slice(there));
    const followed = [...new Map([...early.entries, ...(await records.read(record, { after: early.after }))!.entries].map((entry) => [entry.id, entry])).values()];
    expect(shown(followed)).toEqual(known.slice(begun - early.entries.length));
    const entries: Entry[] = [];
    for (let before: string | null | undefined; before !== null;) {
      const page: { entries: Entry[]; before: string | null } = (await records.read(record, before === undefined ? {} : { before }))!;
      entries.unshift(...page.entries);
      before = page.before;
    }
    expect(shown(entries)).toEqual(known);
    const at = cut % uses.length;
    expect(await records.detail(record, entries[at]!.id)).toEqual({ given: uses[at]!.given, answer: uses[at]!.answer });
  }), { numRuns: 100, examples: [[[[two]], 0]] });
});

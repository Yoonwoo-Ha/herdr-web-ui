import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Records, Stretch } from "../agents/agent.ts";
import { records as codex } from "../agents/codex/records.ts";
import type { Entry } from "../protocol/v1.ts";
import { search } from "./search.ts";

it("finds words in the whole of a record, newest first, as they are read and not as they are marked", async () => {
  const said = (type: "user" | "text", text: string, more = {}): Omit<Extract<Entry, { type: "user" | "text" }>, "id"> => ({ type, at: 1, text, ...more });
  const entries = [said("user", "Why does the *login* fail (again)?"), said("text", "It was\nthe **retry  loop**, see [the log](/tmp/retry)."), said("text", "The retry loop is what I look at", { update: true }), said("text", `${"word ".repeat(40)}The Retry loop is gone.`)].map((entry, at) => ({ ...entry, id: `${at}` }));
  const read: Records["read"] = async (_, from = {}) => {
    const end = "before" in from && from.before !== undefined ? Number(from.before) : entries.length;
    return { entries: entries.slice(end - 1, end), before: end > 1 ? String(end - 1) : null } as unknown as Stretch;
  };
  const of = async (words: string): Promise<string[]> => (await search({ read } as Records, "", words)).finds.map(({ entry, mine, lead, words, rest }) => `${entry} ${mine} ${lead}[${words}]${rest}`);
  expect(await of(" retry\nloop")).toEqual(["3 false …word word word word word The [Retry loop] is gone.", "1 false It was the [retry loop], see the log."]);
  // each says on which page of the chat it stands, and which pages come after that
  expect(await search({ read } as Records, "", "retry loop")).toMatchObject({ ends: ["3", "2", "1"], finds: [{ entry: "3", end: null }, { entry: "1", end: "2" }] });
  expect(await of("(again)?")).toEqual(["0 true Why does the *login* fail [(again)?]"]);
  expect(await of("/tmp")).toEqual([]);
  entries.push({ id: "4", ...said("text", "- Then:\n```sh\n# re-run it\n```") } as typeof entries[number]);
  expect(await of("# re-run")).toEqual(["4 false Then: [# re-run] it"]);
  entries.push({ id: "5", ...said("text", "The *first* try of `a_*b*` and _the_ snake_case_name, 2 * 3 * 4") } as typeof entries[number]);
  expect(await of("first try of a_*b* and the snake_case_name, 2 * 3 * 4")).toHaveLength(1);
});

const folder = mkdtempSync(join(tmpdir(), "search-"));
afterAll(() => rmSync(folder, { recursive: true }));

it("finds in a long Codex rollout what stands above its newest page, each with the page it stands on", async () => {
  const file = join(folder, "rollout.jsonl"), line = (payload: object): string => `${JSON.stringify({ timestamp: "2026-12-25T00:00:00.000Z", type: "response_item", payload })}\n`;
  const says = (role: string, text: string): string => line({ type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] });
  const command = (n: number): string => line({ type: "function_call", call_id: `c${n}`, name: "exec_command", arguments: JSON.stringify({ cmd: `ls part${n}` }) }) + line({ type: "function_call_output", call_id: `c${n}`, output: "x".repeat(9_000) });
  // 9 MB: a person's word, a thousand commands with a word of the agent after the three hundredth, and no word after that
  writeFileSync(file, says("user", "Build the till of walnut") + Array.from({ length: 1_000 }, (_, n) => command(n) + (n === 300 ? says("assistant", "The walnut drawer is in.") : "")).join(""));
  const newest = (await codex.read(file))!;
  // as a page asks it: again from where one answer ended, until nothing is before that
  const finds: { entry: string; end: string | null; words: string }[] = [];
  for (let before: string | undefined | null; before !== null;) {
    const found = await search(codex, file, "walnut", before ?? undefined);
    finds.push(...found.finds.map(({ entry, end, lead, words, rest }) => ({ entry, end, words: `${lead}[${words}]${rest}` })));
    before = found.before;
  }
  // the page that a find names holds its entry: so whoever presses it is brought there
  const pages = await Promise.all(finds.map(async ({ entry, end }) => (await codex.read(file, end === null ? {} : { before: end }))!.entries.some(({ id }) => id === entry)));
  expect([newest.before !== null && !newest.entries.some(({ type }) => type === "user" || type === "text"), finds.map(({ words }) => words), finds.every(({ end }) => end !== null), pages])
    .toEqual([true, ["The [walnut] drawer is in.", "Build the till of [walnut]"], true, [true, true]]);
}, 30_000);

import { expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { records } from "./records.ts";

it("takes back what a rewind left out, also from who has read it", async () => {
  const lines = readFileSync(new URL("recordings/1.0.50-rewound.jsonl", import.meta.url), "utf8").split(/(?<=\n)/);
  const file = join(mkdtempSync(join(tmpdir(), "grok-")), "updates.jsonl"), marker = lines.findIndex((line) => line.includes("rewind_marker"));
  const said = async (): Promise<string[]> => (await records.read(file))!.entries.flatMap((entry) => entry.type === "user" ? [entry.text] : []);
  writeFileSync(file, lines.slice(0, marker).join(""));
  const { after } = (await records.read(file))!;
  expect(await said()).toEqual(["FIXTURE_FIRST_PROMPT", "FIXTURE_SECOND_PROMPT"]);
  appendFileSync(file, lines.slice(marker, marker + 2).join(""));
  expect(await records.read(file, { after })).toBeNull();
  expect(await said()).toEqual(["FIXTURE_FIRST_PROMPT", "FIXTURE_AFTER_REWIND"]);
  // the marker is read once, also where it is the last line and leaves nothing
  const first = lines.findIndex((line) => line.includes("FIXTURE_FIRST_PROMPT"));
  writeFileSync(file, [lines[first], lines[marker]!.replace(/"target_prompt_index":\d+/, '"target_prompt_index":0'), "{}\n"].join(""));
  const none = (await records.read(file))!;
  expect(none.entries).toEqual([]);
  expect(await records.first!(file)).toBeNull();
  appendFileSync(file, lines[first]!);
  expect((await records.read(file, { after: none.after }))?.entries).toMatchObject([{ text: "FIXTURE_FIRST_PROMPT" }]);
});

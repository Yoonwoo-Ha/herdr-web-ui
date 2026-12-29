import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { recordings, resultOf } from "./recordings.ts";

it.each(recordings().map((recording) => [`${recording.agent.id}: ${basename(recording.file)}`, recording] as const))("reads %s", async (_, recording) => {
  expect(await resultOf(recording)).toEqual(JSON.parse(readFileSync(recording.result, "utf8")));
});

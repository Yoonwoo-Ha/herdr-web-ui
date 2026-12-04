import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { ompBtwTopics } from "./omp-btw.ts";

test("the topic item cap counts singleton arrays just as it counts their siblings (#3133)", () => {
  const state = mkdtempSync(join(tmpdir(), "ovis-btw-property-"));
  try {
    const history = join(state, "thread", "btw-history");
    mkdirSync(history, { recursive: true });
    const transcript = join(state, "thread.jsonl");
    const path = join(history, "entry-sample.json");
    const topic = { id: "sample", leafId: "leaf", question: "question", answer: "answer", status: "complete", createdAt: 1, updatedAt: 2 };
    fc.assert(fc.property(fc.integer({ min: 4, max: 20 }), (depth) => {
      const nest = (value: unknown): unknown => Array.from({ length: depth }).reduce<unknown>((node) => [node], value);
      const chain = nest({});
      // Each chain contributes a parent member, plus a container and its only member per level, plus the empty object.
      const cost = 2 * depth + 2;
      const full = Math.floor(20_000 / cost);
      writeFileSync(path, JSON.stringify({ ...topic, images: Array.from({ length: full - 3 }, () => chain) }));
      expect(ompBtwTopics(transcript).topics.map(({ id }) => id)).toEqual(["sample"]);
      writeFileSync(path, JSON.stringify({ ...topic, images: Array.from({ length: full + 1 }, () => chain) }));
      expect(ompBtwTopics(transcript)).toEqual({ topics: [], more: true });
    }));
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

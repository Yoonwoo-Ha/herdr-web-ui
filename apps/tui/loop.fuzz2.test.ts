import { afterEach, describe, it } from "bun:test";
import { resetRuns, SOAK_MS } from "./testing/loop.fixture.ts";
import { generateFuzzCases, runFuzzCases } from "./testing/loop.fuzz.fixture.ts";

afterEach(resetRuns);

describe("the loop (input fuzz shard 2/4)", () => {
  it("random key sequences shard 2/4", async () => { await runFuzzCases(generateFuzzCases().filter((_, i) => i % 4 === 1)); }, SOAK_MS);
});

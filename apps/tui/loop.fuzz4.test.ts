import { afterEach, describe, it } from "bun:test";
import { resetRuns, SOAK_MS } from "./testing/loop.fixture.ts";
import { generateFuzzCases, runFuzzCases, runPinnedFuzzGates } from "./testing/loop.fuzz.fixture.ts";

afterEach(resetRuns);

describe("the loop (input fuzz shard 4/4)", () => {
  it("random key sequences shard 4/4 and pinned gates", async () => { await runFuzzCases(generateFuzzCases().filter((_, i) => i % 4 === 3)); await runPinnedFuzzGates(); }, SOAK_MS);
});

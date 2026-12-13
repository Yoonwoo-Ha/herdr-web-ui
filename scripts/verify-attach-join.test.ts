import { expect, it } from "bun:test";
import { runs } from "../.claude/skills/verify-attach-join/check.ts";
import { explore } from "../.claude/skills/verify-attach-join/explore.ts";
import { mutations, processFile, registryFile, variant, type Mutation } from "../.claude/skills/verify-attach-join/mutants.ts";
import { read } from "./source-scan.ts";
import { checkPins, slices } from "./verify-attach-join.ts";

it("keeps the attach/join explorer pinned to the registry, PTY and stream contracts", checkPins);

it("detects changes to hc startup, first-paint recognition and the replay limit", () => {
  const hc = "apps/host/herdr-core/attach-session.ts";
  for (const [file, name, before, after] of [
    [hc, "CoreAttachSession.constructor", "this.askDisplay(true);", "this.askDisplay(false);"],
    [hc, "CoreAttachSession.constructor", "if (painted) options.onPaintEnd();", "options.onPaintEnd();"],
    [hc, "PAINT_END", 'PAINT_END = "\\x1b[?9001"', 'PAINT_END = "\\x1b[?900"'],
    [hc, "PAINT_ENDED", "9001[hl]/", "9001h/"],
    [processFile, "MAX_REPLAY_BYTES", "128 * 1024", "64 * 1024"],
  ] as const) {
    const source = read(file);
    const key = `${file}#${name}`;
    expect(slices(file, source.replace(before, after))[key]).not.toBe(slices(file, source)[key]);
  }
});

for (const name of Object.keys(mutations) as Mutation[]) {
  it(`detects ${name} in the pinned source`, () => {
    const [file] = mutations[name];
    const code = read(file);
    expect(slices(file, variant(file, code, name))).not.toEqual(slices(file, code));
  });
}
for (const run of runs) {
  it(`${run.name} reports its expected verdict: ${run.expected}`, async () => {
    const result = await explore(run.cases, run.mutation);
    expect(result.rule, result.path).toBe(run.expected);
  });
}
it("detects a new suspension between membership and replay, but ignores unrelated routes and comments", () => {
  const code = read(registryFile);
  const add = "attachment.clients.add(client);";
  const pinned = slices(registryFile, code);
  expect(slices(registryFile, code.replace(add, `${add}\nawait terminalAttach();`))).not.toEqual(pinned);
  expect(slices(registryFile, code.replace(add, `${add} // no suspension`)
    .replace("DETACHED_CONVERSATION_WATCHES = 32", "DETACHED_CONVERSATION_WATCHES = 8"))).toEqual(pinned);
});

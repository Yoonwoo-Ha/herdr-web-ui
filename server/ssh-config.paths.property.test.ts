import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { sshConfigHosts } from "./ssh-config.ts";

const label = fc.string({ unit: fc.constantFrom("a", "b", "c", "d", "e", "f"), minLength: 1, maxLength: 8 });

async function aliases(config: string): Promise<readonly string[]> {
  return (await sshConfigHosts(config, async () => [], "fixture")).map((host) => host.alias);
}

test("a negated SSH Host wildcard excludes matching aliases but keeps nonmatching ones (#3279)", async () => {
  await fc.assert(fc.asyncProperty(label, label, fc.constantFrom("*", "?*"), async (stem, tail, wildcard) => {
    const excluded = `Lab-${stem}-${tail}`;
    const included = `work-${stem}-${tail}`;
    expect(await aliases(`Host ${excluded} ${included} !lab-${stem}-${wildcard}\n`)).toEqual([included]);
  }));
});

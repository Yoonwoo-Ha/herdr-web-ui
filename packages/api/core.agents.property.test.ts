import { expect, it } from "bun:test";
import { FRONTS, LIKE_OMO, OTHERS, STARTS, WORDS } from "../agents/starts.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { core } from "./core.ts";
import { type Told, telling, whoFor } from "./told.fixture.ts";

const seen = async (terminals: readonly Told[]) => { using there = telling("herdr-core", terminals); return await whoFor({ ...core(there.socket), screen: async () => "", history: async () => "" }, there.ids); };
const all = (id: string | null) => ({ list: id, chat: id, card: id });

it("knows an agent on herdr-core by the one command that this tells, whoever installed it, and takes nothing else for one, and then by each word it has for itself, for the list, the chat and its cards alike (#3308, #3347, #4784, #8900)", async () => {
  const terminal = fc.record({ told: fc.option(fc.constantFrom(...Object.keys(WORDS)), { freq: 1 }), agent: fc.oneof({ weight: 3, arbitrary: fc.constantFrom<{ id: string | null; argv: readonly string[] }[]>(...STARTS) }, fc.constantFrom(...OTHERS).map((argv) => ({ id: null, argv }))), front: fc.oneof({ weight: 3, arbitrary: fc.constant(FRONTS[0]!) }, fc.constantFrom(...FRONTS)) });
  const of = (told: string | null, id: string, ...argv: string[]) => ({ told, agent: { id, argv }, front: [] }), hermes = STARTS.filter(({ id, argv }) => id === "hermes" && argv.includes("-c"));
  await fc.assert(fc.asyncProperty(fc.array(terminal, { minLength: 1, maxLength: 40, size: "max" }), async (terminals) => {
    // of one behind a shell or a launcher nobody knows before it says so itself
    expect(await seen(terminals.map(({ told, agent, front }) => ({ told, commands: [...front, agent.argv] })))).toEqual(terminals.map(({ told, agent, front }) => all(told ? WORDS[told]! : front.length > 0 ? null : agent.id)));
  }), { numRuns: 12, examples: [[[of(null, "codex", "node", "/usr/local/bin/codex")]], [hermes.map((agent) => ({ told: null, agent, front: [] }))], [[of("grok-build", "grok", "grok")]], [LIKE_OMO.map((argv) => ({ told: null, agent: { id: null, argv }, front: [] }))]] });
}, 60_000);

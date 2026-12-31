import { expect, it } from "bun:test";
import { agentOf } from "../agents/index.ts";
import { DRAWINGS, type View } from "../agents/pastes.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Chats, nameOf } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

const OWN = "/shop/own.jsonl", OTHER = "/shop/other.jsonl";
/** The conversation of a pane with this terminal, where the folder has two records of its agent. */
async function shownIn(id: string, said: Readonly<Record<string, readonly string[]>>, terminal: string): Promise<string | null> {
  const agent = agentOf(id)!, { records } = agent;
  Object.assign(agent, { records: { of: async () => [OTHER, OWN], mark: async () => "1", read: async (path: string) => ({ entries: [], shown: said[path], before: null, after: "1" }) } });
  try {
    return (await new Chats({
      kind: "herdr", history: async () => terminal, screen: async () => terminal, state: async () => ({ agent: id, status: "idle", mark: "1", since: null }),
      running: async () => ({ folder: "/shop", processes: [{ pid: 2 ** 30, argv: [id] }], session: null }),
    } as unknown as Runtime).read("p")).conversation;
  } finally { Object.assign(agent, { records }); }
}

/** Lines of a record, none of which begins like another. */
const lines = (...words: string[]): fc.Arbitrary<string[]> => fc.array(fc.array(fc.constantFrom(...words), { minLength: 4, maxLength: 12 }), { minLength: 1, maxLength: 9 }).map((all) => all.map((line, at) => `${at + 1} ${line.join(" ")}`));
it("takes nothing that stands in the line of an agent for its conversation, also where that is another one's and only its end is in sight (#8910)", async () => {
  const names = DRAWINGS.map(({ agent, of }) => `${agent} ${of}`), size = fc.record({ columns: fc.integer({ min: 40, max: 120 }), rows: fc.integer({ min: 14, max: 40 }) });
  await fc.assert(fc.asyncProperty(fc.constantFrom(...names), lines("order", "bread", "oven", "가게"), lines("login", "button", "colour", "화면"), size, async (name, own, other, size) => {
    const drawing = DRAWINGS[names.indexOf(name)]!, view: View = { ...size, over: own, proposes: "" }, held = { paste: other.join("\n") }, line = drawing.line(held, view), screen = drawing.screen(view, held, line).join("\n");
    // where nothing tells the line from the rest, its words may be anybody's. Colours alone do for the end of a long text in Hermes, and what a terminal has kept has none
    fc.pre(agentOf(drawing.agent)!.input!(screen) !== null && !(drawing.agent === "hermes" && line.cut));
    expect(await shownIn(drawing.agent, { [OWN]: own, [OTHER]: other }, Bun.stripANSI(screen))).toBe(nameOf(OWN));
  }), { examples: names.map((name) => [name, ["1 order bread oven order"], Array.from({ length: 9 }, () => "login button colour login button colour login"), { columns: 40, rows: 15 }]) });
});

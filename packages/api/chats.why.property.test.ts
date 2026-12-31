import { afterEach, expect, it } from "bun:test";
import type { Claim, Records } from "../agents/agent.ts";
import { AGENTS } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

/** Every agent with a record, whose own reader rests here: which conversation is a pane's is all that this is about. */
const readers = AGENTS.filter(({ records }) => records).map((agent) => ({ agent, records: agent.records! }));
afterEach(() => { for (const { agent, records } of readers) Object.assign(agent, { records }); });
const fake = { of: async () => [], mark: async () => "1", read: async () => ({ entries: [{ type: "text", id: "1", at: null, text: "It is done." }], shown: ["It is done."], before: null, after: "2" }) } as unknown as Records;

const WHYS = { elsewhere: undefined, agent: undefined, unsure: null, none: undefined, found: "/shop/a.jsonl" } as const satisfies Record<string, Claim>;
it("says why a chat is only the text of its terminal, whatever its agent is, and nothing of that where it has the conversation (#3729, #7244)", async () => {
  for (const { agent } of readers) Object.assign(agent, { records: fake });
  await fc.assert(fc.asyncProperty(fc.constantFrom(...readers.map(({ agent }) => agent.id)), fc.constantFrom("letta", "droid", "amp", "whatever comes next"), fc.constantFrom(...Object.keys(WHYS) as (keyof typeof WHYS)[]), async (known, other, why) => {
    const chats = new Chats({
      kind: "herdr", ...why === "elsewhere" && { elsewhere: "mini" }, state: async () => ({ agent: why === "agent" ? other : known, status: "idle", mark: "1", since: 1 }),
      history: async () => "● It is done.\n", screen: async () => "", running: async () => ({ folder: "/shop", processes: [{ pid: 7, argv: [known] }], session: null, held: () => WHYS[why] }),
    } as Partial<Runtime> as Runtime), chat = await chats.read("p");
    expect([chat.from, chat.why]).toEqual(why === "found" ? ["record", undefined] : ["screen", why]);
  }), { examples: [["claude", "letta", "unsure"], ["opencode", "letta", "none"], ["claude", "droid", "agent"]] });
});

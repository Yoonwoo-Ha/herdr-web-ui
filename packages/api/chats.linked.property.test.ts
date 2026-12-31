import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

it("keeps the live Codex thread through a linked sessions folder, whether a list or a lock names it (#8887)", async () => {
  const team = fc.nat(999).map((n) => `Team ${n}`);
  await fc.assert(fc.asyncProperty(fc.constantFrom("list", "lock"), team, fc.constantFrom("And the next one", "/new", "다음"), async (by, team, words) => {
    const agent = agentOf("codex")!, original = agent.records!, home = realpathSync(mkdtempSync(join(tmpdir(), "chats-"))), name = "sessions/2026/12/31/rollout-2026-12-31T12-00-00-01a2bafa-662b-77b2-8bff-916be58afbb1.jsonl";
    mkdirSync(dirname(join(home, "own", name)), { recursive: true });
    mkdirSync(join(home, team));
    symlinkSync(join(home, "own/sessions"), join(home, team, "sessions"), "dir");
    writeFileSync(join(home, "own", name), "");
    // Codex lists it by the link. A lock tells where the file really is
    const record = join(home, "own", name), listed = join(home, team, name), all = ["Look at the login page", "It has two forms now"];
    Object.assign(agent, { records: { of: async () => [listed], mark: async () => "1", read: async () => ({ entries: all.map((text, at) => ({ type: "text" as const, id: String(at), at: null, text })), shown: all, before: null, after: "1" }) } });
    let isHidden = false, proof: string = by;
    const chats = new Chats({
      kind: "herdr-core", state: async () => ({ agent: "codex", status: "idle", mark: "1", since: 1 }), history: async () => all.join("\n"),
      running: async () => ({ folder: "/shop", processes: [{ pid: 42, argv: ["codex"] }], session: null, held: async () => proof === "single" ? record : proof === "lock" ? { among: [record] } : undefined }),
      displayed: async () => isHidden ? null : { record, listed, check: async () => true },
    } as unknown as Runtime);
    try {
      const { from, conversation } = await chats.read("p"), left = async (said = "") => [await chats.hasLeft("p", conversation, said), await chats.hasLeft("p", "another", said)];
      expect([from, await left(), await left(words)]).toEqual(["record", [false, true], [false, true]]);
      // The same process can open a rollout after we read the chat, or start holding several.
      proof = by === "list" ? "lock" : "list";
      expect(await left(words)).toEqual([false, true]);
      // the words in its line stand over what names the thread
      isHidden = true;
      expect(await left(words)).toEqual([false, true]);
      proof = by;
      expect(await left(words)).toEqual([false, true]);
      proof = "single";
      expect(await left(words)).toEqual([false, true]);
      expect((await chats.read("p")).conversation).toBe(conversation);
    } finally { Object.assign(agent, { records: original }); rmSync(home, { recursive: true }); }
  }), { numRuns: 30, examples: [["list", "team", "And the next one"], ["lock", "team", "And the next one"]] });
});

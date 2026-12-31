import { afterAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Event, Pane } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { List } from "./list.ts";
import type { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";

const root = mkdtempSync(join(tmpdir(), "list-handed-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** What happens in the conversation, one after the other, each a second after the one before. The page is handed over between two of them. */
const steps = fc.array(fc.constantFrom("person" as const, "agent" as const, "ends" as const, "notice" as const), { minLength: 1, maxLength: 8 });
const status = fc.constantFrom("working" as const, "done" as const, "idle" as const, "blocked" as const);

let made = 0;
it("shows an agent that handed its page over at work while it works on what somebody said to it since, and as one that waits at any other time (#8250)", async () => {
  await fc.assert(fc.asyncProperty(steps, fc.nat({ max: 8 }), status, fc.boolean(), async (all, before, status, background) => {
    const begun = Date.now() - 60_000, file = join(root, `${++made}.jsonl`), at = begun + before * 1_000 + 500, agent = agentOf("claude")!;
    const line = (is: typeof all[number], i: number): object => {
      const common = { uuid: `u${i}`, parentUuid: i > 0 ? `u${i - 1}` : null, sessionId: "one", timestamp: new Date(begun + (i + 1) * 1_000).toISOString() };
      return is === "agent" || is === "ends" ? { ...common, type: "assistant", message: { id: `m${i}`, role: "assistant", stop_reason: is === "ends" ? "end_turn" : null, content: [{ type: "text", text: "Yes" }] } }
        : { ...common, type: "user", ...is === "notice" && { origin: { kind: "task-notification" } }, message: { role: "user", content: is === "notice" ? "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command \"x\" completed</summary>\n</task-notification>" : `Say ${i}` } };
    };
    // somebody began the conversation, long before the page
    writeFileSync(file, [{ type: "user", uuid: "first", parentUuid: null, sessionId: "one", timestamp: new Date(begun - 60_000).toISOString(), message: { role: "user", content: "Begin" } }, ...all.map(line)].map((one) => `${JSON.stringify(one)}\n`).join(""));
    const pane: Pane = { kind: "pane", id: "p", title: "Shop", folder: root, agent: { id: "claude", name: "Claude Code" }, status, since: begun, ...background && status === "working" && { background } };
    const runtime = { kind: "herdr", read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [{ ...pane, given: null, titled: "Shop", terminal: "1" }], marks: new Map([["p", "1"]]) }), state: async () => null, screen: async () => "", history: async () => "", running: async () => ({ folder: root, session: null, processes: [] }) } as unknown as Runtime;
    const chats = new Chats(runtime), handed = { at, reason: "Sign in, please" };
    chats.find = async () => ({ terminal: "", folder: root, processes: [], agent, program: undefined, chat: { record: file, conversation: "one", records: agent.records!, agrees: true, sure: true } });
    const list = new List(runtime, "desk", 1_000, chats, undefined, { of: async (panes: Pane[]) => panes } as unknown as Rests, null, () => ({ handed }));
    await list.refresh();
    const shown = (list.all() as Event & { type: "all" }).entities.find(({ kind }) => kind === "pane") as Pane;
    const last = all.lastIndexOf("person"), talks = last >= before && !all.includes("ends", last), works = status === "working" && !background && talks;
    expect([shown.status, shown.handed]).toEqual([works ? "working" : "blocked", handed]);
  }), { examples: [[["person"], 0, "working", false], [["person", "agent"], 0, "done", false], [["person", "agent"], 1, "working", false], [["notice"], 0, "working", false], [["person"], 0, "working", true], [["person", "ends", "notice"], 0, "working", false], [["person", "ends", "person"], 0, "working", false]] });
}, 60_000);

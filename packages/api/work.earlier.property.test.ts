import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Chats } from "./chats.ts";
import type { Runtime } from "./runtime.ts";
import { conversations } from "./work.ts";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "work-past-"))), readers = AGENTS.flatMap((agent) => agent.start && agent.records ? [{ id: agent.id, records: agent.records }] : []);
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

type Told = "tells" | "rejects" | "throws";
/** What a reader answers whose database is locked, broken or of another version: it may say so at once. */
function said<Value>(told: Told, value: Value): Promise<Value> {
  if (told === "throws") throw new Error("database is locked");
  return told === "tells" ? Promise.resolve(value) : Promise.reject(new Error("database is locked"));
}

test("the list of earlier conversations has all that can be read, whatever the store of one agent cannot tell (#8881)", async () => {
  const none = (): never => { throw new Error("Only looks"); }, runtime = { kind: "herdr", type: none, open: none, change: none, watched: none, seen: none, screen: none, state: none, history: none, running: none, read: async () => ({ version: "1", workspaces: [], tabs: [], marks: new Map(), panes: [] }) } as unknown as Runtime;
  const told = fc.constantFrom<Told>("tells", "rejects", "throws"), each = fc.record({ of: told, about: told, first: told });
  let now: { of: Told; about: Told; first: Told }[] = [];
  const spies = readers.flatMap(({ id, records }, n) => [
    spyOn(records, "of").mockImplementation(() => said(now[n]!.of, [`/store#${id}`])),
    spyOn(records, "about").mockImplementation(() => said(now[n]!.about, { resume: id, folder, title: `The order of ${id}`, at: n })),
    ...records.first ? [spyOn(records as Required<typeof records>, "first").mockImplementation(() => said(now[n]!.first, "Look at the cart"))] : [],
  ]);
  try {
    await fc.assert(fc.asyncProperty(fc.array(each, { minLength: readers.length, maxLength: readers.length }), async (all) => {
      now = all;
      const found = (await conversations(runtime, new Chats(runtime), folder)).conversations;
      expect(found.map(({ resume, first }) => ({ resume, first }))).toEqual(readers.flatMap(({ id, records }, n) => all[n]!.of === "tells" && all[n]!.about === "tells" ? [{ resume: id, first: records.first && all[n]!.first === "tells" ? "Look at the cart" : undefined }] : []).reverse());
    }), { examples: [[readers.map(({ id }) => ({ of: "tells", about: "tells", first: id === "hermes" ? "throws" : "tells" }))]] });
  } finally { for (const spy of spies) spy.mockRestore(); }
});

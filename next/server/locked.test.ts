import { expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { LOCKED } from "./closing.ts";
import { createNext, type Host } from "./index.ts";
import type { Reading, Runtime } from "./runtime.ts";

const pane = (id: string) => ({ kind: "pane", id, agent: null, status: "idle", folder: "/shop", given: null, titled: null, terminal: "" });
const reading = {
  version: "1", marks: new Map(), tabs: [{ kind: "tab", id: "t1", name: null, shape: { pane: "p1" }, alone: null }, { kind: "tab", id: "t2", name: null, shape: { pane: "p2" }, alone: null }],
  workspaces: [{ kind: "workspace", id: "w1", name: "shop", tabs: ["t1"], panes: ["p1"], folder: "/shop" }, { kind: "workspace", id: "w2", name: "tools", tabs: ["t2"], panes: ["p2"], folder: "/tools" }],
  panes: [pane("p1"), pane("p2")],
} as unknown as Reading;

it("ends no agent that is locked, whatever asks for it", async () => {
  const done: object[] = [], next = createNext({ kind: "herdr", read: async () => reading, change: async (wanted: object) => { done.push(wanted); return null; } } as unknown as Runtime, null, {
    usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [], typed() {}, seen() {}, pins: { all: () => [{ kind: "pane", id: "p1", locked: true }], pin() {} },
  } as unknown as Host);
  const change = async (body: object): Promise<string | undefined> => (await (await next.fetch(new Request("http://pc/v1/layout", { method: "POST", body: JSON.stringify(body) })))!.json() as { error?: { message: string } }).error?.message;
  for (const wanted of [{ do: "close", pane: "p1" }, { do: "close_tab", tab: "t1" }, { do: "close_workspace", workspace: "w1" }, { do: "delete_worktree", workspace: "w1", folder: tmpdir() }]) expect([wanted.do, await change(wanted)]).toEqual([wanted.do, LOCKED]);
  expect(done).toEqual([]);
  expect(await change({ do: "close", pane: "p2" })).toBeUndefined();
  expect(done).toEqual([{ do: "close", pane: "p2" }]);
  await next.stop();
});

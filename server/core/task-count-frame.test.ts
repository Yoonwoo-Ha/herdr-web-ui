import { expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import type { HerdrPane, ServerMessage } from "../../shared/protocol.ts";
import { applyPaneStatus } from "../../src/lib/snapshot.ts";
import * as kimi from "../kimi.ts";
import { handlers, hub } from "./status.fake.ts";

it("a Kimi count frame preserves the machine epoch and another pane's finish ID", async () => {
  const h = hub();
  const done: HerdrPane = { pane_id: "codex", agent: "codex", agent_status: "done", tab_id: "t", workspace_id: "w", terminal_id: "a", focused: false, revision: 1 };
  const pane: HerdrPane = { ...done, pane_id: "kimi", agent: "kimi", agent_status: "idle", terminal_id: "b" };
  h.herdrSays(done);
  handlers.onStatus(done.pane_id, "working", "codex");
  handlers.onStatus(done.pane_id, "done", "codex");
  const before = await h.snapshot();
  expect(before.panes[0]?.finish_id).toBe(1);
  handlers.onStatus(pane.pane_id, "idle", "kimi");
  const send = spyOn(h.client, "send");
  const lookup = spyOn(kimi, "resolveKimiTasks").mockResolvedValue({
    path: join(import.meta.dir, "../fixtures/kimi/kimi-2.8.1-background-task.jsonl"), owner: "main", started: 0,
  });
  try {
    await h.status.taskAgents.track(pane);
    const frames: ServerMessage[] = send.mock.calls.map(([raw]) => JSON.parse(raw));
    const frame = frames.find((msg) => msg.type === "pane-status" && msg.pane_id === pane.pane_id && msg.background_tasks === 0);
    if (frame?.type !== "pane-status") throw new Error("missing Kimi count frame");
    const after = applyPaneStatus(before, frame.pane_id, frame.agent_status, frame.background_tasks, false, undefined, frame.finish_id, frame.finish_epoch);
    expect(after.panes[0]?.finish_id).toBe(1);
    expect(after.finish_epoch).toBe(before.finish_epoch);
    expect(frame.finish_id).toBe(0);
  } finally { lookup.mockRestore(); send.mockRestore(); }
});

import { expect, it } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { createViewerSelection } from "./codex.ts";
import { viewerSelection, VIEW_CHOICE } from "./codex-selection.ts";

const unix = it.skipIf(process.platform === "win32");
unix("the TUI selects a new generation on resume without storing message text or taking a title thread", () => {
  withTempDir("view-", dir => {
    const client = createViewerSelection(dir);
    const result = (id: number, thread: string) => client.response(JSON.stringify({ id, result: { thread: { id: thread, turns: ["private text"] } } }));
    client.request(JSON.stringify({ id: 1, method: "thread/start", params: { threadSource: "user" } }));
    result(1, "a");
    const first = viewerSelection(dir);
    expect(first).toMatchObject({ threadId: "a", fresh: true });
    client.request(JSON.stringify({ id: 2, method: "thread/start", params: { ephemeral: true, threadSource: "thread_title" } }));
    result(2, "child");
    expect(viewerSelection(dir)).toEqual(first);
    client.request(JSON.stringify({ id: 3, method: "thread/start", params: {} }));
    expect(viewerSelection(dir)).toBeNull();
    result(3, "b");
    client.request(JSON.stringify({ id: 4, method: "thread/resume", params: { threadId: "a" } }));
    expect(viewerSelection(dir)).toBeNull();
    result(4, "a");
    expect(viewerSelection(dir)).toMatchObject({ threadId: "a", fresh: false });
    expect(viewerSelection(dir)?.selection).not.toBe(first!.selection);
    client.request(JSON.stringify({ id: 5, method: "thread/unsubscribe", params: { threadId: "b" } }));
    expect(viewerSelection(dir)?.threadId).toBe("a");
    expect(readdirSync(dir)).toEqual([VIEW_CHOICE]);
    expect(readFileSync(join(dir, VIEW_CHOICE), "utf8")).not.toContain("private text");
    client.close();
    expect(viewerSelection(dir)).toBeNull();
  });
});

unix("stale, mismatched, malformed and child replies cannot authorize a selection", () => {
  withTempDir("view-", dir => {
    const client = createViewerSelection(dir);
    for (const id of [1, 2]) client.request(JSON.stringify({ id, method: "thread/resume", params: { threadId: "b" } }));
    client.response("not-json");
    client.response(JSON.stringify({ id: 1, result: { thread: { id: "b" } } }));
    expect(viewerSelection(dir)).toBeNull();
    client.response(JSON.stringify({ id: 2, result: { thread: { id: "a" } } }));
    expect(viewerSelection(dir)).toBeNull();
    client.request(JSON.stringify({ id: "a", method: "thread/start", params: {} }));
    client.response(JSON.stringify({ id: "a", result: { thread: { id: "other", parentThreadId: "main" } } }));
    expect(viewerSelection(dir)).toBeNull();
  });
});

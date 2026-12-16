import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as herdr from "../herdr/client.ts";
import * as store from "./transcript-state.ts";
import * as display from "../agents/codex/codex-display.ts";
import * as codex from "../agents/codex/codex.ts";
import * as observer from "../agents/codex/codex-live.ts";
import { processStartIdentity } from "../platform/process-start.ts";
import { CodexPreview } from "./codex-preview.ts";

describe.skipIf(process.platform !== "linux" && process.platform !== "darwin")("watched Codex preview", () => {
  const pane = { pane_id: "preview", tab_id: "tab", workspace_id: "workspace", terminal_id: "original",
    cwd: "/project", agent: "codex", agent_status: "working" as const, focused: true, revision: 1 };
  const target = { terminal: pane.terminal_id, home: "/store", path: "/store/sessions/rollout.jsonl", file: "file",
    socket: herdr.herdrSocketPath(), turnId: "turn", threadId: "thread", prompt: "forecast", history_id: "history", transcript_bytes: 42 };
  const rule = "─".repeat(60);
  const screen = ["› forecast", "", "• A cold front", "", rule, "› Ask Codex to do anything", rule, "  ← for agents · esc to interrupt"].join("\n");
  const replies: string[] = [];
  let receive: ((text: string | null) => void) | undefined;
  let verified: (() => boolean) | undefined;
  let disposed: number;
  let terminal: string;
  let path: string;
  let current: boolean;
  let watch: CodexPreview;
  let restore: () => void;

  async function until(predicate: () => boolean) {
    const deadline = Date.now() + 3000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("preview did not reach the expected state");
      watch.poll();
      await Bun.sleep(10);
    }
  }

  beforeEach(() => {
    replies.length = 0; disposed = 0; terminal = pane.terminal_id; path = target.path; current = true;
    receive = undefined; verified = undefined;
    const selection = spyOn(store, "codexPreviewTarget").mockReturnValue(target);
    const session = spyOn(herdr, "sessionSnapshot").mockImplementation(async () => ({
      panes: [{ ...pane, terminal_id: terminal }], version: "test", protocol: 1, agents: [], layouts: [], tabs: [], workspaces: [],
    }));
    const read = spyOn(herdr, "paneRead").mockResolvedValue({ ...pane, text: screen, format: "text", source: "detection", truncated: false });
    const foreground = spyOn(display, "codexDisplayProcess").mockResolvedValue({
      pid: process.pid, home: target.home, birth: processStartIdentity(process.pid)!,
    });
    const selected = spyOn(codex, "codexTranscriptPath").mockImplementation(async () => ({ path, how: "inferred" as const }));
    const live = spyOn(observer, "observeCodexReply").mockImplementation((_target, changed, check) => {
      receive = changed;
      verified = check;
      return () => { disposed++; };
    });
    restore = () => { for (const mock of [selection, session, read, foreground, selected, live]) mock.mockRestore(); };
    watch = new CodexPreview(pane.pane_id, target, () => current, (frame) => {
      expect(frame.codex_preview).toMatchObject({ history_id: "history", transcript_bytes: 42 });
      replies.push(frame.codex_preview!.text);
    });
  });

  afterEach(() => { watch.close(); restore(); });

  it("replaces screen text with native Markdown and ignores late updates after unwatch", async () => {
    await until(() => replies.length > 0);
    receive!("A **cold** front");
    await until(() => replies.length > 1);
    watch.close();
    expect(verified!()).toBe(false);
    receive!("A stale reply");
    expect(replies).toEqual(["A cold front", "A **cold** front"]);
    expect(disposed).toBe(1);
  });

  it.each(["terminal", "thread", "revision"])("stops delivery after a changed %s", async change => {
    await until(() => receive !== undefined);
    if (change === "terminal") terminal = "replacement";
    if (change === "thread") path = "/store/sessions/other.jsonl";
    if (change === "revision") current = false;
    receive!("Not for this view");
    await until(() => disposed > 0);
    expect(replies).toEqual([]);
  });
});

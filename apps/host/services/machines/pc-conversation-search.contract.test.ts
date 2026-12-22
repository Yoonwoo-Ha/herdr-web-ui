import { expect, it } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withEnv, withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { claudeProjectDir } from "../../agents/claude/claude-store.ts";
import { herdrRpc, workspaceClose, workspaceCreate } from "../../herdr/client.ts";
import { forgetTranscriptState } from "../../panes/transcript-state.ts";
import { expectSearchedByItsReaders, featuresOf, withSearchedPc } from "./pc-conversation-search.test-helpers.ts";

const SESSION = "7d2e8f40-3b59-4ca7-9f16-0a4b7d3e2c85";

/** 120 prompts, so three pages: the words are in the first page's answer, the last page's prompt and every tool's output. */
function transcript(cwd: string): string {
  const at = (n: number, step: number) => new Date(Date.parse("2026-10-27T03:00:00.000Z") + (n * 4 + step) * 1000).toISOString();
  return Array.from({ length: 120 }, (_, n) => [
    { type: "user", timestamp: at(n, 0), cwd, uuid: `u${n}`, message: { role: "user", content: n === 5 ? "Why does the deploy script fail?" : `prompt ${n}` } },
    { type: "assistant", timestamp: at(n, 1), cwd, uuid: `c${n}`, message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_${n}`, name: "Bash", input: { command: "make" } }] } },
    { type: "user", timestamp: at(n, 2), cwd, uuid: `r${n}`, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${n}`, content: "the deploy script printed this" }] } },
    { type: "assistant", timestamp: at(n, 3), cwd, uuid: `a${n}`, message: { role: "assistant", content: [{ type: "text", text: n === 110 ? "The deploy script needs its token." : `answer ${n}` }] } },
  ].map((line) => JSON.stringify(line)).join("\n")).join("\n") + "\n";
}

it("finds what was said in a Claude chat on another PC, earlier pages included, through the SDK and for whoever may read it", () =>
  withTempDir("pc-search-home-", async (made) => {
    const home = realpathSync(made);
    const file = join(home, ".claude", "projects", claudeProjectDir(home), `${SESSION}.jsonl`);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, transcript(home));
    await withEnv({ HOME: home }, async () => {
      forgetTranscriptState();
      const { workspace, root_pane: { pane_id: paneId } } = await workspaceCreate({ cwd: home, label: "ovis-test-pc-conversation-search" });
      try {
        await herdrRpc("pane.report_agent", { pane_id: paneId, source: "manual", agent: "claude", state: "idle" });
        await herdrRpc("pane.report_agent_session", { pane_id: paneId, source: "herdr:claude", agent: "claude", seq: Date.now() * 1000, agent_session_id: SESSION });
        await withSearchedPc(async (pc) => {
          expect(await featuresOf(pc)).toContain("conversation-search");
          expect((await pc.matches(paneId, "Deploy  Script")).map(({ role, before, match, after }) => ({ role, before, match, after }))).toEqual([
            { role: "assistant", before: "The ", match: "deploy script", after: " needs its token." },
            { role: "user", before: "Why does the ", match: "deploy script", after: " fail?" },
          ]);
          await expectSearchedByItsReaders(pc, paneId, "deploy");
          // that PC's own refusals come through as it words them
          const changed = await pc.ask("owner", "pane/conversation/search", { pane_id: paneId, q: "deploy", before: "0", history_id: "another" });
          expect([changed.status, (await changed.json() as { error: { code: string } }).error.code]).toEqual([409, "history_changed"]);
        });
      } finally {
        await workspaceClose(workspace.workspace_id);
        forgetTranscriptState();
      }
    });
  }), 60_000);

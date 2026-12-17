import { describe, expect, it } from "bun:test";

import type { ConversationTurn } from "../../../../packages/protocol/conversation.ts";
import type { PullRequestOverviewItem } from "../../../../packages/protocol/pull-request.ts";
import { indexPrsByWorkspace } from "../../../web/src/lib/useSidebarPullRequests.ts";
import { extractPullRequestRefsFromTurns } from "./session-prs.ts";

describe("extractPullRequestRefsFromTurns", () => {
  it("extracts GitHub PR URLs from user and assistant text newest-first and deduplicates case-insensitively", () => {
    const turns: ConversationTurn[] = [
      {
        role: "user",
        ts: null,
        parts: [
          { kind: "text", text: "Check https://github.com/ovis-sh/ovis/pull/6923/files and https://github.com/ovis-sh/ovis/pull/6929#issuecomment-123." },
        ],
      },
      {
        role: "assistant",
        ts: null,
        parts: [
          { kind: "text", text: "Opened [PR #7004](https://github.com/ovis-sh/ovis/pull/7004) after https://github.com/Ovis-Sh/Ovis/pull/6923." },
        ],
      },
    ];

    expect(extractPullRequestRefsFromTurns(turns)).toEqual([
      { repo: "Ovis-Sh/Ovis", number: 6923 },
      { repo: "ovis-sh/ovis", number: 7004 },
      { repo: "ovis-sh/ovis", number: 6929 },
    ]);
  });

  it("extracts PR URLs from gh/pr-merge shell tool outputs while ignoring file-read tools like Read", () => {
    const turns: ConversationTurn[] = [
      {
        role: "assistant",
        ts: null,
        parts: [
          {
            kind: "tool",
            name: "Read",
            summary: "Read CHANGELOG.md",
            input: '{"path":"CHANGELOG.md"}',
            output: "See https://github.com/other/dep/pull/999 for details",
          },
          {
            kind: "tool",
            name: "Grep",
            summary: "Search docs",
            input: "pull/",
            output: "https://github.com/other/docs/pull/888",
          },
          {
            kind: "tool",
            name: "Bash",
            summary: "gh pr create",
            input: "gh pr create --title 'feat: x'",
            output: "https://github.com/ovis-sh/ovis/pull/7010\n",
          },
          {
            kind: "tool",
            name: "Bash",
            summary: "cat README.md",
            input: "cat README.md",
            output: "https://github.com/unrelated/repo/pull/555",
          },
        ],
      },
    ];

    expect(extractPullRequestRefsFromTurns(turns)).toEqual([
      { repo: "ovis-sh/ovis", number: 7010 },
    ]);
  });

  it("caps extracted PR references to maxCount", () => {
    const urls = Array.from({ length: 12 }, (_, idx) => `https://github.com/ovis-sh/ovis/pull/${idx + 1}`).join(" ");
    const turns: ConversationTurn[] = [
      { role: "assistant", ts: null, parts: [{ kind: "text", text: urls }] },
    ];
    const refs = extractPullRequestRefsFromTurns(turns, 5);
    expect(refs).toEqual([
      { repo: "ovis-sh/ovis", number: 12 },
      { repo: "ovis-sh/ovis", number: 11 },
      { repo: "ovis-sh/ovis", number: 10 },
      { repo: "ovis-sh/ovis", number: 9 },
      { repo: "ovis-sh/ovis", number: 8 },
    ]);
  });
});

describe("indexPrsByWorkspace", () => {
  it("indexes PRs under both primary workspace_id and linked_workspace_ids without duplicates", () => {
    const pr: PullRequestOverviewItem = {
      repo: "ovis-sh/ovis",
      repo_name: "ovis",
      host: "github",
      number: 7004,
      title: "feat(sidebar): show worktree PR list first",
      url: "https://github.com/ovis-sh/ovis/pull/7004",
      head_ref: "feat/worktree-pr-list-first",
      base_ref: "main",
      state: "open",
      draft: false,
      author: "devswha",
      checks_state: "pass",
      checks_label: "All checks passed",
      review_decision: null,
      workspace_id: "ws-worktree",
      linked_workspace_ids: ["ws-main-omo", "ws-worktree"],
      pane_id: "p1",
      repo_workspace_id: "ws-main-omo",
    };

    const byWs = indexPrsByWorkspace({ items: [pr], repos_checked: 1, cli_warning: null });
    expect(byWs.get("ws-worktree")).toEqual([pr]);
    expect(byWs.get("ws-main-omo")).toEqual([pr]);
  });
});

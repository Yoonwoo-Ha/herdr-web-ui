# A worktree for each code task

Give each code-changing worker one worktree, one branch and a set of files to edit. Keep
your own pane separate. Read-only tasks can use `tasks.start` without a worktree.
Never let two workers edit the same file. A worker does not publish unless the person
asked for that exact push or pull request.

## Create the worker

Choose the intended base and create a worktree with a new branch. Keep the returned workspace ID, pane ID, checkout path and branch.

```sh
ovis sdk call workspaces.worktrees_create --input '{"workspaceId":"WORKSPACE_ID","branch":"fix/parser","base":"origin/main","label":"fix parser","agent":{"kind":"claude","args":["--model","MODEL","--effort","high"]}}'
ovis sdk call workspaces.worktrees_list --input '{"workspaceId":"WORKSPACE_ID"}'
```

If creation reports `linked_worktree_source`, this checkout cannot create a linked
worktree. If a lost response may have created one, list before retrying. A worktree
agent may ask for folder trust. Only answer for a folder this run created when the
person authorized both hands-off work and trust. Follow the base check in
`ovis sdk guide orchestration`.

## Write the brief

Include the brief directly in the prompt. Specify the outcome, base revision,
files the worker owns, checks and publishing limits. Keep secrets out of it.

## Hand off and watch

Wait for the new agent to be ready. Use `tasks.assign` with the exact
`target` from `sessions.list` and a new UUID key. Keep task IDs
and wait with one `ovis sdk follow` command. A report is a claim. Read the diff,
artifacts and tests yourself before closing the worker tab. Send corrections to the
same worker with a new key.

## Clean up

Remove only a worktree created in this run after its work is merged or dropped and the
worker is idle. Verify the checkout path and active panes, then run
`git -C "WORKTREE_PATH" status --porcelain --ignored --untracked-files=all`.
Removal also deletes ignored files. Treat every `!!` entry as unsaved unless a known
install or build recreates it. Leave personal files such as `.env` and notes, unsaved
changes, unknown processes and unmerged branches for the person. Never force removal
or run `git worktree prune`.

```sh
ovis sdk call workspaces.worktrees_remove --input '{"workspaceId":"WORKTREE_WORKSPACE","expectedCheckout":"WORKTREE_PATH","expectedGitId":"GIT_ID"}'
```

## Change a running model

Read `sessions.model` and pass its `binding` to `sessions.set_model` or
`sessions.set_reasoning`. A model change can alter the person's defaults, so ask first
unless their request explicitly includes it. Re-read after a refusal or unknown
outcome.

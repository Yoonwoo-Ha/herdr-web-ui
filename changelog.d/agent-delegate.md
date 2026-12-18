### Added
- An agent in an Ovis pane can hand a task to the agent in another open pane, then follow its state
  (accepted, working, waiting for approval, done, failed), read the result, cancel it and take it
  back (`sessions.delegate`, `sessions.delegations`, `sessions.cancel_delegation`, and the
  ovis-workspace skill). The host pins the target's conversation and sends each task once per key,
  with the asker's own access. A cancel never touches the target: a task not typed yet is stopped,
  one already typed is released (its delegator stops waiting). Chat shows each task as a small card
  on both panes, with a link to the other pane and Cancel. Ovis refuses a task back to its
  delegator, and a delegated task restricts no other input to either pane. Codex, Claude Code and Pi
  take tasks; any other pane, or one with no confirmed conversation, takes none: use its Terminal.

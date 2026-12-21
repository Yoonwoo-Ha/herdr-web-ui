### Added
- The `ovis-workspace` skill explains how one agent coordinates several workers: a worktree and pull request per code
  task, a brief and report file, watching them together, and cleanup. Read it with `ovis sdk guide worktrees`.

### Fixed
- Switching the model of a new Claude Code tab on herdr-core no longer reports a failure after the switch worked.
- A model or effort change that the agent did not confirm in time or did not answer now answers `outcome_unknown` instead of
  `model_change_failed`, so a script does not take it for a refusal. A slow pi can still answer `applied: false`.
- `ovis sdk list` and `ovis sdk describe` accept `--url` like `ovis sdk call`.
- A model change is typed only when the agent's box is still empty with no question open at that moment, and only into an
  identified conversation. Claude Code's "model not changed" is reported as a refusal at once.

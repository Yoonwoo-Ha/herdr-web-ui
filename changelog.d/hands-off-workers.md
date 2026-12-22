### Added
- Tell an agent to run its workers without you ("do it yourself", "don't ask me") and it answers their ordinary
  prompts itself, one at a time, including a push or pull request you asked for, of a worker's own branch. Sign-ins,
  secrets, payments, deploys, releases, merges, other publishing, deletions and raised permissions still come to you,
  and only your own message can start such a run. Whether to trust a folder comes to you too, unless you also say
  "trust the folders you create": then it answers for its own new worktrees, and never for a pull request, a fork or
  another person's branch.

### Changed
- Agents started by another agent or a script (`ovis sdk`, `ovis mcp`) use the permission you saved for them in
  Settings → Permissions, so workers no longer ask again about what you already settled. A call that sets permissions
  or tools itself is kept as written.
- The `ovis-workspace` skill is shorter. An agent that coordinates workers opens, follows up, recovers and closes its own
  tabs without asking, and puts what is left for you in one message.

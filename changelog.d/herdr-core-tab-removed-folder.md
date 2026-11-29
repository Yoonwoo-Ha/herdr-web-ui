### Fixed
- On a herdr-core server, a tab created with no folder given, in a workspace whose first pane's
  folder was removed (a deleted worktree), starts its shell at home instead of failing to start,
  as a split already did.

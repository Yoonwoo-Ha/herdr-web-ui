### Added
- An agent skill, `skills/ovis-workspace/SKILL.md`: a coding agent running in an Ovis terminal finds its
  own pane, lists the workspaces, tabs and panes that are open, opens a tab (with a shell or an agent)
  and splits a pane through `ovis sdk call`. It closes only what it opened, and leaves the tabs you
  opened and your other PCs alone unless you say otherwise.

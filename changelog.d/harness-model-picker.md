### Changed
- New workspaces, tabs and worktrees offer the same model list as **Settings → Models**.
  You can still enter a model ID by hand. Picking a model limits the effort choices to the
  levels it reports and the agent can launch with.
- The same model picker now opens in Chat, Settings and new sessions. Search by name,
  provider or ID, filter by provider and star favorites for each PC and agent. The picker
  shows full IDs when names match and keeps reasoning levels beside the list on wide screens.
- Reasoning levels keep the agent's original spelling, such as `high` and `xhigh`, in every language.
- Gemini models and the Google filter use the Antigravity icon. Gemini CLI keeps its own icon in the agent list.

### Fixed
- Switching PCs or sessions clears the previous model controls. A late reply can no longer
  change the model shown for the next session.
- The FAP model picker shows **Default** until it knows the current model and restores the
  previous selection if the agent refuses a change.

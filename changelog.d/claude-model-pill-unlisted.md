### Fixed
- The chat's model pill on a Claude Code pane no longer says "Could not read the agent's models:
  internal error" when Claude Code does not list its models to Ovis (it fails to start or answers
  too late): the pill says to pick the model in Claude's terminal with /model instead, and a pane
  whose conversation cannot be read yet still lists Claude's models.

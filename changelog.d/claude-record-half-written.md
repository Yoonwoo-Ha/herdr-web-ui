### Fixed
- A message to Claude Code is no longer refused now and then because Ovis read the small file where Claude keeps its own
  state while Claude was writing it. Ovis now reads that file again.

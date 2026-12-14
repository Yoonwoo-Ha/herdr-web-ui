### Fixed
- Moving everything to herdr-core no longer rolls back the whole move when an agent reads transiently busy for a moment
  right before Ovis ends it: the pane gets a brief settle window (up to ~2.5 s) before aborting. When a pane still reads
  busy, or another check that names one stops the move, the move journal records which pane and which check it was.

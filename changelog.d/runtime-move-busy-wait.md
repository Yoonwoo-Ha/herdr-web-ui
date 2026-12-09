### Fixed
- Moving everything to herdr-core no longer rolls back the whole move when an agent reads busy for a moment right
  before Ovis ends it: the pane gets about ten seconds to settle back. A move that still stops says which pane and
  which check stopped it.

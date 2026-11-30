### Fixed
- An agent's child in a terminal (OmO above all) no longer keeps a finished turn open while its own
  background job runs: the turn ends as soon as the agent's hook tells it, so messages queued behind
  it go at once. A turn whose hook says the child began it by itself (OmO woken by its background
  work) is now told and ended as a turn of its own, and the queue waits for it.

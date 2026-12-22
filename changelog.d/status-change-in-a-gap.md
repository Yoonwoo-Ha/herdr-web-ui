### Fixed
- An agent that finishes, starts working or asks something just as another pane opens or closes no longer goes
  unnoticed when its own pane comes to the front in the same moment. Codex was hit most: its finish was told
  only when the next pane opened.
- On herdr-core, one short request that runs out while Ovis is still connecting no longer ends the connection
  for everything else that waits on it.

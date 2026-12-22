### Fixed
- A PC whose herdr-core has other machines added to it (`hc machine add`) no longer waits for them each
  time Ovis reads, splits or closes one of its own panes, so a machine that is far away or asleep does
  not slow this PC's Chat and layout. (by @brett19)

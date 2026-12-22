### Fixed
- A PC reached over SSH answers faster: Ovis keeps two connections to its bridge open for the next
  requests, so one no longer waits for a new connection to that PC first. At a distance of 50 ms a
  request takes about 50 ms instead of 150 ms. (by @brett19)

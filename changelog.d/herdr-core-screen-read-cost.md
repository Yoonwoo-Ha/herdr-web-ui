### Changed
- On herdr-core, reading a working agent's screen for a waiting card no longer reads the whole core
  each time: with 30 working agents the server sends herdr-core about half as many requests a second.

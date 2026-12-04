### Changed
- A terminal opened through the Ovis relay is back about 0.75 seconds sooner after its connection
  drops: the app tries again after a quarter second instead of a full second, as it already did on a
  direct connection, and only spreads its tries out further when several fail in a row.

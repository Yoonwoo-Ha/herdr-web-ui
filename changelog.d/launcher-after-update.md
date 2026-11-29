### Fixed
- An Ovis updated in Settings from a version before the native launcher now runs as two processes
  too: right after the update, and on every later start, the update's own launcher takes over from
  the older Bun helpers, and the older version's Stop still stops it. Where that launcher cannot start, Ovis keeps running the way
  it did before.

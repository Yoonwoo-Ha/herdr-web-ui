### Changed
- Chat Markdown rendering, syntax highlighting, and streaming updates are faster: completed
  Markdown blocks and short code highlights are served from bounded immutable caches, unchanged
  conversation turns preserve memoized references across polls, elapsed timers isolate their
  per-second ticks, and inline Markdown avoids subscribing to unrelated setting changes.

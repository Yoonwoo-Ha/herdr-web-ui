### Fixed
- `sessions.send` (the SDK, `ovis sdk call` and agents that write to each other) and a queued message no longer go into
  an editor that Codex opened with Ctrl+G on Linux or macOS. They were typed there with Enter, and the sender heard that
  the message went. Now nothing is typed, and the sender hears that Codex has one of its own screens open.

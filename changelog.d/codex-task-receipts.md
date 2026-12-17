### Added
- When the connection drops before the PC answers a message, Chat asks the PC what became of it as soon
  as it reconnects, and clears the draft if the PC took it instead of leaving it to be sent again. A retry
  of the same message is not sent twice while it waits in the queue or its turn still runs.
- For a Codex on its own server, the PC records which turn a message started and how that turn ended.
  When it cannot confirm an outcome, it says so instead of guessing.

### Changed
- `@ovis/sdk` session events can now carry `task-receipt` frames. Code that switches over every session
  frame type needs a branch for it; the SDK does not ask for receipts by itself.

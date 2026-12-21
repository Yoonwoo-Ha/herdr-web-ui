# D-0012: Delegate work through native terminals

- Date: 2026-12-21
- Choice: This supersedes D-0008. Ovis starts a worker in a visible terminal or assigns a task to a verified conversation in an existing terminal.
- Alternatives: Keep a separate driver for background threads alongside native tasks.
- Reason: The multiplexer owns terminal I/O and process lifetime. Ovis verifies the conversation and tracks delivery and reports. Each harness keeps its own permissions and recovery behavior.
- Link: docs/sdk-sessions.md

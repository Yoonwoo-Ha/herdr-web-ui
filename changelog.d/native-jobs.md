### Added
- Start a long command in its own herdr-core terminal and reconnect by job ID with the SDK or `jobs.*` tools. Short waits leave the process running. The host keeps its final output tail and exit status after a successful read.
- Open a native worker on a selected PC with `sessions.spawn`. The prompt goes through the caller's authenticated session connection after the target PC verifies the new conversation.
- Read worker reports from local Chat cards, include small files in a report and retrieve a published file with `tasks.artifact`. The CLI includes six offline guides under `ovis sdk guide`.

# D-0011: Preserve the agent's native terminal behavior by default

- Date: 2026-12-15
- Choice: Let the agent choose its backend on launch and resume. Require explicit opt-in to replace it. Keep Terminal usable when Chat cannot identify the conversation.
- Alternatives: Force a separate server per pane or add `--no-daemon` to saved Codex sessions so Chat can identify the transcript.
- Reason: Changing the backend affects session sharing, remote control and resource use even when nobody opens Chat. An initial thread ID can also become stale after a switch in the TUI.
- Link: https://github.com/ovis-sh/ovis/issues/1478

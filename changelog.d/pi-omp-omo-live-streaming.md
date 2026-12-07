### Added
- Stream live assistant text and thinking tokens over WebSocket (`conversation-delta`) for **Pi**,
  **OmP**, and **OmO** through their launch extensions and the sealed `ApprovalHub` socket, without
  waiting for a message to finish writing to disk. Multi-step turns with tool calls hand off cleanly
  to the transcript snapshot without duplicate text, and subagent/worker sessions remain isolated
  from the main pane.

### Fixed
- The server log now says which check refused a Chat send ("Not sent: the pane's terminal or agent
  session changed" and the other refusals): one `submit.refused` line with the code, the check's name,
  the agent and the delivery, never the message.

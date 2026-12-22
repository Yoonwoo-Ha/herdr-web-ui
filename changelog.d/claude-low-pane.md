### Fixed
- A Chat message taller than a low terminal pane is sent to Claude Code in its classic display. Its first rows leave the
  pane at the top there, so the message stayed in the input box without Enter. Ovis now reads those rows from the
  terminal's history, and presses Enter only when the whole box holds exactly the message.

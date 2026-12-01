### Fixed
- A chat message to a pane on herdr-core 0.1.20 or newer no longer fails after 10 seconds while text
  typed in that terminal is still unsent, only to be typed there later. After a few seconds Ovis asks
  herdr-core to drop the message. Once herdr-core confirms it was dropped, the chat says to send or
  clear the text in the terminal first, and nothing is typed later. A message herdr-core had already
  begun typing is reported as sent.

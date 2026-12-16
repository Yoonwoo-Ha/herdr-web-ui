### Fixed
- Chat no longer shows "Couldn't load the conversation" with advice to restart Ovis the moment the PC answers that it
  could not read a conversation consistently and asks to try again (503 `conversation_read_pending`, any agent). It
  waits as it does for a slow read, keeping the turns shown, reads again soon (a second apart, and once more as 2
  seconds pass if pushes stop), and shows a generic "try again in a moment" only after three such answers in a row over
  at least 2 seconds.

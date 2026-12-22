### Fixed
- A message for a Claude Code that runs background tasks or agents is no longer refused because the counts below its
  input box ("263 background tasks") changed while Ovis checked the box. A queued one now also waits up to a second for
  Claude to finish redrawing before it is typed, as a message sent at once does. (by @brett19)

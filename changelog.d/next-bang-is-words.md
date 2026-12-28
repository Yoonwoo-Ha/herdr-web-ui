### Fixed
- A chat message that begins with `!` goes to the agent as words. Claude Code, Codex, Pi and OmO ran
  it as a shell command without asking. Where Ovis does not know that an agent takes it as words, the
  message is not sent, and says so.

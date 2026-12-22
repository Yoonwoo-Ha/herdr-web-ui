### Fixed
- A Hermes question, and a menu Ovis shows as plain keys for Hermes or Kiro, is offered in Chat only
  while that agent has the terminal. With the agent stopped or gone, an answer to its last card was
  typed into the shell. On Windows, Hermes's questions and menus are now answered in the terminal, as
  its approvals already were.
- Kiro's approval card also shows for a chat started with `kiro-cli --v2` or another of the
  launcher's own options, and Hermes's for the session that goes on after an update.
- An answer to a card of Hermes, Kiro, Antigravity or Devin stops before its next key when the agent
  was stopped or ended after the card was shown, so nothing more is typed into the shell.

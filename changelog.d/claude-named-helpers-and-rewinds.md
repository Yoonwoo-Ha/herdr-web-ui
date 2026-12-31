### Fixed
- Helpers that Claude Code starts with a name are listed again, can be opened, and the pane tells whether they still
  work. A pane whose command still runs no longer reads Done once another terminal reports to its agent, and a command
  that has ended no longer stays in the list as running.
- Chat leaves out what you took back with a rewind in Claude Code when a command such as `/context` came first, names
  the model you chose before many `!` commands, opens the `scratchpad/` files that Claude names, and shows what scripts
  of its experimental Code Mode printed.

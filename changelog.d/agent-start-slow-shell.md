### Fixed
- On herdr-core, an agent started in a new terminal whose login shell is slow to load (conda, oh-my-zsh)
  no longer fails with "MCP config file not found": the programs the shell runs while it loads are no
  longer taken for the agent ending, so the start waits for the agent instead of giving up early.

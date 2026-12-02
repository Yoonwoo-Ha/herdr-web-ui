### Fixed
- The new-agent list on a Mac (and Linux) desktop app no longer leaves out Claude Code or another agent
  that only `~/.zshrc` puts on the PATH (nvm's npm, for one) when that profile takes more than 2 s to
  load: Ovis now waits up to 10 s for it, and reads it again later instead of keeping a slow first
  read until Ovis restarts.

### Fixed
- An Agy in a kept herdr-core terminal can come back on the conversation it showed when herdr-core brings the
  lost terminal back, for example after a reboot, as Claude Code and Codex can, instead of as a bare shell. Ovis
  reports `agy --conversation <id>` with the options it ran with that mean the same again (such as `--sandbox`,
  `--mode`, `--model`). A one-shot run (`-p`, `--print`, `--prompt`), or an Agy whose options cannot be carried as
  they ran (a remote agent, permissions skipped, inline settings, a settings file gone since, a relative path, an
  option Ovis does not know), comes back as a shell.
  (by @Yoonwoo-Ha)

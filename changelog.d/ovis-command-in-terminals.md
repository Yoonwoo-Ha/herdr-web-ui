### Fixed
- An agent typed in a terminal Ovis opens finds `ovis` (`ovis browser`, `ovis agent call`) even where
  your shell profile sets PATH from scratch: zsh and bash put the command's folder back before their
  first prompt, without any file of yours being changed, the terminal gets the command's full path in
  `OVIS_CLI`, and the hints Ovis gives agents and the watch command of a FAP receipt run
  `"${OVIS_CLI:-ovis}"`. In the desktop app its own `ovis` now comes first on those terminals' PATH,
  before an `ovis` of another install, and a one-line install's terminals name the installer's
  `~/.local/bin/ovis`.

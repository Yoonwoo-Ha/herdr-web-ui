### Added
- The Ovis host can follow Codex conversations started in a new local Bash or zsh terminal
  on herdr-core. Enable this with `OVIS_CODEX_SHELL=1` on the host.

### Fixed
- Switching Codex conversations retires the previous selection's approvals and pending
  sends. Chat keeps an unsent draft with its original conversation until you edit it.

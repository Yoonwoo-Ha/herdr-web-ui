### Fixed
- Requests routed through the `/api/machines/local/...` alias no longer bypass the
  other-machine file refusal when `localFiles` is disabled, keeping file, directory, diff,
  git, PR, and pane-file endpoints off the host's local disk.

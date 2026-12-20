### Fixed
- An update installed from Settings → Updates is no longer dropped when Ovis is slow to start, as on
  a busy PC while herdr restores many panes: that start runs the version installed before any update,
  and the next start tries the update again. On macOS and Linux, stopping Ovis while it starts no
  longer drops the update either.

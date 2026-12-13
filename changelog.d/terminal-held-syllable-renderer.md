### Fixed
- Korean (and other input method) text no longer changes look one syllable late in the GPU (WebGL2)
  terminal: a committed syllable waiting for its echo is drawn by the terminal's own renderer, so the
  echo replaces it without a visible change, and a TUI's own cursor no longer shows as a thin bar
  beside it.

### Fixed
- Text after a symbol drawn from a fallback font, such as Claude Code's `⎿`, stays in its
  terminal columns in panes drawn with DOM rows; it used to slide right until the next styled
  word, leaving the space before a bold number too narrow.

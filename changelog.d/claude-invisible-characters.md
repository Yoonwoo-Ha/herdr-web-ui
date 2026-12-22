### Fixed
- A Chat message with an invisible character in it, such as the zero-width space that often comes along with text copied
  from a web page, is sent to Claude Code. It stayed in the input box without Enter before, because Claude does not
  draw that character. An emoji made of several is still told from its parts.

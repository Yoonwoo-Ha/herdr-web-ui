### Added
- A queued Codex question takes an answer of several lines from Chat: Shift+Enter or a paste keeps
  a line break, Enter alone sends, and Ovis presses Enter only after Codex's field shows every line
  as written. An answer Codex's field cannot show as written (a line wider than the field, a line
  ending in spaces, a later line that reads like one of the options, or a control character) is
  refused before anything is typed, with a note to change it or answer in the terminal.

### Fixed
- The answer field of a queued Codex question keeps its first line level with the Send button.

### Changed
- The key bar's arrow pad opens at the right edge, and while the pad, Quick replies or History is open
  the terminal moves up under it, so the cursor's row (an agent's prompt, the picked menu line) stays
  in sight.
- A Korean letter typed while the key bar's Ctrl or Alt is on is no longer typed: nothing is sent,
  the modifier stays on, and a note says to use the English keyboard or the key bar's ^C.

### Fixed
- A line picked from the key bar's History goes into the input line with the caret after it, so
  typing continues the line instead of going in front of it.

### Fixed
- The terminal view no longer jumps to the top while a program redraws its screen: with a soft
  keyboard open, or a pane another device shares, Antigravity's redraws moved the view away from
  the input row, so what you typed or selected was out of sight. The view now follows the cursor
  once the redraw settles, and a program that never shows its cursor is followed after a short wait.

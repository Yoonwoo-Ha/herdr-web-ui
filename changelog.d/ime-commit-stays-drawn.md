### Fixed
- Korean (and other input-method) text typed in a terminal no longer blinks: a finished syllable
  stays drawn where it was typed until the program's echo of it is on the screen, and the next one
  is composed after it, over a remote or relayed connection too (up to 400 ms a syllable). Nothing
  is held at a password prompt Ovis recognises, and other typed text is never drawn early.

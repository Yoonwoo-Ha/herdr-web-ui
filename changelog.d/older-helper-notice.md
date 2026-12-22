### Fixed
- The notice that an older Ovis helper is still running on a PC goes away once that helper is gone. It
  stayed until Ovis restarted. Ovis asks the PC again when it connects and, at most once a minute,
  when you open a page, and keeps the notice while the helper runs, when an older Ovis on another
  computer started it again, or when the PC cannot say.
- The command in that notice stops the helper on a Mac also when copied from the page. The page drew two
  spaces in it as one, and the copied command then did nothing. It also stops helpers of Ovis 0.5.3 and
  older, on every system.

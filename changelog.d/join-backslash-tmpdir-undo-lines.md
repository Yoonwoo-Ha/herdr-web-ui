### Fixed
- The trial join (fleet preview) runs from a temporary folder whose path holds a backslash, where the
  line and the kit's check refused it as a kit that is not the one the line is for.
- Running the trial join again says that the earlier install stays, stopped, when copying the kit's
  programs or writing its files fails, and an undo that cannot stop two background servers gives a
  command to look at each of them.

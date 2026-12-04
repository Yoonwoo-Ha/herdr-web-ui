### Changed
- A terminal keeps up with a flood of output on herdr-core: a 4 MB `cat` of Korean and emoji text is
  on screen in about a third of the time on a desktop and a little over half on a slow phone, as the
  app now draws a few frames a second while output pours in instead of every frame, and checks for a
  password prompt a few times a second instead of after every chunk. Typing still echoes at once.

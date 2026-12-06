### Fixed
- A terminal open on two devices or windows of different sizes no longer flashes an almost empty
  screen when you switch back to one of them: after a resize that viewer sent, the program's redraw
  is shown once it is whole (Antigravity's agy clears its screen and redraws about 150 ms later),
  holding the old picture for at most 200 ms. Other viewers draw as before.

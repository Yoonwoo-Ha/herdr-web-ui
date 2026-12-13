### Fixed
- Typing in the terminal with predictive echo off no longer schedules an extra empty redraw before
  the server's echo arrives, removing a one-frame (~16 ms) typing latency regression and an extra
  WebGL2 draw pass per key.

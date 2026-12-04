### Fixed
- A herdr-core terminal you alone are watching no longer ends with "output stalled" and a Reconnect
  button merely because the device stopped answering for a few seconds during a burst of output (a
  link that froze, a phone put away mid-burst): the PC waits for the device for up to a minute, and
  herdr-core paints the current screen again when it reads on. Output that fills the connection's
  own 1 MiB budget meanwhile still ends it as before. A device that holds back another device watching the same pane is
  still disconnected as before.
